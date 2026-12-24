import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const saved = { trialDeviceMode: "enforce", trialDeviceTtlHours: "96", trialIpPrefixAttemptThreshold: "7" };
let created = 0;
const shm = http.createServer((req, res) => {
  let body = "";
  req.on("data", (b) => (body += b));
  req.on("end", () => {
    const action = new URLSearchParams(body).get("action");
    const isAdmin = String(req.headers["session-id"] ?? req.headers.cookie ?? req.url).includes("admin-shm") || body.includes("admin-shm");
    let response: any = { ok: 1, data: {} };
    if (req.url?.includes("template/shpun_app")) {
      if (action === "admin.settings.get") response = isAdmin ? { ok: 1, settings: saved } : { ok: 0, error: "not_admin" };
      if (action === "admin.status") response = { ok: 1, is_admin: isAdmin ? 1 : 0 };
      if (action === "promo.return.status") response = { ok: 1, return_bonus: { pending: 0 } };
      if (action === "promo.opportunities.status") response = { ok: 1, return_offer: {}, first_pay: {} };
    } else if (req.url?.includes("user/service")) response = { data: [] };
    else if (req.url?.includes("service/order") && req.method === "GET") {
      response = { data: [{ service_id: 52, name: "Flex TEST", cost: 0, period: 0.03, category: "remnawave", config: {} }] };
    } else if (req.url?.includes("service/order")) {
      created++;
      response = { data: { user_service_id: 100 + created, service_id: 52, status: "ACTIVE" } };
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
});
await new Promise<void>((resolve) => shm.listen(0, "127.0.0.1", resolve));
process.env.SHM_BASE = `http://127.0.0.1:${(shm.address() as any).port}/shm/`;
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-trial-"));
delete process.env.TRIAL_DEVICE_MODE;
delete process.env.TRIAL_DEVICE_TTL_HOURS;

const { default: Fastify } = await import("fastify");
const { servicesRoutes } = await import("../services/routes.js");
const { adminRoutes } = await import("../admin/routes.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
const service = await import("./deviceService.js");
const repo = await import("./deviceRepo.js");

const app = Fastify();
await app.register(servicesRoutes, { prefix: "/api" });
await app.register(adminRoutes, { prefix: "/api" });
putSession("admin", { shmSessionId: "admin-shm", shmUserId: 1, login: "admin", createdAt: Date.now() });
for (const id of [1, 2, 3]) {
  putSession(`client-${id}`, { shmSessionId: `client-shm-${id}`, shmUserId: 500 + id, login: `c${id}`, createdAt: Date.now() });
}
const orderTrial = (id: number) =>
  app.inject({
    method: "PUT",
    url: "/api/services/order",
    remoteAddress: "203.0.113.7",
    headers: { "x-app-sid": `client-${id}`, "x-device-token": "same-device" },
    payload: { service_id: 52 },
  });

test.after(async () => {
  await app.close();
  shm.close();
});

test("defaults apply until an admin saves settings", () => {
  assert.equal(service.getTrialDeviceMode(), "observe");
  assert.equal(service.getTrialDeviceTtlHours(), 72);
  assert.equal(service.getTrialIpPrefixThresholds().ipPrefixAttemptThreshold, 3);
});

test("observe mode only records a second trial from the same device", async () => {
  assert.equal((await orderTrial(1)).statusCode, 200);
  assert.equal((await orderTrial(2)).statusCode, 200);
  assert.equal(created, 2);
});

test("opening the admin section stores the settings kept in SHM", async () => {
  const status = await app.inject({ url: "/api/admin/trial-protection/status", headers: { "x-app-sid": "admin" } });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().mode, "enforce");
  assert.equal(status.json().ttlHours, 96);
  assert.equal(status.json().ipPrefixAttemptThreshold, 7);
});

test("saved mode blocks a client order without admin rights", async () => {
  const response = await orderTrial(3);
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error, "trial_already_used");
  assert.equal(created, 2);
});

test("saved thresholds reach the check made with a client session", () => {
  assert.equal(service.getTrialIpPrefixThresholds().ipPrefixAttemptThreshold, 7);
  assert.equal(service.getTrialIpPrefixThresholds().ipPrefixUsageThreshold, 2);
});

test("invalid values do not overwrite saved settings", () => {
  service.saveTrialProtectionSettings({ mode: "bogus", ttlHours: "", ipPrefixAttemptThreshold: 0 });
  assert.equal(service.getTrialDeviceMode(), "enforce");
  assert.equal(service.getTrialDeviceTtlHours(), 96);
  assert.equal(service.getTrialIpPrefixThresholds().ipPrefixAttemptThreshold, 7);
});

test("settings survive a process restart", () => {
  const url = new URL("./deviceService.ts", import.meta.url).href;
  const script = `const s = await import(${JSON.stringify(url)}); console.log(JSON.stringify([s.getTrialDeviceMode(), s.getTrialDeviceTtlHours(), s.getTrialIpPrefixThresholds().ipPrefixAttemptThreshold]));`;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: process.env, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ["enforce", 96, 7]);
});

test("a subnet does not match its longer numeric neighbours", () => {
  const now = Math.floor(Date.now() / 1000);
  const ips = ["198.51.2.1", "198.51.20.1", "198.51.206.9", "2001:db8:1:2:aaaa::1", "2001:db8:1:20:aaaa::1", "2001:db8::1"];
  ips.forEach((ip, i) => repo.createDevice({ deviceToken: `net-${i}`, now, ip }));
  assert.deepEqual(repo.listDeviceTokensByIpPrefix("198.51.2"), ["net-0"]);
  assert.deepEqual(repo.listDeviceTokensByIpPrefix("2001:db8:1:2"), ["net-3"]);
  assert.deepEqual(repo.listDeviceTokensByIpPrefix(repo.getIpPrefix("2001:db8::1")), ["net-5"]);
  assert.equal(repo.countRecentDistinctDevicesByIpPrefix({ ipPrefix: "198.51.2", sinceTs: now - 60 }), 1);
});
