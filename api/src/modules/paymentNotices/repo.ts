import { randomUUID } from "node:crypto";
import { linkDb } from "../../shared/linkdb/db.js";

export const NOTICE_PLACEMENTS = ["top", "methods", "requisites"] as const;
export type NoticeDraft = {
  title: string;
  body: string;
  placement: typeof NOTICE_PLACEMENTS[number];
  enabled: boolean;
  sortOrder: number;
  icon: string;
  accent: string;
  tinted: boolean;
  expanded: boolean;
  locale: "all" | "ru" | "en";
  startsAt: string | null;
  endsAt: string | null;
  action: { label: string; url: string } | null;
};
export type PaymentNotice = NoticeDraft & { id: string; version: number; updatedAt: string };

// Content is deliberately empty on installation. Administrators create it as data.
linkDb.exec(`CREATE TABLE IF NOT EXISTS app_payment_notices (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

export function safeNoticeUrl(value: string): boolean {
  if (/[\s\\\u0000-\u001f]/u.test(value)) return false;
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}

export function normalizeDraft(value: NoticeDraft): NoticeDraft | null {
  const title = value.title.trim(), body = value.body.trim();
  if (!title || !body) return null;
  const startsAt = value.startsAt === null ? null : Date.parse(value.startsAt);
  const endsAt = value.endsAt === null ? null : Date.parse(value.endsAt);
  if ((startsAt !== null && !Number.isFinite(startsAt)) || (endsAt !== null && !Number.isFinite(endsAt))
    || (startsAt !== null && endsAt !== null && startsAt >= endsAt)) return null;
  const action = value.action ? { label: value.action.label.trim(), url: value.action.url.trim() } : null;
  if (action && (!action.label || !safeNoticeUrl(action.url))) return null;
  return { ...value, title, body, icon: value.icon.trim(), accent: value.accent.toLowerCase(),
    startsAt: startsAt === null ? null : new Date(startsAt).toISOString(),
    endsAt: endsAt === null ? null : new Date(endsAt).toISOString(), action };
}

export function listNotices(): PaymentNotice[] {
  const rows = linkDb.prepare("SELECT id, value, version, updated_at FROM app_payment_notices").all() as {
    id: string; value: string; version: number; updated_at: string;
  }[];
  return rows.flatMap(row => {
    try { return [{ ...JSON.parse(row.value), id: row.id, version: row.version, updatedAt: row.updated_at } as PaymentNotice]; }
    catch { return []; }
  }).sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

export function publishedNotices(locale: "ru" | "en", now = Date.now()): PaymentNotice[] {
  return listNotices().filter(item => item.enabled && (item.locale === "all" || item.locale === locale)
    && (!item.startsAt || Date.parse(item.startsAt) <= now) && (!item.endsAt || now < Date.parse(item.endsAt)));
}

export function createNotice(value: NoticeDraft): PaymentNotice | null {
  return linkDb.transaction(() => {
    const count = linkDb.prepare("SELECT COUNT(*) AS n FROM app_payment_notices").get() as { n: number };
    if (count.n >= 100) return null;
    const id = randomUUID();
    linkDb.prepare("INSERT INTO app_payment_notices (id, value) VALUES (?, ?)").run(id, JSON.stringify(value));
    return listNotices().find(item => item.id === id)!;
  })();
}

export function updateNotice(id: string, version: number, value: NoticeDraft): "missing" | "conflict" | PaymentNotice {
  const result = linkDb.prepare(`UPDATE app_payment_notices SET value = ?, version = version + 1,
    updated_at = datetime('now') WHERE id = ? AND version = ?`).run(JSON.stringify(value), id, version);
  if (!result.changes) return listNotices().some(item => item.id === id) ? "conflict" : "missing";
  return listNotices().find(item => item.id === id)!;
}

export function deleteNotice(id: string, version: number): "missing" | "conflict" | "deleted" {
  const result = linkDb.prepare("DELETE FROM app_payment_notices WHERE id = ? AND version = ?").run(id, version);
  return result.changes ? "deleted" : listNotices().some(item => item.id === id) ? "conflict" : "missing";
}
