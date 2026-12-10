// api/src/modules/auth/password.ts

import type { FastifyRequest } from "fastify";
import { getSession } from "../../shared/session/sessionStore.js";
import { shmFetch } from "../../shared/shm/shmClient.js";
import { readUserEmails } from "../../shared/shm/userEmail.js";

type SetPasswordResult =
  | { ok: true; passwordLogin?: string }
  | { ok: false; status: number; error: string; detail?: unknown; email?: string };

export async function setPassword(
  req: FastifyRequest,
  password: string,
  oldPassword?: string
): Promise<SetPasswordResult> {
  const pwd = String(password || "").trim();

  if (!pwd || pwd.length < 6) {
    return { ok: false, status: 400, error: "password_too_short" };
  }

  const s = getSession(req);
  if (!s?.shmSessionId) {
    return { ok: false, status: 401, error: "not_authenticated" };
  }

  const telegramSession = !!(s.telegramInitData || s.telegramWidgetPayload);
  let passwordLogin = String(s.login || "").trim();
  if (telegramSession && !passwordLogin.includes("@")) {
    const emails = await readUserEmails(s.shmSessionId).catch(() => null);
    if (!emails) return { ok: false, status: 502, error: "shm_email_get_failed" };
    passwordLogin = emails.find(email => email.emailVerified)?.email || emails[0]?.email || "";
    if (!passwordLogin) return { ok: false, status: 400, error: "email_required_before_password" };
  }

  // SHM 3.10 scopes a password to a login/email identity, not a Telegram row.
  // Используем shmFetch — единственный транспорт к SHM (таймаут, логирование, нормализация).
  const r = await shmFetch<any>(s.shmSessionId, "v1/user/passwd", {
    method: "POST",
    body: { password: pwd, ...(oldPassword ? { old_password: oldPassword } : {}),
      ...(passwordLogin ? { login: passwordLogin } : {}) },
  });

  if (!r.ok) {
    if (telegramSession && !oldPassword && passwordLogin.includes("@")
        && JSON.stringify(r.json ?? {}).includes("OLD_PASSWORD_REQUIRED")) {
      return { ok: false, status: 409, error: "password_recovery_required", email: passwordLogin };
    }
    return {
      ok: false,
      status: r.status || 502,
      error: "shm_passwd_failed",
      detail: r.json ?? r.text,
    };
  }

  // Фиксацию onboarding.mark step=password делаем в auth/routes.ts ПОСЛЕ re-auth,
  // т.к. после смены пароля SHM может ротировать session_id.
  return { ok: true, ...(passwordLogin ? { passwordLogin } : {}) };
}
