import { createHash, createHmac, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type JWTPayload } from "jose";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { linkDb as db } from "../../shared/linkdb/db.js";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";

const TTL = 300_000;
const keys = createRemoteJWKSet(new URL("https://oauth.telegram.org/.well-known/jwks.json"), { timeoutDuration: 5000 });
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
db.exec(`CREATE TABLE IF NOT EXISTS telegram_oidc_requests (
  id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL, nonce TEXT NOT NULL,
  context TEXT NOT NULL, expires_at INTEGER NOT NULL
); CREATE INDEX IF NOT EXISTS telegram_oidc_expiry ON telegram_oidc_requests(expires_at);`);
type Challenge = { id: string; secret_hash: string; nonce: string; context: string; expires_at: number };
export function telegramOidcConfig() {
  const clientId = String(process.env.TELEGRAM_OIDC_CLIENT_ID || "").trim();
  return { enabled: process.env.TELEGRAM_OIDC_ENABLED === "1" && /^\d+$/.test(clientId) && Boolean(process.env.SHM_TELEGRAM_BOT_TOKEN), clientId };
}
export async function verifyTelegramIdToken(token: string, clientId: string, nonce: string, getKey: JWTVerifyGetKey = keys) {
  const { payload } = await jwtVerify(token, getKey, {
    issuer: "https://oauth.telegram.org", audience: clientId, algorithms: ["RS256", "ES256"],
    maxTokenAge: "5m", requiredClaims: ["sub", "iat", "exp", "nonce", "id"], clockTolerance: 10,
  });
  if (payload.nonce !== nonce) throw new Error("telegram_nonce_mismatch");
  // Telegram deployments return this signed profile claim as a JSON number
  // or a decimal string. Normalize only `id`; `sub` is a separate identifier.
  const rawId = payload.id;
  if (typeof rawId !== "number" && !(typeof rawId === "string" && /^[1-9]\d{0,15}$/.test(rawId))) throw new Error("telegram_id_invalid");
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("telegram_id_invalid");
  return { ...payload, id };
}
// SHM currently consumes classic Telegram payloads. Bridge only verified OIDC
// identities into that native format; never trust claims supplied by the client.
export function telegramClaimsToShmPayload(claims: JWTPayload, botToken: string) {
  const payload: Record<string, string> = {
    id: String(claims.id), auth_date: String(Math.floor(Date.now() / 1000)),
    first_name: String(claims.given_name || claims.name || "Telegram").slice(0, 100),
  };
  if (typeof claims.family_name === "string") payload.last_name = claims.family_name.slice(0, 100);
  if (typeof claims.preferred_username === "string") payload.username = claims.preferred_username.slice(0, 64);
  if (typeof claims.picture === "string" && claims.picture.startsWith("https://")) payload.photo_url = claims.picture.slice(0, 2048);
  const check = Object.keys(payload).sort().map(key => `${key}=${payload[key]}`).join("\n");
  payload.hash = createHmac("sha256", createHash("sha256").update(botToken).digest()).update(check).digest("hex");
  return payload;
}
export function telegramOidcRoutes(app: FastifyInstance, complete: (req: FastifyRequest, reply: FastifyReply, body: Record<string, unknown>) => Promise<unknown>, getKey: JWTVerifyGetKey = keys) {
  const prune = () => db.prepare("DELETE FROM telegram_oidc_requests WHERE expires_at<=?").run(Date.now());
  prune(); const timer = setInterval(prune, 60_000); timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  app.get("/auth/telegram_oidc/config", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const config = telegramOidcConfig();
    return { ok: true, enabled: config.enabled, ...(config.enabled ? { clientId: config.clientId } : {}) };
  });
  app.post("/auth/telegram_oidc/begin", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const config = telegramOidcConfig();
    if (!config.enabled) return reply.code(503).send({ ok: false, error: "telegram_oidc_disabled" });
    prune();
    const body = (req.body || {}) as Record<string, unknown>;
    const session = getSessionFromRequest(req);
    if (body.mode === "bind" && !session?.shmUserId) return reply.code(401).send({ ok: false, error: "not_authenticated" });
    const context = { mode: body.mode === "bind" ? "bind" : body.mode === "register" ? "register" : "login", bindUserId: body.mode === "bind" ? session?.shmUserId : undefined, partner_id: body.partner_id, referral_alias: body.referral_alias };
    const id = randomBytes(24).toString("base64url"), secret = randomBytes(32).toString("base64url"), nonce = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO telegram_oidc_requests VALUES(?,?,?,?,?)").run(id, digest(secret), nonce, JSON.stringify(context), Date.now() + TTL);
    return { ok: true, id, secret, nonce, clientId: config.clientId, expiresAt: Date.now() + TTL };
  });
  app.post("/auth/telegram_oidc/complete", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const config = telegramOidcConfig();
    if (!config.enabled) return reply.code(503).send({ ok: false, error: "telegram_oidc_disabled" });
    const body = (req.body || {}) as Record<string, unknown>;
    const id = String(body.id || ""), secret = String(body.secret || ""), token = String(body.id_token || "");
    const row = db.prepare("SELECT * FROM telegram_oidc_requests WHERE id=? AND expires_at>?").get(id, Date.now()) as Challenge | undefined;
    if (!row || row.secret_hash !== digest(secret) || token.length > 16384) return reply.code(401).send({ ok: false, error: "telegram_oidc_invalid" });
    const context = JSON.parse(row.context);
    if (context.mode === "bind" && getSessionFromRequest(req)?.shmUserId !== context.bindUserId) return reply.code(401).send({ ok: false, error: "not_authenticated" });
    let claims: JWTPayload;
    try { claims = await verifyTelegramIdToken(token, config.clientId, row.nonce, getKey); }
    catch (error: unknown) {
      // Emit only a bounded error category and claim name, never the JWT,
      // key, payload, identity, exception object or provider response.
      const value = error as { code?: string; claim?: string; message?: string };
      const codes: Record<string, string> = { ERR_JWT_CLAIM_VALIDATION_FAILED: "claim_validation", ERR_JWT_EXPIRED: "expired_token", ERR_JWS_SIGNATURE_VERIFICATION_FAILED: "signature", ERR_JWKS_TIMEOUT: "key_timeout", ERR_JWKS_NO_MATCHING_KEY: "key_not_found" };
      const reason = codes[value.code || ""] || (value.message === "telegram_nonce_mismatch" ? "nonce_mismatch" : value.message === "telegram_id_invalid" ? "id_format" : "token_validation");
      const claim = ["id", "sub", "iat", "exp", "iss", "aud", "nonce", "nbf"].includes(value.claim || "") ? value.claim : undefined;
      req.log.warn({ event: "TELEGRAM_OIDC_REJECTED", reason, claim }, "telegram_oidc_rejected");
      return reply.code(401).send({ ok: false, error: "telegram_oidc_invalid" });
    }
    // Atomic consume after verification, before session creation. Replay and
    // concurrent completions cannot authorize a second browser session.
    const consumed = db.prepare("DELETE FROM telegram_oidc_requests WHERE id=? AND secret_hash=? AND expires_at>?").run(id, digest(secret), Date.now());
    if (consumed.changes !== 1) return reply.code(401).send({ ok: false, error: "telegram_oidc_invalid" });
    const payload = telegramClaimsToShmPayload(claims, String(process.env.SHM_TELEGRAM_BOT_TOKEN));
    return complete(req, reply, { ...context, ...payload });
  });
}
