import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-connectors-"));
const Fastify = (await import("fastify")).default;
const { connectorRoutes } = await import("./routes.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
const app = Fastify();
await connectorRoutes(app, async sid => sid === "admin");
putSession("notice-admin", { shmSessionId: "admin", shmUserId: 9001, createdAt: Date.now() });
putSession("notice-user", { shmSessionId: "user", shmUserId: 9002, createdAt: Date.now() });
const admin = { "x-app-sid": "notice-admin" }, user = { "x-app-sid": "notice-user" };

test("connector scope, drafts, version and input validation", async () => {
  const endpoint = "/admin/connectors";
  const get = (headers: Record<string,string>) => app.inject({ url: "/connectors", headers });
  const put = (payload: Record<string,unknown>, headers = admin) =>
    app.inject({ method: "PUT", url: endpoint, headers, payload });
  assert.equal((await get({})).statusCode, 401);
  assert.equal((await app.inject({ url: endpoint, headers: user })).statusCode, 403);
  assert.equal((await put({}, user)).statusCode, 403);
  const current = (await app.inject({ url: endpoint, headers: admin })).json().settings;
  const before = (await get(user)).json();
  assert.equal(before.easy, null);
  assert.equal(before.flexEasy, false);
  assert.equal(before.easyEnabled,true);
  assert.equal((await put({...current,easyEnabled:1})).statusCode,400);
  assert.equal(before.flex.icon, "📶");
  for (const patch of [{ icon: "?" }, { ru: " " }, { ru: "x".repeat(161) }]) {
    assert.equal((await put({ ...current, flex: { ...current.flex, ...patch } })).statusCode, 400);
  }
  assert.equal((await put({ ...current, flexEasy: "false" })).statusCode, 400);
  const next = { ...current, easyEnabled: false, flexEasy: true, easy: { ...current.easy, enabled: true },
    flex: { ...current.flex, enabled: false } };
  assert.equal((await put(next)).statusCode, 200);
  assert.equal((await put(current)).statusCode, 409);
  const after = (await get(user)).json();
  assert.equal(after.flex, null);
  assert.equal(after.easy.ru, current.easy.ru);
  assert.equal(after.flexEasy, true);
  assert.equal((await get(admin)).json().flexEasy, true);
  assert.equal(after.easyEnabled,false);
  assert.equal((await put({ ...current, version: 1 })).statusCode, 200);
  assert.equal((await get(user)).json().flexEasy, false);
  await app.close();
  const { linkDb } = await import("../../shared/linkdb/db.js");
  const legacy = JSON.stringify({easy: current.easy, flex: {...current.flex,ru:"custom"}});
  linkDb.prepare("UPDATE app_connectors SET messages=?,flex_owner=9002,version=42").run(legacy);
  const upgraded = Fastify();
  await connectorRoutes(upgraded, async sid => sid === "admin");
  const migrated = (await upgraded.inject({url:endpoint,headers:admin})).json().settings;
  assert.equal(migrated.version,43);
  assert.equal(migrated.flex.ru,"custom");
  assert.equal(migrated.easyEnabled,true);
  assert.equal(migrated.flexEasy,false);
  await upgraded.close();
});
