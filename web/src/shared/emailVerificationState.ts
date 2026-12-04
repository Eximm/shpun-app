export const EMAIL_CODE_COOLDOWN_MS = 60_000;

const EMAIL_CODE_SENT_KEY = "email_verify:sent_at";

function sentKey(email: string): string {
  return EMAIL_CODE_SENT_KEY + ":" + email.trim().toLowerCase();
}

export function getPendingEmailVerificationAt(email: string): number {
  try {
    const sentAt = Number(localStorage.getItem(sentKey(email)) ?? 0);
    const age = Date.now() - sentAt;
    return sentAt > 0 && age >= 0 && age < 10 * 60_000 ? sentAt : 0;
  }
  catch { return 0; }
}

export function markPendingEmailVerification(email: string) {
  try { localStorage.setItem(sentKey(email), String(Date.now())); }
  catch { /* ignore */ }
}

export function clearPendingEmailVerification(email: string) {
  try { localStorage.removeItem(sentKey(email)); }
  catch { /* ignore */ }
}

export function getPendingEmailCooldown(email: string): number {
  const sentAt = getPendingEmailVerificationAt(email);
  if (!sentAt) return 0;
  const left = Math.ceil((sentAt + EMAIL_CODE_COOLDOWN_MS - Date.now()) / 1000);
  return left > 0 ? left : 0;
}
