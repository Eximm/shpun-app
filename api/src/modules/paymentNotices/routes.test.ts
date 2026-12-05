import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { NoticeDraft } from "./repo.js";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-payment-notices-"));
const Fastify = (await import("fastify")).default;
const Database = (await import("better-sqlite3")).default;
const { paymentNoticeRoutes } = await import("./routes.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
const { publishedNotices } = await import("./repo.js");
const app = Fastify();
await paymentNoticeRoutes(app, async sid => sid === "admin");
putSession("notice-admin", { shmSessionId: "admin", shmUserId: 9001, createdAt: Date.now() });
putSession("notice-user", { shmSessionId: "user", shmUserId: 9002, createdAt: Date.now() });
const admin = { "x-app-sid": "notice-admin" }, user = { "x-app-sid": "notice-user" };
const draft = (extra: Partial<NoticeDraft> = {}): NoticeDraft => ({ title: "Payment guidance", body: "First paragraph.\n\nSecond paragraph.",
  enabled: false, placement: "methods", sortOrder: 100, icon: "ⓘ", accent: "#8ed6ff", tinted: true,
  expanded: false, locale: "all", startsAt: null, endsAt: null, action: null, ...extra });
const create = async (extra: Partial<NoticeDraft> = {}) => {
  const response = await app.inject({ method: "POST", url: "/admin/payment-notices", headers: admin, payload: draft(extra) });
  assert.equal(response.statusCode, 201); return response.json().item;
};
test.after(async () => { await app.close(); });

test("installation is empty; public feed requires a session and never caches", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/payment-notices" })).statusCode, 401);
  const response = await app.inject({ method: "GET", url: "/payment-notices", headers: user });
  assert.equal(response.statusCode, 200); assert.deepEqual(response.json().items, []);
  assert.equal(response.headers["cache-control"], "no-store");
});

test("only admins may list drafts, create, update or delete notices", async () => {
  const item = await create();
  for (const headers of [{}, user]) {
    const expected = "x-app-sid" in headers ? 403 : 401;
    for (const request of [
      { method: "GET" as const, url: "/admin/payment-notices" },
      { method: "POST" as const, url: "/admin/payment-notices", payload: draft() },
      { method: "PUT" as const, url: `/admin/payment-notices/${item.id}`, payload: { ...draft(), version: item.version } },
      { method: "DELETE" as const, url: `/admin/payment-notices/${item.id}?version=${item.version}` },
    ]) assert.equal((await app.inject({ ...request, headers })).statusCode, expected);
  }
  const feed = await app.inject({ method: "GET", url: "/payment-notices", headers: user });
  assert.ok(!feed.body.includes(item.id), "disabled draft never leaks to clients");
});

test("publication filters time and locale and preserves explicit placement and ordering", async () => {
  const late = await create({ title: "Later", enabled: true, sortOrder: 20 });
  const early = await create({ title: "Earlier", enabled: true, sortOrder: -5, placement: "requisites", icon: "", tinted: false });
  const scheduled = await create({ enabled: true, startsAt: "2099-01-01T00:00:00Z" });
  const expired = await create({ enabled: true, endsAt: "2001-01-01T00:00:00Z" });
  const english = await create({ enabled: true, locale: "en" });
  const response = await app.inject({ method: "GET", url: "/payment-notices?locale=ru", headers: user });
  const items = response.json().items;
  assert.deepEqual(items.map((item: { id: string }) => item.id), [early.id, late.id]);
  assert.equal(items[0].placement, "requisites"); assert.equal(items[0].icon, ""); assert.equal(items[0].tinted, false);
  assert.ok(!response.body.includes(scheduled.id) && !response.body.includes(expired.id) && !response.body.includes(english.id));
  assert.ok(!("updatedAt" in items[0]) && !("enabled" in items[0]));
  assert.ok(publishedNotices("en").some(item => item.id === english.id));
  assert.ok(publishedNotices("ru", Date.parse("2099-01-01T00:00:00Z")).some(item => item.id === scheduled.id));
});

test("invalid content, colors, schedules and unsafe actions do not change stored data", async () => {
  const item = await create({ title: "Keep this draft" });
  for (const patch of [
    { title: " " }, { body: "\n\t" }, { title: "x".repeat(121) }, { body: "x".repeat(6001) },
    { placement: "arbitrary" }, { accent: "red;display:none" }, { sortOrder: 1.5 },
    { startsAt: "not a date" }, { startsAt: "2030" }, { startsAt: "2030-02-30T00:00:00Z" },
    { startsAt: "2030-01-02T00:00:00Z", endsAt: "2030-01-01T00:00:00Z" },
    ...["javascript:alert(1)", "data:text/html,bad", "//evil.example", "/\\evil.example", "https://user:password@example.com"].map(url => ({ action: { label: "Open", url } })),
  ]) {
    const response = await app.inject({ method: "PUT", url: `/admin/payment-notices/${item.id}`, headers: admin,
      payload: { ...draft(), ...patch, version: item.version } });
    assert.equal(response.statusCode, 400, JSON.stringify(patch));
  }
  const rows = (await app.inject({ method: "GET", url: "/admin/payment-notices", headers: admin })).json().items;
  assert.equal(rows.find((row: { id: string }) => row.id === item.id).title, item.title);
});

test("updates persist, stale writes/deletes conflict, and disabling removes the public notice", async () => {
  const item = await create({ enabled: true, title: "Original" });
  const response = await app.inject({ method: "PUT", url: `/admin/payment-notices/${item.id}`, headers: admin,
    payload: { ...draft({ title: "Updated", enabled: true, action: { label: "Help", url: "/help" } }), version: item.version } });
  assert.equal(response.statusCode, 200);
  const updated = response.json().item;
  assert.equal(updated.version, item.version + 1);
  const secondConnection = new Database(path.join(process.env.DATA_DIR!, "linkdb.sqlite"));
  const stored = secondConnection.prepare("SELECT value FROM app_payment_notices WHERE id = ?").get(item.id) as { value: string };
  assert.equal(JSON.parse(stored.value).title, "Updated"); secondConnection.close();
  assert.equal((await app.inject({ method: "PUT", url: `/admin/payment-notices/${item.id}`, headers: admin,
    payload: { ...draft(), version: item.version } })).statusCode, 409);
  assert.equal((await app.inject({ method: "DELETE", url: `/admin/payment-notices/${item.id}?version=${item.version}`, headers: admin })).statusCode, 409);
  const disabled = await app.inject({ method: "PUT", url: `/admin/payment-notices/${item.id}`, headers: admin,
    payload: { ...draft({ title: "Updated", enabled: false }), version: updated.version } });
  assert.equal(disabled.statusCode, 200);
  const feed = await app.inject({ method: "GET", url: "/payment-notices", headers: user });
  assert.ok(!feed.body.includes(item.id));
  const currentVersion = disabled.json().item.version;
  assert.equal((await app.inject({ method: "DELETE", url: `/admin/payment-notices/${item.id}?version=${currentVersion}`, headers: admin })).statusCode, 200);
  assert.equal((await app.inject({ method: "DELETE", url: `/admin/payment-notices/${item.id}?version=${currentVersion}`, headers: admin })).statusCode, 404);
});
