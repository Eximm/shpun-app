import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from "jose";
const directory = mkdtempSync(join(tmpdir(), "shpun-oidc-"));
process.env.DATA_DIR = directory;
process.env.SHM_TELEGRAM_BOT_TOKEN = "123:test-token";
process.env.TELEGRAM_OIDC_CLIENT_ID = "123";
const { telegramOidcRoutes } = await import("./telegramOidc.js");
const { verifyTelegramWidgetPayload } = await import("../../shared/telegram/verifyInitData.js");
const { linkDb } = await import("../../shared/linkdb/db.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
after(() => { linkDb.close(); rmSync(directory, { recursive: true, force: true }); });
const pair = await generateKeyPair("RS256");
const key = await exportJWK(pair.publicKey); key.kid = "test"; key.alg = "RS256";
const getKey = createLocalJWKSet({ keys: [key] });
const signed = (nonce: string, extra: Record<string, unknown> = {}, audience = "123") => new SignJWT({ nonce, id: 456, given_name: "Selected", preferred_username: "selected_account", ...extra })
  .setProtectedHeader({ alg: "RS256", kid: "test" }).setIssuer("https://oauth.telegram.org").setAudience(audience).setSubject("opaque-sub-not-telegram-id").setIssuedAt().setExpirationTime("5m").sign(pair.privateKey);

test("official login validates signatures and binds one-time results to the originating browser and requested operation", async () => {
  const app = Fastify(); const calls: Record<string, unknown>[] = [];
  telegramOidcRoutes(app, async (_req, _reply, body) => { calls.push(body); assert.ok(verifyTelegramWidgetPayload(body, process.env.SHM_TELEGRAM_BOT_TOKEN!)); return { ok: true, id: body.id, mode: body.mode }; }, getKey);
  const post = (path: string, body: Record<string, unknown>, cookie = "") => app.inject({ method: "POST", url: `/auth/telegram_oidc/${path}`, payload: body, headers: { cookie } });
  try {
    process.env.TELEGRAM_OIDC_ENABLED = "0";
    assert.equal((await app.inject("/auth/telegram_oidc/config")).json().enabled, false);
    assert.equal((await post("begin", {})).statusCode, 503);
    process.env.TELEGRAM_OIDC_ENABLED = "1";
    const a = (await post("begin", { mode: "login" })).json();
    const jwt = await signed(a.nonce);
    assert.equal((await post("complete", { ...a, secret: "wrong", id_token: jwt })).statusCode, 401);
    assert.equal((await post("complete", { ...a, id_token: jwt.slice(0, -10) + "invalid" })).statusCode, 401);
    assert.equal((await post("complete", { ...a, id_token: await signed("wrong-nonce") })).statusCode, 401);
    assert.equal((await post("complete", { ...a, id_token: await signed(a.nonce, {}, "another-client") })).statusCode, 401);
    assert.equal((await post("complete", { ...a, id_token: await signed(a.nonce, { id: undefined }) })).statusCode, 401, "never use OIDC sub as Telegram ID");
    const responses = await Promise.all([post("complete", { ...a, mode: "register", id_token: jwt }), post("complete", { ...a, id_token: jwt })]);
    assert.deepEqual(responses.map(r => r.statusCode).sort(), [200, 401]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, "456"); assert.equal(calls[0].mode, "login", "client cannot change login to registration at completion");
    const stringId = (await post("begin", {})).json();
    assert.equal((await post("complete", { ...stringId, id_token: await signed(stringId.nonce, { id: "456" }) })).json().id, "456", "signed numeric-string Telegram ID reaches the same billing identity");
    for (const invalidId of ["456.0", "4e2", "", "0", -1, "9007199254740992"]) {
      const invalid = (await post("begin", {})).json();
      assert.equal((await post("complete", { ...invalid, id_token: await signed(invalid.nonce, { id: invalidId }) })).statusCode, 401);
    }
    const expired = (await post("begin", {})).json();
    linkDb.prepare("UPDATE telegram_oidc_requests SET expires_at=0 WHERE id=?").run(expired.id);
    assert.equal((await post("complete", { ...expired, id_token: await signed(expired.nonce) })).statusCode, 401);
    assert.equal((await post("begin", { mode: "bind" })).statusCode, 401);
    putSession("account-one", { shmUserId: 1, shmSessionId: "shm-one", createdAt: Date.now() });
    putSession("account-two", { shmUserId: 2, shmSessionId: "shm-two", createdAt: Date.now() });
    const bind = (await post("begin", { mode: "bind" }, "sid=account-one")).json();
    const bindBody = { ...bind, id_token: await signed(bind.nonce) };
    assert.equal((await post("complete", bindBody, "sid=account-two")).statusCode, 401);
    assert.equal((await post("complete", bindBody, "sid=account-one")).statusCode, 200);
    assert.equal(calls.at(-1)?.mode, "bind");
  } finally { await app.close(); }
});
