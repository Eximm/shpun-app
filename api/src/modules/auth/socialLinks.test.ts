import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";

let emails: any[] = [], linked: any[] = [], callbackCalls = 0, synced = 0;
let providerVerified = true, logicalError = false, unsafeRedirect = false;
const shm = createServer(async (req, res) => {
  let raw = ""; for await (const chunk of req) raw += chunk;
  const url = new URL(req.url!, "https://shm.invalid");
  res.setHeader("content-type", "application/json");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname.endsWith("/user/email")) return send({ data: emails });
  if (url.pathname.endsWith("/template/shpun_account_links")) {
    if (raw && JSON.parse(raw).sync_provider && linked[0]?.emailVerified) {
      synced++;
      emails = [{ email: linked[0].login, email_verified: 1 }];
    }
    return send({ ok: 1, accounts: linked });
  }
  if (url.pathname.includes("/oauth2/init/")) {
    const provider = url.pathname.split("/").at(-1), state = randomUUID();
    const auth = new URL(unsafeRedirect ? "https://evil.invalid/authorize" : provider === "google" ? "https://accounts.google.com/o/oauth2/v2/auth" : "https://oauth.yandex.ru/authorize");
    auth.searchParams.set("state", state); auth.searchParams.set("redirect_uri", url.searchParams.get("redirect_uri")!);
    assert.equal(url.searchParams.get("bind_to_profile"), "1");
    assert.ok(url.searchParams.get("session_id"));
    return send({ data: [{ auth_url: auth.toString(), state }] });
  }
  if (url.pathname.includes("/oauth2/callback/")) {
    callbackCalls++;
    if (logicalError) return send({ data: [{ error: "Email already linked to another user" }] });
    linked = [{ login: "provider@gmail.com", type: url.pathname.split("/").at(-1) + "_oauth2", emailVerified: providerVerified ? 1 : 0 }];
    return send({ data: [{ msg: "Successfully bound" }] });
  }
  res.statusCode = 404; return send({ error: "unexpected" });
});
await new Promise<void>(resolve => shm.listen(0, "127.0.0.1", resolve));
process.env.SHM_BASE = `http://127.0.0.1:${(shm.address() as any).port}/shm/`;
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-social-links-"));
process.env.APP_ORIGIN = "https://app.shpun.net";
process.env.SHPUN_OAUTH_GOOGLE_ENABLED = "true";
process.env.SHPUN_OAUTH_YANDEX_ENABLED = "true";
const { default: Fastify } = await import("fastify");
const { socialLinkRoutes } = await import("./socialLinks.js");
const { readUserEmails } = await import("../../shared/shm/userEmail.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
const app = Fastify(); await app.register(socialLinkRoutes, { prefix: "/api" });
for (const sid of ["owner", "other"]) putSession(sid, { shmSessionId: sid, shmUserId: sid === "owner" ? 123 : 456, createdAt: Date.now() });
const headers = { "x-app-sid": "owner" };
const start = (provider = "google") => app.inject({ method: "POST", url: `/api/user/signin-accounts/${provider}/link`, headers });
const callback = (state: string, session = "owner") => app.inject({ url: `/api/auth/link/google/callback?state=${state}&code=test-code`, headers: { "x-app-sid": session } });
async function state() { const r = await start(); assert.equal(r.statusCode, 200); return new URL(r.json().url).searchParams.get("state")!; }
test.beforeEach(() => { emails = []; linked = []; providerVerified = true; logicalError = false; unsafeRedirect = false; });
test.after(async () => { await app.close(); shm.closeAllConnections(); await new Promise<void>(resolve => shm.close(() => resolve())); });

test("binding requires a session, configuration, and an approved provider URL", async () => {
  assert.equal((await app.inject({ url: "/api/user/signin-accounts" })).statusCode, 401);
  process.env.SHPUN_OAUTH_GOOGLE_ENABLED = "false";
  assert.equal((await start()).statusCode, 503);
  process.env.SHPUN_OAUTH_GOOGLE_ENABLED = "true";
  unsafeRedirect = true; assert.equal((await start()).statusCode, 502);
});
test("callback is session-bound and single-use; verified provider mail is confirmed without a code", async () => {
  const flow = await state(), before = callbackCalls;
  assert.equal((await callback(flow, "other")).headers.location, "/profile?account_link=failed");
  assert.equal(callbackCalls, before);
  const result = await callback(flow);
  assert.equal(result.headers.location, "/profile?account_link=success");
  assert.equal(synced > 0, true);
  assert.equal((await readUserEmails("owner"))[0].emailVerified, true);
  assert.equal((await readUserEmails("owner")).length, 1, "same provider and manual address count once");
  assert.equal((await callback(flow)).headers.location, "/profile?account_link=failed");
  assert.equal(callbackCalls, before + 1);
});
test("an unverified provider claim never grants verification", async () => {
  providerVerified = false;
  assert.equal((await callback(await state())).headers.location, "/profile?account_link=success");
  assert.equal((await readUserEmails("owner"))[0].emailVerified, false);
  assert.equal(emails.length, 0, "unverified provider cannot confirm a recovery address");
});
test("logical SHM errors do not link or switch the app session", async () => {
  const flow = await state(); logicalError = true;
  assert.equal((await callback(flow)).headers.location, "/profile?account_link=failed");
  assert.deepEqual(linked, []);
});
test("the address limit is checked both before leaving and on return", async () => {
  const flow = await state(), before = callbackCalls;
  emails = [1, 2, 3].map(n => ({ email: `mail${n}@gmail.com`, email_verified: 1 }));
  assert.equal((await start()).statusCode, 409);
  assert.equal((await callback(flow)).headers.location, "/profile?account_link=failed");
  assert.equal(callbackCalls, before);
});
