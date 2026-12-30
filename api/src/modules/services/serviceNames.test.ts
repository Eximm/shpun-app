import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// TEST STUB of billing: each session sees only its own services.
const lists: Record<string, any[]> = {
  one: [
    { user_service_id: 11, service_id: 51, status: "ACTIVE", service: { name: "Flex", category: "remnawave" } },
    { user_service_id: 12, service_id: 50, parent: 11, status: "ACTIVE", service: { name: "Flex Plus", category: "remnawave-wl" } },
  ],
  two: [{ user_service_id: 21, service_id: 51, status: "ACTIVE", service: { name: "Flex", category: "remnawave" } }],
};
const calls: string[] = [];
let down = false;
const shm = http.createServer((req, res) => {
  calls.push(req.method ?? "");
  const sid = Object.keys(lists).find((k) => JSON.stringify(req.headers).includes(`billing-${k}`));
  res.statusCode = down ? 502 : 200;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ data: sid ? lists[sid] : [] }));
});
await new Promise<void>((resolve) => shm.listen(0, "127.0.0.1", resolve));
process.env.SHM_BASE = `http://127.0.0.1:${(shm.address() as any).port}/shm/`;
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-service-names-"));
const { default: Fastify } = await import("fastify");
const { servicesRoutes } = await import("./routes.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
putSession("s-one", { shmSessionId: "billing-one", shmUserId: 1, login: "one", createdAt: Date.now() });
putSession("s-two", { shmSessionId: "billing-two", shmUserId: 2, login: "two", createdAt: Date.now() });
const app = Fastify();
await app.register(servicesRoutes, { prefix: "/api" });
test.after(async () => { await app.close(); shm.close(); });

const names = async (sid: string) => (await app.inject({ url: "/api/services", headers: { "x-app-sid": sid } })).json()
  .items.map((x: any) => [x.userServiceId, x.title, x.displayName]);
const put = async (sid: string | null, usi: number | string, payload: any) => {
  const r = await app.inject({ method: "PUT", url: `/api/services/${usi}/name`, headers: sid ? { "x-app-sid": sid } : {}, payload });
  return [r.statusCode, r.json().displayName ?? r.json().error ?? null];
};

test("the owner names a service, billing keeps the plan name and is only read", async () => {
  assert.deepEqual(await names("s-one"), [[11, "Flex", null], [12, "Flex Plus", null]]);
  assert.deepEqual(await put("s-one", 11, { displayName: "  Мамин телефон " }), [200, "Мамин телефон"]);
  assert.deepEqual(await names("s-one"), [[11, "Flex", "Мамин телефон"], [12, "Flex Plus", null]]);
  assert.deepEqual(await names("s-two"), [[21, "Flex", null]]);
  assert.deepEqual(await put("s-one", 11, { displayName: " " }), [200, null]);
  assert.deepEqual((await names("s-one"))[0], [11, "Flex", null]);
  assert.deepEqual([...new Set(calls)], ["GET"]);
});

test("someone else's, an additional or an unknown service cannot be named", async () => {
  assert.deepEqual(await put("s-one", 21, { displayName: "x" }), [404, "service_not_found"]);
  assert.deepEqual(await put("s-one", 12, { displayName: "x" }), [404, "service_not_found"]);
  assert.deepEqual(await put("s-one", "abc", { displayName: "x" }), [400, "bad_request"]);
  assert.deepEqual(await put(null, 11, { displayName: "x" }), [401, "not_authenticated"]);
  assert.deepEqual(await names("s-two"), [[21, "Flex", null]]);
});

test("only a short plain name is accepted, and nothing changes while billing is down", async () => {
  await put("s-one", 11, { displayName: "Дача" });
  for (const payload of [{}, { displayName: 5 }, { displayName: "я".repeat(41) }, { displayName: "a\nb" }, { displayName: "a\u202eb" }])
    assert.deepEqual(await put("s-one", 11, payload), [400, "invalid_name"]);
  assert.equal((await put("s-one", 11, { displayName: "😀".repeat(40) }))[0], 200);
  await put("s-one", 11, { displayName: "Дача" });
  down = true;
  assert.equal((await put("s-one", 11, { displayName: "Дом" }))[0], 502);
  down = false;
  assert.equal((await names("s-one"))[0][2], "Дача");
});
