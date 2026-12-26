// api/src/modules/user/routes.ts

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { clientIpFromRequest } from "../../shared/http/clientIpContext.js";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { fetchMe } from "./me.js";
import {
  shmDeleteUserEmail,
  shmFetch,
  shmGetMe,
  shmRequestUserEmailVerify,
  shmSetUserEmail,
  shmShpunAppAdminStatus,
  shmShpunAppReferralBonusDismiss,
  shmShpunAppReferralBonusStatus,
  shmShpunAppTemplate,
  shmTelegramWebAuthBind,
  toFormUrlEncoded,
} from "../../shared/shm/shmClient.js";
import {
  validateRegistrationEmail,
  validateRegistrationEmailBasic,
} from "../../shared/utils/email.js";
import { recordSupportNotifyRecipient } from "../support/notifyRepo.js";
import { readCurrentEmail, readUserEmails } from "../../shared/shm/userEmail.js";

import { MAX_USER_EMAILS, withEmailMutation } from "./emailPolicy.js";

// ─── helpers ─────────────────────────────────────────────────────────────────

function toDisplayName(me: any): string {
  const fullName = String(me?.full_name ?? "").trim();
  const login    = String(me?.login    ?? "").trim();
  const id = me?.user_id;
  return fullName || login || (id ? `User #${id}` : "User");
}

function toNum(v: any, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeEmail(input: any): string {
  return String(input ?? "").trim().toLowerCase();
}

function extractShmMessage(payload: any): string {
  const candidates = [
    payload?.msg, payload?.message, payload?.error,
    payload?.data?.msg, payload?.data?.message,
    payload?.data?.[0]?.msg, payload?.data?.[0]?.message,
  ];
  for (const v of candidates) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return "";
}

function extractTelegramIdFromWidgetPayload(payload: any): string {
  const raw = payload?.id ?? payload?.user?.id;
  const id = String(raw ?? "").trim();
  return /^\d+$/.test(id) ? id : "";
}

function extractTelegramIdFromShmTelegram(payload: any): string {
  const candidates = [
    payload?.user_id,
    payload?.telegram?.user_id,
    payload?.data?.user_id,
    payload?.data?.telegram?.user_id,
    payload?.data?.[0]?.user_id,
  ];
  for (const v of candidates) {
    const id = String(v ?? "").trim();
    if (/^\d+$/.test(id)) return id;
  }
  return "";
}

function isAlreadyBoundTelegramMessage(msg: string): boolean {
  const s = String(msg || "").trim().toLowerCase();
  return s.includes("already bound");
}

function getClientIp(req: any): string {
  return clientIpFromRequest(req);
}

function isProbablyEmptyTelegramWidgetPayload(p: any): boolean {
  if (!p || typeof p !== "object") return true;
  if (Object.keys(p).length === 0) return true;
  const hasHash = typeof p.hash === "string" && p.hash.trim().length > 0;
  const hasAuthDate =
    typeof p.auth_date === "string" || typeof p.auth_date === "number";
  const hasId = typeof p.id === "string" || typeof p.id === "number";
  return !(hasHash && hasAuthDate && hasId);
}

function pickTelegramWidgetPayload(p: any): Record<string, any> {
  const src = p && typeof p === "object" ? p : {};
  const out: Record<string, any> = {};
  if (src.id != null) out.id = src.id;
  if (src.auth_date != null) out.auth_date = src.auth_date;
  if (src.hash != null) out.hash = src.hash;
  if (src.username != null) out.username = src.username;
  if (src.first_name != null) out.first_name = src.first_name;
  if (src.last_name != null) out.last_name = src.last_name;
  if (src.photo_url != null) out.photo_url = src.photo_url;
  return out;
}

function isAlreadyInUseMessage(msg: string): boolean {
  return String(msg || "").trim().toLowerCase().includes("already in use");
}

function parseAdminStatus(v: any) {
  const json = v?.json ?? {};
  const role = String(json?.role ?? "").trim();
  const isAdminRaw = json?.is_admin;
  const isAdmin =
    isAdminRaw === 1 || isAdminRaw === "1" || isAdminRaw === true ||
    role.toLowerCase() === "admin";
  return { role: role || null, isAdmin };
}

async function fetchTelegramUser(sessionId: string) {
  const r = await shmFetch<any>(sessionId, "v1/telegram/user", { method: "GET" });
  if (!r.ok) return null;
  return r.json ?? null;
}

async function markOnboardingStep(sessionId: string, step: string) {
  try {
    await shmFetch<any>(null, "v1/template/shpun_app", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: toFormUrlEncoded({ session_id: sessionId, action: "onboarding.mark", step }),
    });
  } catch { /* best-effort */ }
}

async function callShpunAppAction(
  sessionId: string,
  action: string,
  params?: Record<string, any>
) {
  const result = await shmFetch<any>(null, "v1/template/shpun_app", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: toFormUrlEncoded({ session_id: sessionId, action, ...(params ?? {}) }),
  });
  if (result.ok && result.json && typeof result.json === "object" && result.json.ok === 0) {
    return { ...result, ok: false, status: 422 };
  }
  return result;
}

// ─── routes ──────────────────────────────────────────────────────────────────

export async function bindTelegramWidgetRequest(req: FastifyRequest, reply: FastifyReply, body: any) {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }


    if (isProbablyEmptyTelegramWidgetPayload(body)) {
      return reply.code(400).send({ ok: false, error: "missing_telegram_payload" });
    }

    let uid = Number((s as any)?.shmUserId ?? 0) || 0;
    if (!uid) {
      try {
        const me = await fetchMe(s.shmSessionId);
        uid = Number((me as any)?.meRaw?.user_id ?? 0) || 0;
      } catch {
        uid = 0;
      }
    }
    if (!uid) {
      return reply.code(502).send({ ok: false, error: "shm_user_lookup_failed" });
    }

    const r = await shmTelegramWebAuthBind(
      s.shmSessionId,
      pickTelegramWidgetPayload(body),
      getClientIp(req)
    );

    const msg = extractShmMessage(r.json);
    const bindResponse = r.json as any;
    const bindResult = Array.isArray(bindResponse?.data)
      ? bindResponse.data[0]
      : bindResponse?.data ?? bindResponse;
    const apiError = String(bindResult?.error ?? bindResponse?.error ?? "").trim();
    const alreadyBound = isAlreadyBoundTelegramMessage(apiError || msg);
    const telegramId = extractTelegramIdFromWidgetPayload(body);

    if ((!r.ok || apiError) && !alreadyBound) {
      const conflict = /already exists|already bound/i.test(apiError || msg);
      const status = conflict ? 409 : r.status >= 400 ? r.status : 422;
      return reply.code(status).send({
        ok: false,
        error: apiError || msg || "shm_telegram_bind_failed",
        message: msg || null,
        details: msg || String(r.text ?? "").slice(0, 300) || null,
        detail: r.json ?? r.text ?? null,
        shm: { status: r.status },
      });
    }

    if (!telegramId) {
      return reply.code(400).send({ ok: false, error: "telegram_id_missing" });
    }

    if (alreadyBound) {
      const currentTg = await fetchTelegramUser(s.shmSessionId);
      const currentTgId = extractTelegramIdFromShmTelegram(currentTg);
      if (currentTgId !== telegramId) {
        return reply.code(409).send({
          ok: false,
          error: "telegram_already_bound_to_another_account",
          message: "Telegram account is already connected to another profile.",
        });
      }
    }

    // SHM 3.x уже создает запись Telegram через подписанный web-auth запрос выше.
    // Шаблон сохраняет только метаданные ShpunApp и не должен менять login2.
    const metadataRes = await callShpunAppAction(s.shmSessionId, "auth.telegram", {
      telegram_id: telegramId,
      telegram_login: String(body?.username ?? "").trim(),
    });
    const metadataMsg = extractShmMessage(metadataRes.json);
    const metadataApiError = String((metadataRes.json as any)?.error ?? "").trim();
    if (!metadataRes.ok || metadataApiError) {
      return reply.code(metadataRes.status === 409 ? 409 : metadataRes.status || 502).send({
        ok: false,
        error: metadataApiError || metadataMsg || "telegram_metadata_update_failed",
        message: metadataMsg || null,
        details: "telegram_metadata_update_failed",
        shm: { status: metadataRes.status },
      });
    }

    const tg = await fetchTelegramUser(s.shmSessionId);
    return reply.send({ ok: true, telegram: tg ?? null, result: r.json ?? null });
}

export async function userRoutes(app: FastifyInstance) {
  // GET /me
  app.get("/me", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const [meRes, emailRes, tgRes, adminRes, referralBonusRes] = await Promise.allSettled([
      fetchMe(s.shmSessionId),
      readCurrentEmail(s.shmSessionId).catch(() => ({ email: null, emailVerified: null })),
      fetchTelegramUser(s.shmSessionId),
      shmShpunAppAdminStatus(s.shmSessionId),
      shmShpunAppReferralBonusStatus(s.shmSessionId),
    ]);

    const meResult = meRes.status === "fulfilled" ? meRes.value : null;
    if (!meResult?.ok) {
      const err = meResult ?? { status: 502, error: "me_failed", shm: null };
      return reply.code((err as any).status || 502).send({
        ok: false, error: (err as any).error, shm: (err as any).shm,
      });
    }

    const meRaw = meResult.meRaw;
    const { email, emailVerified } =
      emailRes.status === "fulfilled" ? emailRes.value : { email: null, emailVerified: null };
    const tg        = tgRes.status === "fulfilled" ? tgRes.value : null;
    const adminRaw  = adminRes.status === "fulfilled" ? adminRes.value : null;
    const admin     = adminRaw?.ok ? parseAdminStatus(adminRaw) : { role: null as string | null, isAdmin: false };
    if (admin.isAdmin) {
      // Existing billing/auth logic confirmed admin access. Remember the user
      // only as a delivery recipient for in-app support notifications
      // (delivery-only registry, never an authorization source).
      try { recordSupportNotifyRecipient(toNum(meRaw.user_id, 0)); } catch { /* best-effort */ }
    }
    const referralBonusRaw = referralBonusRes.status === "fulfilled"
      ? (referralBonusRes.value as any)?.json
      : null;

    const telegram = tg ? {
      login:    tg.login    ?? null,
      username: tg.username ?? null,
      chatId:   tg.chat_id  ?? null,
      status:   tg?.ShpynSDNSystem?.status ?? null,
    } : null;

    const payload: any = {
      ok: true,
      authSessionId: String((s as any)?.createdAt ?? ""),
      profile: {
        id:          toNum(meRaw.user_id, 0),
        displayName: toDisplayName(meRaw),
        login:       meRaw.login  ?? null,
        login2:      meRaw.login2 ?? null,
        fullName:    meRaw.full_name ?? null,
        phone:       meRaw.phone ?? null,
        passwordStepDone: meResult.me.passwordStepDone,
        emailStepDone:    meResult.me.emailStepDone,
        email,
        emailVerified,
        created:   meResult.me.created   ?? null,
        lastLogin: meResult.me.lastLogin ?? null,
        role:      admin.role,
        isAdmin:   admin.isAdmin,
      },
      admin,
      telegram,
      balance:       { amount: toNum(meRaw.balance, 0), currency: "RUB" },
      bonus:         toNum(meRaw.bonus, 0),
      discount:      toNum(meRaw.discount, 0),
      referralsCount: toNum(meRaw.referrals_count, 0),
      returnBonus: meResult.me.returnBonus,
      referralBonus: {
        pending: Boolean(referralBonusRaw?.pending),
        percent: toNum(referralBonusRaw?.percent, 0),
        campaign: String(referralBonusRaw?.campaign ?? ""),
        bannerSeen: Boolean(referralBonusRaw?.banner_seen),
      },
      shm: { status: 200 },
    };

    if (process.env.NODE_ENV !== "production") {
      payload.meRaw = meRaw;
    }

    return reply.send(payload);
  });

  app.post("/user/referral-bonus/dismiss", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }
    const result = await shmShpunAppReferralBonusDismiss(s.shmSessionId);
    if (!result.ok || !(result.json as any)?.ok) {
      return reply.code(502).send({ ok: false, error: "bonus_banner_not_saved" });
    }
    return reply.send({ ok: true });
  });

  // POST /user/profile
  app.post("/user/profile", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const full_name = String((req.body as any)?.full_name ?? "").trim();
    const phone = String((req.body as any)?.phone ?? "").trim();
    if (full_name.length > 64) {
      return reply.code(400).send({ ok: false, error: "full_name_too_long" });
    }

    // In SHM 3.x a phone is an account/login, not a simple user field. Do not
    // silently add a second login or remove the existing one from this form.
    const me = await shmGetMe(s.shmSessionId);
    const current = Array.isArray((me.json as any)?.data) ? (me.json as any).data[0] : null;
    if (!me.ok || !current) {
      return reply.code(502).send({ ok: false, error: "profile_read_failed" });
    }
    if (phone !== String(current.phone ?? "").trim()) {
      return reply.code(409).send({ ok: false, error: "phone_change_requires_separate_flow" });
    }

    const r = await shmShpunAppTemplate<any>(s.shmSessionId, "profile.name.update", { full_name });
    const data = Array.isArray((r.json as any)?.data) ? (r.json as any).data[0] : (r.json as any)?.data ?? r.json;
    if (!r.ok || Number(data?.ok) !== 1 || Number(data?.saved) !== 1) {
      return reply.code(502).send({ ok: false, error: "profile_name_update_failed" });
    }

    return reply.send({ ok: true, full_name, phone });
  });

  // GET /user/email
  app.get("/user/email", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    try {
      const emails = await readUserEmails(s.shmSessionId);
      const current = emails[0] ?? { email: null, emailVerified: null };
      return reply.send({ ok: true, ...current, emails, maxEmails: MAX_USER_EMAILS });
    } catch {
      return reply.code(502).send({ ok: false, error: "shm_email_get_failed" });
    }
  });

  // PUT /user/email
  // Добавляем email как ещё одну привязку в SHM, не заменяя прежний адрес.
  // login2 не трогаем: он не должен использоваться как email-поле.
  // Успех возвращаем только если email реально сохранился.
  app.put("/user/email", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const identity = s.shmUserId ?? s.userId;
    const fallback = identity ? null : await fetchMe(s.shmSessionId);
    const owner = identity ?? (fallback?.ok ? fallback.me.userId : null);
    try {
      const result = await withEmailMutation(Number(owner), async () => {
        const email = normalizeEmail((req.body as any)?.email);
        if (!email) return reply.code(400).send({ ok: false, error: "empty_email" });

        const before = await readUserEmails(s.shmSessionId);
        const existing = before.find(entry => entry.email === email);
        if (existing) return reply.send({ ok: true, ...existing });
        if (before.length >= MAX_USER_EMAILS) return reply.code(409).send({ ok: false, error: "email_limit_reached", maxEmails: MAX_USER_EMAILS });

        const emailCheck = await validateRegistrationEmail(email);
        if (!emailCheck.ok) {
          return reply.code(400).send({
            ok: false,
            error: emailCheck.code || "invalid_email",
          });
        }

        const emailRes = await shmSetUserEmail(s.shmSessionId, email);
        const emailMsg = extractShmMessage(emailRes.json);

        if (!emailRes.ok && !isAlreadyInUseMessage(emailMsg)) {
          return reply.code(emailRes.status || 502).send({
            ok: false,
            error: "shm_email_set_failed",
            message: emailMsg || null,
            shm: { status: emailRes.status },
          });
        }

        try {
          const savedEmail = (await readUserEmails(s.shmSessionId)).find((entry) => entry.email === email);

          if (!savedEmail) {
            if (isAlreadyInUseMessage(emailMsg)) {
              return reply.code(409).send({ ok: false, error: "email_already_used" });
            }
            return reply.code(409).send({ ok: false, error: "email_not_saved" });
          }

          void markOnboardingStep(s.shmSessionId, "email");

          return reply.send({
            ok: true,
            email: savedEmail.email,
            emailVerified: savedEmail.emailVerified ?? false,
          });
        } catch {
          return reply.code(502).send({ ok: false, error: "email_save_check_failed" });
        }
      });
      if (result === null) return reply.code(409).send({ ok: false, error: "email_change_in_progress" });
      return result;
    } catch {
      return reply.code(502).send({ ok: false, error: "shm_email_get_failed" });
    }
  });

  // DELETE /user/email
  app.delete("/user/email", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const identity = s.shmUserId ?? s.userId;
    const fallback = identity ? null : await fetchMe(s.shmSessionId);
    const owner = identity ?? (fallback?.ok ? fallback.me.userId : null);
    try {
      const result = await withEmailMutation(Number(owner), async () => {
        const requestedEmail = normalizeEmail((req.body as any)?.email);
        const emails = await readUserEmails(s.shmSessionId).catch(() => null);
        if (!emails) return reply.code(502).send({ ok: false, error: "shm_email_get_failed" });
        if (!requestedEmail && emails.length > 1) {
          return reply.code(400).send({ ok: false, error: "email_required" });
        }
        const email = requestedEmail || emails[0]?.email;
        if (!email) return reply.code(400).send({ ok: false, error: "no_email_set" });
        if (!emails.some((entry) => entry.email === email)) {
          return reply.code(404).send({ ok: false, error: "email_not_found" });
        }
        if (emails.find(entry => entry.email === email)?.providers?.length) return reply.code(409).send({ ok: false, error: "provider_email_linked" });
        if (emails.length <= 1 || (emails.find(entry => entry.email === email)?.emailVerified === true
          && !emails.some(entry => entry.email !== email && entry.emailVerified === true))) {
          return reply.code(409).send({ ok: false, error: "last_recovery_email" });
        }
        const r = await shmDeleteUserEmail(s.shmSessionId, email);
        if (!r.ok) {
          return reply.code(r.status || 502).send({
            ok: false, error: "shm_email_delete_failed", shm: { status: r.status }, text: r.text,
          });
        }

        const remaining = await readUserEmails(s.shmSessionId).catch(() => null);
        if (!remaining || remaining.some((entry) => entry.email === email)) {
          return reply.code(409).send({ ok: false, error: "email_not_deleted" });
        }
        return reply.send({ ok: true });
      });
      if (result === null) return reply.code(409).send({ ok: false, error: "email_change_in_progress" });
      return result;
    } catch {
      return reply.code(502).send({ ok: false, error: "shm_email_get_failed" });
    }
  });

  // Existing app route; SHM 3.x verifies through POST /v1/user/email.
  app.post("/user/email/verify", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const payload = (req.body as any) ?? {};
    const requestedEmail = normalizeEmail(payload?.email);
    const current = requestedEmail
      ? { email: requestedEmail }
      : await readCurrentEmail(s.shmSessionId).catch(() => ({ email: null }));
    const emailCheck = validateRegistrationEmailBasic(current.email);
    if (!emailCheck.ok) {
      return reply.code(400).send({
        ok: false,
        error: emailCheck.code || "invalid_email",
      });
    }

    const r = await shmRequestUserEmailVerify(s.shmSessionId, {
      email: current.email,
      ...(payload?.code ? { code: String(payload.code).trim() } : {}),
    });
    if (!r.ok) {
      return reply.code(r.status || 502).send({
        ok: false, error: "shm_email_verify_failed", shm: { status: r.status }, text: r.text,
      });
    }

    return reply.send({ ok: true, result: r.json ?? null });
  });

  // POST /user/email/send-code — отправить письмо с кодом верификации
  // SHM 3.x sends the code via POST /shm/v1/user/email.
  app.post("/user/email/send-code", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const requestedEmail = normalizeEmail((req.body as any)?.email);
    const emails = await readUserEmails(s.shmSessionId).catch(() => null);
    if (!emails) return reply.code(502).send({ ok: false, error: "shm_email_get_failed" });
    const current = requestedEmail
      ? emails.find((entry) => entry.email === requestedEmail)
      : emails[0];

    if (!current?.email) {
      return reply.code(400).send({ ok: false, error: "no_email_set" });
    }
    const emailCheck = validateRegistrationEmailBasic(current.email);
    if (!emailCheck.ok) {
      return reply.code(400).send({
        ok: false,
        error: emailCheck.code || "invalid_email",
      });
    }
    if (current.emailVerified === true) {
      return reply.code(400).send({ ok: false, error: "email_already_verified" });
    }

    const r = await shmRequestUserEmailVerify(s.shmSessionId, { email: current.email });

    if (!r.ok) {
      return reply.code(r.status || 502).send({
        ok: false, error: "shm_send_code_failed", shm: { status: r.status },
      });
    }

    return reply.send({ ok: true });
  });

  // POST /user/email/confirm — подтвердить email кодом из письма
  // Принимает { code, email? }. Вызывает POST /shm/v1/user/email.
  app.post("/user/email/confirm", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const code = String((req.body as any)?.code ?? "").trim();
    if (!code) {
      return reply.code(400).send({ ok: false, error: "code_required" });
    }

    const requestedEmail = normalizeEmail((req.body as any)?.email);
    const emails = await readUserEmails(s.shmSessionId).catch(() => null);
    if (!emails) return reply.code(502).send({ ok: false, error: "shm_email_get_failed" });
    const storedEmail = requestedEmail
      ? emails.find((entry) => entry.email === requestedEmail)
      : emails[0];
    const emailCheck = validateRegistrationEmailBasic(storedEmail?.email);
    if (!emailCheck.ok) {
      return reply.code(400).send({
        ok: false,
        error: emailCheck.code || "invalid_email",
      });
    }

    const r = await shmRequestUserEmailVerify(s.shmSessionId, { email: storedEmail?.email, code });

    if (!r.ok) {
      return reply.code(r.status === 400 ? 400 : 502).send({
        ok: false,
        error: r.status === 400 ? "invalid_code" : "shm_confirm_failed",
        shm: { status: r.status },
      });
    }

    const upstreamMessage = extractShmMessage(r.json).toLowerCase();
    if (upstreamMessage.includes("invalid") || upstreamMessage.includes("expired") || upstreamMessage.includes("required")) {
      return reply.code(400).send({ ok: false, error: "invalid_code" });
    }

    // SHM may answer HTTP 200 even when the operation did not change the
    // account. Never report success until the persisted billing state says so.
    let current: Awaited<ReturnType<typeof readCurrentEmail>> | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      current = (await readUserEmails(s.shmSessionId).catch(() => []))
        .find((entry) => entry.email === storedEmail?.email) ?? null;
      if (current?.emailVerified === true) break;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 120));
    }

    if (current?.emailVerified !== true) {
      return reply.code(409).send({ ok: false, error: "email_not_verified" });
    }

    return reply.send({ ok: true, email: current.email, emailVerified: true });
  });

  // POST /user/prefs
  app.post("/user/prefs", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const body = (req.body as any) ?? {};
    const allowed = ["locale", "tz", "dark_mode", "push_enabled"];
    const params: Record<string, any> = {};
    for (const k of allowed) {
      if (body[k] !== undefined) params[k] = body[k];
    }

    if (Object.keys(params).length === 0) {
      return reply.code(400).send({ ok: false, error: "empty_prefs" });
    }

    try {
      await shmFetch<any>(null, "v1/template/shpun_app", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: toFormUrlEncoded({ session_id: s.shmSessionId, action: "prefs.set", ...params }),
      });
      return reply.send({ ok: true });
    } catch (e: any) {
      return reply.code(502).send({
        ok: false, error: "shm_prefs_set_failed", detail: String(e?.message ?? e),
      });
    }
  });

  // POST /user/telegram
  app.post("/user/telegram", async (req, reply) => {
    const s = getSessionFromRequest(req);
    if (!s?.shmSessionId) {
      return reply.code(401).send({ ok: false, error: "not_authenticated" });
    }

    const login = String((req.body as any)?.login ?? "").trim().replace(/^@/, "");
    if (!login) return reply.code(400).send({ ok: false, error: "empty_login" });

    const r = await shmFetch<any>(s.shmSessionId, "v1/telegram/user", {
      method: "POST", body: { login },
    });

    if (!r.ok) {
      return reply.code(r.status || 502).send({
        ok: false, error: "shm_telegram_failed", shm: { status: r.status }, text: r.text,
      });
    }

    return reply.send({ ok: true, telegram: r.json ?? null });
  });

  // POST /user/telegram/bind-widget
  // Реальная привязка Telegram Login Widget к текущему пользователю SHM.
  // После неё SHM сможет находить пользователя в /telegram/webapp/auth.
  app.post("/user/telegram/bind-widget", (req, reply) => bindTelegramWidgetRequest(req, reply, req.body));
}
