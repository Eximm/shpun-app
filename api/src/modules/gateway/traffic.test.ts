import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { beforeEach } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-gateway-traffic-"));

const Fastify = (await import("fastify")).default;
const { linkDb } = await import("../../shared/linkdb/db.js");
const bridge = await import("../../shared/haproxy/bridgeClient.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
const { setServerStatusAdminChecker } = await import("../serverStatus/adminGuard.js");
const { createMonitoredServer } = await import("../serverStatus/repo.js");
const { computeDeltas } = await import("./trafficDelta.js");
const repo = await import("./trafficRepo.js");
const collector = await import("./trafficCollector.js");
const { gatewayTrafficRoutes } = await import("./trafficRoutes.js");

type Counters = [bin: number, bout: number, stot: number, scur?: number];
const snap = (atMs: number, b: Record<string, Counters>) => ({
  atMs,
  backends: new Map(Object.entries(b).map(([k, [bytesIn, bytesOut, sessionsTotal, sessionsCur = 0]]) =>
    [k, { bytesIn, bytesOut, sessionsTotal, sessionsCur }])),
});
const csv = (b: Record<string, Counters>) => [
  "# pxname,svname,scur,stot,bin,bout,status",
  ...Object.entries(b).map(([k, [bin, bout, stot, scur = 0]]) => `${k},BACKEND,${scur},${stot},${bin},${bout},UP`),
].join("\n");

// Aligned to an hour so bucket assertions are exact.
const T0 = Math.floor(Date.now() / 3600_000) * 3600 - 7200;
let nowMs = 0;
const clock = () => nowMs;
const replies = new Map<string, () => Promise<{ ok?: boolean; error?: string; raw?: string }>>();
const calls: { host: string; action: string }[] = [];
bridge.setGatewayBridgeTransport(async (host, payload) => {
  calls.push({ host, action: payload.action });
  return (replies.get(host) ?? (async () => ({ ok: false, error: "down" })))();
});
const reply = (host: string, b: Record<string, Counters>) => replies.set(host, async () => ({ ok: true, raw: csv(b) }));
const samples = (id: number) =>
  linkDb.prepare("SELECT * FROM gateway_traffic_samples WHERE gateway_id = ? ORDER BY ts, backend").all(id) as any[];
const hourly = (id: number) =>
  linkDb.prepare("SELECT * FROM gateway_traffic_hourly WHERE gateway_id = ? ORDER BY bucket_ts, backend").all(id) as any[];
const poll = (atSec: number, ...gws: { id: number; host: string }[]) => {
  nowMs = atSec * 1000;
  return collector.collectTrafficOnce(gws, { clock });
};
const A = { id: 101, host: "a.example" };
const B = { id: 102, host: "b.example" };

beforeEach(() => {
  collector.resetTrafficBaselines();
  replies.clear();
  calls.length = 0;
  for (const t of ["samples", "hourly", "state", "settings"]) linkDb.exec(`DELETE FROM gateway_traffic_${t}`);
});

test("delta: normal growth, new backend only sets a baseline", () => {
  const d = computeDeltas(snap(0, { a: [100, 1000, 5] }), snap(60_000, { a: [150, 4000, 7, 3], fresh: [9e9, 9e9, 9] }));
  assert.deepEqual(d, [{ backend: "a", bytesIn: 50, bytesOut: 3000, sessionsNew: 2, sessionsCur: 3 }]);
});

test("delta: after a reload the new value is the delta for every backend", () => {
  const d = computeDeltas(
    snap(0, { busy: [5000, 90_000, 50], idle: [10, 20, 1] }),
    snap(60_000, { busy: [300, 7000, 2], idle: [40, 80, 1] }),
  );
  // idle already grew past its old value, but the process counters restarted.
  assert.deepEqual(d.map((x) => [x.backend, x.bytesIn, x.bytesOut, x.sessionsNew]), [["busy", 300, 7000, 2], ["idle", 40, 80, 1]]);
});

test("collector: first poll stores nothing, second stores the delta", async () => {
  reply(A.host, { lte_relay_pl: [1e9, 5e9, 10, 4] });
  await poll(T0 + 60, A);
  assert.equal(samples(A.id).length, 0);
  assert.equal(repo.getTrafficState(A.id).lastOkAt, T0 + 60);
  reply(A.host, { lte_relay_pl: [1e9 + 600, 5e9 + 6000, 12, 5] });
  await poll(T0 + 120, A);
  const [s] = samples(A.id);
  assert.deepEqual([s.ts, s.dur_sec, s.bytes_in, s.bytes_out, s.sessions_cur, s.sessions_new], [T0 + 120, 60, 600, 6000, 5, 2]);
  assert.deepEqual(calls.map((c) => c.action), ["show-stat", "show-stat"]);
});

test("collector: a restart starts from a new baseline without a spike", async () => {
  reply(A.host, { x: [100, 100, 1] });
  await poll(T0 + 60, A);
  collector.resetTrafficBaselines();
  reply(A.host, { x: [9e12, 9e12, 1] });
  await poll(T0 + 120, A);
  assert.equal(samples(A.id).length, 0);
});

test("collector: HAProxy reload gives neither negative values nor a spike", async () => {
  reply(A.host, { x: [8e12, 9e12, 1000] });
  await poll(T0 + 60, A);
  reply(A.host, { x: [60, 120, 1] });
  await poll(T0 + 120, A);
  assert.deepEqual(samples(A.id).map((s) => [s.bytes_in, s.bytes_out]), [[60, 120]]);
});

test("collector: after a gap the rate uses the real interval", async () => {
  reply(A.host, { x: [0, 0, 0] });
  await poll(T0 + 60, A);
  replies.delete(A.host);
  await poll(T0 + 120, A);
  assert.equal(repo.getTrafficState(A.id).lastError, "gateway_unreachable");
  assert.equal(repo.getTrafficState(A.id).lastOkAt, T0 + 60);
  reply(A.host, { x: [600, 6000, 1] });
  await poll(T0 + 660, A);
  const [row] = repo.listBackendTraffic(A.id, T0 + 660);
  assert.equal(samples(A.id).length, 1);
  assert.equal(row.inBps, 1);
  assert.equal(row.outBps, 10);
  assert.equal(repo.getTrafficState(A.id).lastError, null);
});

test("collector: a moved gateway (new host) starts from a new baseline", async () => {
  reply(A.host, { x: [10, 10, 1] });
  await poll(T0 + 60, A);
  reply("new.example", { x: [9e9, 9e9, 5] });
  await poll(T0 + 120, { id: A.id, host: "new.example" });
  assert.equal(samples(A.id).length, 0);
});

test("collector: a hanging gateway times out and does not affect others; cycles do not overlap", async () => {
  replies.set(A.host, () => new Promise(() => {}));
  reply(B.host, { x: [0, 0, 0] });
  nowMs = (T0 + 60) * 1000;
  const first = collector.collectTrafficOnce([A, B], { clock, timeoutMs: 40 });
  assert.equal(await collector.collectTrafficOnce([A, B], { clock }), false);
  assert.equal(await first, true);
  assert.equal(repo.getTrafficState(A.id).lastError, "timeout");
  assert.equal(repo.getTrafficState(B.id).lastError, null);
  reply(B.host, { x: [60, 60, 1] });
  await poll(T0 + 120, B);
  assert.equal(samples(B.id).length, 1);
});

test("collector: does not poll while another instance holds the lease", async () => {
  reply(A.host, { x: [0, 0, 0] });
  await poll(T0 + 60, A);
  const saved = linkDb.prepare("SELECT owner, expires_at FROM monitoring_collector_lease").get() as any;
  linkDb.prepare("UPDATE monitoring_collector_lease SET owner = 'other', expires_at = ?").run(Math.floor(Date.now() / 1000) + 600);
  calls.length = 0;
  assert.equal(await poll(T0 + 120, A), false);
  assert.equal(calls.length, 0);
  linkDb.prepare("UPDATE monitoring_collector_lease SET owner = ?, expires_at = ?").run(saved.owner, saved.expires_at);
  // The period measured by the other instance is not counted again.
  reply(A.host, { x: [500, 500, 1] });
  await poll(T0 + 180, A);
  assert.equal(samples(A.id).length, 0);
});

const delta = (bytesIn: number, bytesOut: number, backend = "x") => ({ backend, bytesIn, bytesOut, sessionsNew: 1, sessionsCur: 2 });

test("aggregates: hourly buckets sum bytes and keep the peak", () => {
  repo.saveTrafficCycle(A.id, T0 + 60, 60, [delta(60, 600)]);
  repo.saveTrafficCycle(A.id, T0 + 120, 60, [delta(120, 6000)]);
  repo.saveTrafficCycle(A.id, T0 + 3600, 60, [delta(60, 60)]); // still the first hour
  repo.saveTrafficCycle(A.id, T0 + 3660, 60, [delta(1, 2)]);
  const rows = hourly(A.id);
  assert.deepEqual(rows.map((r) => [r.bucket_ts, r.bytes_in, r.bytes_out, r.dur_sec, r.max_out_bps]), [
    [T0, 240, 6660, 180, 100],
    [T0 + 3600, 1, 2, 60, 2 / 60],
  ]);
});

test("summary: hour and day windows, peak, partial overlap of a long sample", () => {
  const now = T0 + 7200;
  repo.saveTrafficCycle(A.id, now - 90_000, 60, [delta(9e9, 9e9)]); // older than 24h
  repo.saveTrafficCycle(A.id, now - 3000, 1200, [delta(1200, 12_000)]); // half inside the hour
  repo.saveTrafficCycle(A.id, now, 60, [delta(60, 120)]);
  const [r] = repo.listBackendTraffic(A.id, now);
  assert.deepEqual([r.hourIn, r.hourOut, r.dayIn, r.dayOut], [660, 6120, 1260, 12_120]);
  assert.deepEqual([r.inBps, r.outBps, r.peakInBps, r.peakOutBps, r.sessionsCur], [1, 2, 1, 10, 2]);
});

test("history: 5-minute and hourly buckets, gaps are null", () => {
  const now = T0 + 3600;
  repo.saveTrafficCycle(A.id, T0 + 60, 60, [delta(60, 600)]);
  repo.saveTrafficCycle(A.id, T0 + 120, 60, [delta(180, 1800)]);
  repo.saveTrafficCycle(A.id, T0 + 660, 60, [delta(60, 60)]);
  const day = repo.queryTrafficHistory(A.id, "x", "24h", now);
  assert.equal(day.bucketSec, 300);
  assert.deepEqual(day.points.slice(0, 3).map((p) => [p.ts, p.outBps]), [[T0, 20], [T0 + 300, null], [T0 + 600, 1]]);
  assert.equal(day.points.at(-1)?.ts, now - 300);
  const week = repo.queryTrafficHistory(A.id, "x", "7d", now);
  assert.deepEqual(week.points.map((p) => [p.ts, p.bytesOut]), [[T0, 2460]]);
  assert.deepEqual(repo.queryTrafficHistory(A.id, "nope", "24h", now).points, []);
});

test("retention: raw 48h, hourly 90 days", () => {
  const now = T0;
  for (const age of [47 * 3600, 49 * 3600, 89 * 86400, 92 * 86400]) repo.saveTrafficCycle(A.id, now - age, 60, [delta(1, 1)]);
  assert.deepEqual(repo.runTrafficRetention(now), { raw: 3, hourly: 1 });
  assert.equal(samples(A.id).length, 1);
  assert.equal(hourly(A.id).length, 3);
});

/* ── API ─────────────────────────────────────────────────────────────────── */

putSession("sid-user", { shmSessionId: "shm-user", shmUserId: 10, login: "u", createdAt: Date.now() });
putSession("sid-admin", { shmSessionId: "shm-admin", shmUserId: 90, login: "a", createdAt: Date.now() });
setServerStatusAdminChecker(async (sid) => sid === "shm-admin");
const app = Fastify({ logger: false });
await app.register(async (api) => { await gatewayTrafficRoutes(api); }, { prefix: "/api" });
collector.stopTrafficCollector();
const mk = (haproxyRouting: boolean) => {
  const r = createMonitoredServer({ title: "GW", host: `gw${haproxyRouting}.example`, kind: "gateway", haproxyRouting });
  assert.ok(r.ok);
  return r.ok ? r.item.id : 0;
};
const gwId = mk(true);
const mirrorId = mk(false);
const get = (url: string, sid?: string) => app.inject({ method: "GET", url: `/api/admin/gateways/${url}`, headers: sid ? { "x-app-sid": sid } : {} });
const put = (payload: any, sid?: string) =>
  app.inject({ method: "PUT", url: "/api/admin/gateways/traffic/settings", headers: sid ? { "x-app-sid": sid } : {}, payload });

test("API: anonymous 401, non-admin 403, mirrors rejected", async () => {
  for (const url of [`${gwId}/traffic`, `${gwId}/traffic/history?backend=x`]) {
    assert.equal((await get(url)).statusCode, 401, url);
    assert.equal((await get(url, "sid-user")).statusCode, 403, url);
  }
  assert.equal((await put({ intervalSec: 90 })).statusCode, 401);
  assert.equal((await put({ intervalSec: 90 }, "sid-user")).statusCode, 403);
  assert.equal(repo.getTrafficSettings().intervalSec, 60);
  assert.equal((await get(`${mirrorId}/traffic`, "sid-admin")).json().error, "routing_not_enabled");
});

test("API: summary states no_data → warming → ok → stale", async () => {
  const now = Math.floor(Date.now() / 1000);
  const read = async () => (await get(`${gwId}/traffic`, "sid-admin")).json();
  assert.equal((await read()).status, "no_data");
  repo.recordTrafficAttempt(gwId, now - 60, null);
  assert.equal((await read()).status, "warming");
  repo.saveTrafficCycle(gwId, now - 60, 60, [delta(60, 600, "gone")]);
  repo.saveTrafficCycle(gwId, now, 60, [delta(60, 600, "lte_relay_pl")]);
  repo.recordTrafficAttempt(gwId, now, null);
  const ok = await read();
  assert.equal(ok.status, "ok");
  const by = Object.fromEntries(ok.backends.map((b: any) => [b.backend, b]));
  assert.equal(by.lte_relay_pl.outBps, 10);
  assert.equal(by.gone.outBps, null); // not in the latest poll: no "now" speed
  assert.equal(by.gone.dayOut, 600);
  linkDb.prepare("UPDATE gateway_traffic_state SET last_ok_at = ?").run(now - 3600);
  const stale = await read();
  assert.equal(stale.status, "stale");
  assert.equal(stale.backends[0].outBps, null);
  assert.equal(calls.length, 0); // reads never contact the gateway
});

test("API: history validates input", async () => {
  assert.equal((await get(`${gwId}/traffic/history?backend=x&range=7d`, "sid-admin")).statusCode, 200);
  assert.equal((await get(`${gwId}/traffic/history?backend=x&range=1y`, "sid-admin")).statusCode, 400);
  assert.equal((await get(`${gwId}/traffic/history?backend=a%20b`, "sid-admin")).statusCode, 400);
});

test("API: settings are validated and persisted", async () => {
  const r = await put({ intervalSec: 120 }, "sid-admin");
  assert.deepEqual(r.json().settings, { intervalSec: 120 });
  for (const bad of [{ intervalSec: 1 }, { intervalSec: 60.5 }, { intervalSec: "60" }, { intervalSec: null }]) {
    assert.equal((await put(bad, "sid-admin")).statusCode, 400, JSON.stringify(bad));
  }
  assert.deepEqual(repo.getTrafficSettings(), { intervalSec: 120 });
  // A row saved by an older version may carry removed keys.
  linkDb.prepare("UPDATE gateway_traffic_settings SET value = ?").run('{"intervalSec":90,"cpLimit":200,"mbPerCp":250}');
  assert.deepEqual(repo.getTrafficSettings(), { intervalSec: 90 });
});

test("API: route labels are admin-only, validated, per gateway and removable", async () => {
  const save = (payload: any, sid?: string, id = gwId) =>
    app.inject({ method: "PUT", url: `/api/admin/gateways/${id}/traffic/label`, headers: sid ? { "x-app-sid": sid } : {}, payload });
  const ok = { backend: "some_route", label: " LTE reserve ", note: "shared hosting", pinned: true };
  assert.equal((await save(ok)).statusCode, 401);
  assert.equal((await save(ok, "sid-user")).statusCode, 403);
  assert.equal((await save(ok, "sid-admin", mirrorId)).json().error, "routing_not_enabled");
  for (const bad of [{ ...ok, backend: "a b" }, { ...ok, label: 1 }, { ...ok, label: "x".repeat(81) }, { ...ok, note: "x".repeat(501) }, { ...ok, pinned: "yes" }]) {
    assert.equal((await save(bad, "sid-admin")).statusCode, 400);
  }
  assert.equal(repo.listTrafficLabels(gwId).size, 0);

  assert.equal((await save(ok, "sid-admin")).statusCode, 200);
  const now = Math.floor(Date.now() / 1000);
  repo.saveTrafficCycle(gwId, now, 60, [delta(1, 1, "some_route"), delta(1, 1, "plain")]);
  const by = Object.fromEntries((await get(`${gwId}/traffic`, "sid-admin")).json().backends.map((b: any) => [b.backend, b]));
  assert.deepEqual([by.some_route.label, by.some_route.note, by.some_route.pinned], ["LTE reserve", "shared hosting", true]);
  assert.deepEqual([by.plain.label, by.plain.note, by.plain.pinned], ["", "", false]);
  assert.equal(repo.listTrafficLabels(A.id).size, 0);

  await save({ ...ok, label: "", note: " ", pinned: false }, "sid-admin");
  assert.equal(repo.listTrafficLabels(gwId).size, 0);
});
