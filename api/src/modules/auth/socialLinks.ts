import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { linkDb } from "../../shared/linkdb/db.js";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { shmFetch } from "../../shared/shm/shmClient.js";

import { readSocialAccounts } from "../../shared/shm/socialAccounts.js";
import { readUserEmails } from "../../shared/shm/userEmail.js";
import { MAX_USER_EMAILS, withEmailMutation } from "../user/emailPolicy.js";

const providers = ["google", "yandex"] as const;
type Provider = typeof providers[number];
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const enabled = (p: Provider) => process.env[`SHPUN_OAUTH_${p.toUpperCase()}_ENABLED`] === "true";
function origin() {
  const url = new URL(String(process.env.SHPUN_OAUTH_ORIGIN || process.env.APP_ORIGIN?.split(",")[0] || ""));
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("invalid_oauth_origin");
  return url.origin;
}
function payload(response: any) {
  return Array.isArray(response?.data) ? response.data[0] : response?.data ?? response;
}
async function accounts(sid: string) {
  return readSocialAccounts(sid);
}
linkDb.exec(`CREATE TABLE IF NOT EXISTS app_oauth_link_flows (
  state_hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL, provider TEXT NOT NULL, expires_at INTEGER NOT NULL
)`);

// SHM owns provider credentials, PKCE, nonce/token validation and account ownership.
// This adapter adds a one-use flow bound to the current app session; it never logs
// the user into a different SHM account or accepts a session from a callback URL.
export async function socialLinkRoutes(app: FastifyInstance) {
  app.get("/user/signin-accounts", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) return reply.code(401).send({ ok: false, error: "not_authenticated" });
    if (!providers.some(enabled)) return { ok: true, providers: [] };
    try {
      const rows = await accounts(s.shmSessionId);
      return { ok: true, providers: providers.map(provider => ({
        provider, available: enabled(provider),
        accounts: rows.filter(row => row.type === `${provider}_oauth2`).map(row => ({ login: String(row.login || ""), emailVerified: row.emailVerified })),
      })) };
    } catch { return reply.code(502).send({ ok: false, error: "accounts_unavailable" }); }
  });

  app.post<{ Params: { provider: Provider } }>("/user/signin-accounts/:provider/link", { schema: { params: {
    type: "object", required: ["provider"], properties: { provider: { type: "string", enum: providers } },
  } } }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const s = getSessionFromRequest(req), provider = req.params.provider;
    if (!s?.shmSessionId) return reply.code(401).send({ ok: false, error: "not_authenticated" });
    if (!enabled(provider)) return reply.code(503).send({ ok: false, error: "provider_not_configured" });
    try {
      if ((await accounts(s.shmSessionId)).some(row => row.type === `${provider}_oauth2`)) {
        return reply.code(409).send({ ok: false, error: "provider_already_linked" });
      }
      if ((await readUserEmails(s.shmSessionId)).length >= MAX_USER_EMAILS) return reply.code(409).send({ ok: false, error: "email_limit_reached" });
      const redirectUri = `${origin()}/api/auth/link/${provider}/callback`;
      const r = await shmFetch<any>(s.shmSessionId, `v1/oauth2/init/${provider}`, { query: {
        redirect_uri: redirectUri, bind_to_profile: 1, bind_only_if_new: 1, session_id: s.shmSessionId, ttl: 600,
      } });
      const data = payload(r.json);
      if (!r.ok || data?.error || !data?.auth_url || !data?.state) throw new Error("oauth_init_failed");
      const url = new URL(data.auth_url);
      if (url.protocol !== "https:" || url.username || url.password
        || url.hostname !== (provider === "google" ? "accounts.google.com" : "oauth.yandex.ru")
        || url.searchParams.get("state") !== data.state || url.searchParams.get("redirect_uri") !== redirectUri) throw new Error("invalid_provider_redirect");
      const now = Date.now();
      linkDb.prepare("DELETE FROM app_oauth_link_flows WHERE expires_at < ?").run(now);
      linkDb.prepare("DELETE FROM app_oauth_link_flows WHERE session_hash=? AND provider=?").run(digest(s.shmSessionId), provider);
      linkDb.prepare("INSERT INTO app_oauth_link_flows VALUES (?, ?, ?, ?)").run(digest(data.state), digest(s.shmSessionId), provider, now + 600000);
      return { ok: true, url: url.toString() };
    } catch { return reply.code(502).send({ ok: false, error: "provider_link_failed" }); }
  });

  app.get<{ Params: { provider: Provider }; Querystring: { state: string; code?: string; error?: string } }>("/auth/link/:provider/callback", { schema: {
    params: { type: "object", required: ["provider"], properties: { provider: { type: "string", enum: providers } } },
    querystring: { type: "object", required: ["state"], properties: {
      state: { type: "string", minLength: 16, maxLength: 256 }, code: { type: "string", maxLength: 4096 }, error: { type: "string", maxLength: 256 },
    } },
  } }, async (req, reply) => {
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
    const s = getSessionFromRequest(req), provider = req.params.provider;
    if (!s?.shmSessionId) return reply.redirect("/login");
    const flow = linkDb.prepare(`DELETE FROM app_oauth_link_flows WHERE state_hash=? AND session_hash=?
      AND provider=? AND expires_at>=? RETURNING state_hash`).get(digest(req.query.state), digest(s.shmSessionId), provider, Date.now());
    if (!flow || !enabled(provider) || req.query.error || !req.query.code) return reply.redirect("/profile?account_link=failed");
    try {
      const owner = Number(s.shmUserId ?? s.userId);
      const linked = await withEmailMutation(owner, async () => {
        if ((await accounts(s.shmSessionId)).some(row => row.type === `${provider}_oauth2`)) throw new Error("provider_already_linked");
        if ((await readUserEmails(s.shmSessionId)).length >= MAX_USER_EMAILS) throw new Error("email_limit_reached");
        const r = await shmFetch<any>(s.shmSessionId, `v1/oauth2/callback/${provider}`, { query: {
          state: req.query.state, code: req.query.code, redirect_uri: `${origin()}/api/auth/link/${provider}/callback`,
          bind_to_profile: 1, bind_only_if_new: 1, session_id: s.shmSessionId,
        } });
        const data = payload(r.json);
        if (!r.ok || data?.error || data?.session_id || !(await accounts(s.shmSessionId)).some(row => row.type === `${provider}_oauth2`)) throw new Error("link_failed");
        await readSocialAccounts(s.shmSessionId, provider);
        return true;
      });
      if (!linked) throw new Error("email_change_in_progress");
      return reply.redirect("/profile?account_link=success");
    } catch { return reply.redirect("/profile?account_link=failed"); }
  });
}
