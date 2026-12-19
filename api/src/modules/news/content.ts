// api/src/modules/news/content.ts
//
// Pure helpers for admin-authored news content. The body is stored as a
// restricted markdown subset (format "md") and is never rendered as HTML on
// the server or the client: the SPA parses it into a token tree and renders
// a whitelist of elements. This module validates what admins submit and
// derives the plain-text version used for Web Push bodies.

export const NEWS_FORMAT = "md" as const;
export const NEWS_TITLE_MAX = 200;
export const NEWS_MESSAGE_MAX = 8000;
export const NEWS_BUTTONS_MAX = 4;
export const NEWS_BUTTON_LABEL_MAX = 60;
export const NEWS_URL_MAX = 1000;

export type NewsButton = { label: string; url: string };

/**
 * A link target is accepted when it is an in-app path ("/help/a/x") or an
 * absolute http(s) URL without credentials. Everything else (javascript:,
 * data:, protocol-relative "//host", whitespace or control characters) is
 * rejected.
 */
export function isSafeNewsUrl(value: unknown): boolean {
  const url = String(value ?? "");
  if (!url || url.length > NEWS_URL_MAX) return false;
  if (/[\s\\\u0000-\u001f\u007f]/u.test(url)) return false;
  if (url.startsWith("/")) return !url.startsWith("//");
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:")
      && !parsed.username && !parsed.password && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizeNewsButtons(input: unknown):
  | { ok: true; buttons: NewsButton[] }
  | { ok: false; error: string } {
  if (input == null) return { ok: true, buttons: [] };
  if (!Array.isArray(input)) return { ok: false, error: "invalid_buttons" };
  if (input.length > NEWS_BUTTONS_MAX) return { ok: false, error: "too_many_buttons" };

  const buttons: NewsButton[] = [];
  for (const raw of input) {
    const label = String((raw as any)?.label ?? "").replace(/\s+/g, " ").trim();
    const url = String((raw as any)?.url ?? "").trim();
    if (!label && !url) continue; // empty editor rows are ignored
    if (!label || label.length > NEWS_BUTTON_LABEL_MAX) return { ok: false, error: "invalid_button_label" };
    if (!isSafeNewsUrl(url)) return { ok: false, error: "invalid_button_url" };
    buttons.push({ label, url });
  }
  return { ok: true, buttons };
}

/**
 * Converts the markdown subset into readable plain text: "[label](url)"
 * becomes "label", emphasis markers and list bullets are dropped. Used for
 * push notification bodies and short previews.
 */
export function newsMarkupToPlainText(text: unknown): string {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1")
    .replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, "$1")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1$2")
    .replace(/^[ \t]*[-•][ \t]+/gm, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function pushBodyFromMarkup(text: unknown, limit = 160): string {
  const plain = newsMarkupToPlainText(text).replace(/\s+/g, " ").trim();
  if (plain.length <= limit) return plain;
  return plain.slice(0, limit - 1).trimEnd() + "…";
}

export function validateNewsText(title: unknown, message: unknown):
  | { ok: true; title: string; message: string }
  | { ok: false; error: string } {
  const t = String(title ?? "").trim();
  const m = String(message ?? "").replace(/\r\n?/g, "\n").trim();
  if (!t && !m) return { ok: false, error: "title_or_message_required" };
  if (t.length > NEWS_TITLE_MAX) return { ok: false, error: "title_too_long" };
  if (m.length > NEWS_MESSAGE_MAX) return { ok: false, error: "message_too_long" };
  // NUL and other C0 controls (except newline/tab) have no place in news text.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(t + m)) return { ok: false, error: "invalid_characters" };
  return { ok: true, title: t, message: m };
}
