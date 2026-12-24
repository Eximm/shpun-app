// api/src/modules/news/repo.ts
//
// News are stored in notif_events (type "broadcast.news", event_id
// "sys:broadcast:<originId>") — the same rows the user feed already reads.
// This module adds an editorial lifecycle on top of them with additive
// columns only:
//
//   news_status      'draft' | 'scheduled' | 'published' | 'hidden' (NULL = legacy row)
//   scheduled_at     unix seconds, for 'scheduled'
//   push_on_publish  1 when a Web Push must go out on the first publication
//   pushed_at        unix seconds when that push was claimed (sent at most once)
//   updated_at       unix seconds of the last editorial change
//
// Invariant: hidden = 1 for every status except 'published'. User-facing
// queries already filter on hidden = 0, so drafts and scheduled items can
// never leak into the feed even through older code paths.
//
// Legacy rows (news_status IS NULL) keep working: their status is derived
// from the hidden flag. Legacy per-user copies ("u:<uid>:b:<originId>") are
// updated together with the system row, as the older admin endpoints do.

import { randomUUID } from "node:crypto";
import { linkDb } from "../../shared/linkdb/db.js";
// Importing the notifications repo guarantees notif_events (and its hidden
// column) exist before the additive migration below runs.
import "../../shared/linkdb/notificationsRepo.js";
import { NEWS_FORMAT, pushBodyFromMarkup, type NewsButton } from "./content.js";

export const NEWS_STATUSES = ["draft", "scheduled", "published", "hidden"] as const;
export type NewsStatus = typeof NEWS_STATUSES[number];

export type NewsItem = {
  origin_id: string;
  ts: number;
  type?: string;
  level?: string;
  title?: string;
  message?: string;
  status: NewsStatus;
  scheduled_at: number | null;
  push_on_publish: boolean;
  pushed_at: number | null;
  updated_at: number | null;
  format: "md" | "plain";
  buttons: NewsButton[];
  copies: number;
};

export type PublishedNews = {
  origin_id: string;
  event_id: string;
  ts: number;
  title?: string;
  message?: string;
  meta: Record<string, unknown>;
  /** true when this publication claimed the one-time push */
  pushClaimed: boolean;
};

for (const ddl of [
  "ALTER TABLE notif_events ADD COLUMN news_status TEXT",
  "ALTER TABLE notif_events ADD COLUMN scheduled_at INTEGER",
  "ALTER TABLE notif_events ADD COLUMN push_on_publish INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE notif_events ADD COLUMN pushed_at INTEGER",
  "ALTER TABLE notif_events ADD COLUMN updated_at INTEGER",
]) {
  try { linkDb.exec(ddl); } catch { /* column already exists */ }
}
linkDb.exec(`CREATE INDEX IF NOT EXISTS idx_notif_events_news_due
  ON notif_events(news_status, scheduled_at)`);

// Queue only the initial push claim, including scheduled publications.
linkDb.exec(`
  CREATE TRIGGER IF NOT EXISTS news_push_created AFTER INSERT ON notif_events
    WHEN NEW.type='broadcast.news' AND NEW.pushed_at IS NOT NULL
    BEGIN INSERT OR IGNORE INTO notif_push_intent(event_id) VALUES(NEW.event_id); END;
  CREATE TRIGGER IF NOT EXISTS news_push_claimed AFTER UPDATE OF pushed_at ON notif_events
    WHEN NEW.type='broadcast.news' AND OLD.pushed_at IS NULL AND NEW.pushed_at IS NOT NULL
    BEGIN INSERT OR IGNORE INTO notif_push_intent(event_id) VALUES(NEW.event_id); END;
`);

const STATUS_SQL = `CASE
  WHEN news_status IN ('draft', 'scheduled') THEN news_status
  WHEN hidden = 1 THEN 'hidden'
  ELSE 'published' END`;

const ORIGIN_WHERE = `type LIKE 'broadcast.%' AND (event_id = @sysEventId OR event_id LIKE @userPattern)`;

function nowSec() { return Math.floor(Date.now() / 1000); }

function keys(originId: string) {
  const clean = String(originId ?? "").trim();
  return { clean, sysEventId: `sys:broadcast:${clean}`, userPattern: `%:b:${clean}` };
}

function parseMeta(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(String(raw));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function extractOriginId(eventId: string): string {
  const s = String(eventId ?? "").trim();
  return s.match(/^sys:broadcast:(.+)$/)?.[1]?.trim() || s.match(/^u:\d+:b:(.+)$/)?.[1]?.trim() || "";
}

function buttonsFromMeta(meta: Record<string, unknown>): NewsButton[] {
  const raw = (meta as any).buttons;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((b: any) => ({ label: String(b?.label ?? ""), url: String(b?.url ?? "") }))
    .filter((b) => b.label && b.url);
}

export function buildNewsMeta(base: Record<string, unknown>, title: string, message: string, buttons: NewsButton[]) {
  const short = { ...(base.short && typeof base.short === "object" ? base.short as object : {}) } as Record<string, unknown>;
  if (title) short.title = title.slice(0, 80); else delete short.title;
  const body = pushBodyFromMarkup(message);
  if (body) short.message = body; else delete short.message;
  return { ...base, format: NEWS_FORMAT, buttons, short, source: base.source ?? "admin" };
}

type Row = {
  event_id: string; ts: number; type?: string; level?: string; title?: string; message?: string;
  meta_json?: string; status: NewsStatus; scheduled_at?: number | null; push_on_publish?: number;
  pushed_at?: number | null; updated_at?: number | null;
};

const stmtListRows = linkDb.prepare(`
  SELECT event_id, ts, type, level, title, message, meta_json, ${STATUS_SQL} AS status,
         scheduled_at, push_on_publish, pushed_at, updated_at
  FROM notif_events
  WHERE type LIKE 'broadcast.%'
  ORDER BY ts DESC, event_id DESC
  LIMIT @limit
`);

function rowToItem(row: Row): NewsItem {
  const meta = parseMeta(row.meta_json);
  return {
    origin_id: extractOriginId(row.event_id),
    ts: Number(row.ts) || 0,
    type: row.type ?? undefined,
    level: row.level ?? undefined,
    title: row.title ?? undefined,
    message: row.message ?? undefined,
    status: row.status,
    scheduled_at: row.scheduled_at == null ? null : Number(row.scheduled_at),
    push_on_publish: Number(row.push_on_publish ?? 0) === 1,
    pushed_at: row.pushed_at == null ? null : Number(row.pushed_at),
    updated_at: row.updated_at == null ? null : Number(row.updated_at),
    format: meta.format === NEWS_FORMAT ? "md" : "plain",
    buttons: buttonsFromMeta(meta),
    copies: 1,
  };
}

function sortKey(item: NewsItem) {
  // Upcoming items are ordered by their planned time, the rest by feed time.
  return item.status === "scheduled" && item.scheduled_at ? item.scheduled_at : item.ts;
}

export function listNews(params: { status?: NewsStatus | "all"; limit?: number } = {}) {
  const limit = Math.min(Math.max(Number(params.limit ?? 500) || 500, 1), 2000);
  const rows = stmtListRows.all({ limit: limit * 4 }) as Row[];
  const map = new Map<string, NewsItem>();
  for (const row of rows) {
    const item = rowToItem(row);
    if (!item.origin_id) continue;
    const existing = map.get(item.origin_id);
    if (!existing) { map.set(item.origin_id, item); continue; }
    // Prefer the system row; otherwise keep the newest copy.
    const isSys = row.event_id.startsWith("sys:");
    if (isSys || item.ts > existing.ts) map.set(item.origin_id, { ...item, copies: existing.copies + 1 });
    else existing.copies += 1;
  }
  const status = params.status && params.status !== "all" ? params.status : null;
  const items = Array.from(map.values())
    .filter((item) => !status || item.status === status)
    .sort((a, b) => sortKey(b) - sortKey(a) || (a.origin_id < b.origin_id ? 1 : -1))
    .slice(0, limit);
  const counts = Object.fromEntries(NEWS_STATUSES.map((s) => [s, 0])) as Record<NewsStatus, number>;
  for (const item of map.values()) counts[item.status] += 1;
  return { items, counts };
}

const stmtOriginRows = linkDb.prepare(`
  SELECT event_id, ts, type, level, title, message, meta_json, ${STATUS_SQL} AS status,
         scheduled_at, push_on_publish, pushed_at, updated_at
  FROM notif_events
  WHERE type LIKE 'broadcast.%' AND (event_id = @sysEventId OR event_id LIKE @userPattern)
  ORDER BY (event_id = @sysEventId) DESC, ts DESC
`);

export function getNews(originId: string): NewsItem | null {
  const { clean, sysEventId, userPattern } = keys(originId);
  if (!clean) return null;
  const rows = stmtOriginRows.all({ sysEventId, userPattern }) as Row[];
  if (!rows.length) return null;
  return { ...rowToItem(rows[0]), origin_id: clean, copies: rows.length };
}

export type CreateNewsInput = {
  title: string;
  message: string;
  buttons: NewsButton[];
  status: "draft" | "scheduled" | "published";
  scheduledAt?: number | null;
  publishedTs?: number | null;
  push: boolean;
  now?: number;
};

const stmtInsert = linkDb.prepare(`
  INSERT INTO notif_events
    (event_id, ts, target, user_id, type, level, title, message, toast, meta_json,
     hidden, news_status, scheduled_at, push_on_publish, pushed_at, updated_at)
  VALUES
    (@event_id, @ts, 'all', NULL, 'broadcast.news', 'info', @title, @message, 0, @meta_json,
     @hidden, @news_status, @scheduled_at, @push_on_publish, @pushed_at, @now)
`);

export function createNews(input: CreateNewsInput): PublishedNews & { status: NewsStatus } {
  const now = input.now ?? nowSec();
  const originId = randomUUID();
  const event_id = `sys:broadcast:${originId}`;
  const published = input.status === "published";
  const ts = published ? (input.publishedTs ?? now) : (input.status === "scheduled" ? input.scheduledAt ?? now : now);
  const meta = buildNewsMeta({}, input.title, input.message, input.buttons);
  const pushClaimed = published && input.push;
  stmtInsert.run({
    event_id, ts,
    title: input.title || null,
    message: input.message || null,
    meta_json: JSON.stringify(meta),
    hidden: published ? 0 : 1,
    news_status: input.status,
    scheduled_at: input.status === "scheduled" ? input.scheduledAt ?? null : null,
    push_on_publish: input.push ? 1 : 0,
    pushed_at: pushClaimed ? now : null,
    now,
  });
  return {
    origin_id: originId, event_id, ts, title: input.title || undefined, message: input.message || undefined,
    meta, pushClaimed, status: input.status,
  };
}

export type UpdateNewsInput = {
  title: string;
  message: string;
  buttons: NewsButton[];
  push?: boolean;
  publishedTs?: number | null;
  now?: number;
};

const stmtMetaForOrigin = linkDb.prepare(`
  SELECT event_id, meta_json FROM notif_events WHERE ${ORIGIN_WHERE}
`);

const stmtUpdateContent = linkDb.prepare(`
  UPDATE notif_events SET title = @title, message = @message, meta_json = @meta_json,
    ts = CASE WHEN @ts IS NULL THEN ts ELSE @ts END,
    push_on_publish = CASE WHEN @push IS NULL THEN push_on_publish ELSE @push END,
    updated_at = @now
  WHERE event_id = @event_id
`);

export function updateNews(originId: string, input: UpdateNewsInput): "missing" | NewsItem {
  const { clean, sysEventId, userPattern } = keys(originId);
  const current = clean ? getNews(clean) : null;
  if (!current) return "missing";
  const now = input.now ?? nowSec();
  const rows = stmtMetaForOrigin.all({ sysEventId, userPattern }) as Array<{ event_id: string; meta_json?: string }>;
  const tsChange = input.publishedTs != null && (current.status === "published" || current.status === "hidden");
  linkDb.transaction(() => {
    for (const row of rows) {
      const meta = buildNewsMeta(parseMeta(row.meta_json), input.title, input.message, input.buttons);
      stmtUpdateContent.run({
        title: input.title || null,
        message: input.message || null,
        meta_json: JSON.stringify(meta),
        ts: tsChange ? input.publishedTs : null,
        push: input.push == null ? null : input.push ? 1 : 0,
        now,
        event_id: row.event_id,
      });
    }
  })();
  return getNews(clean) ?? "missing";
}

export type TransitionResult =
  | { ok: true; item: NewsItem; published?: PublishedNews }
  | { ok: false; error: "missing" | "invalid_transition" };

const stmtClaimPush = linkDb.prepare(`
  UPDATE notif_events SET pushed_at = @now
  WHERE event_id = @sysEventId AND push_on_publish = 1 AND pushed_at IS NULL
`);

const stmtSysRow = linkDb.prepare(`
  SELECT event_id, ts, title, message, meta_json FROM notif_events WHERE event_id = @sysEventId
`);

function publishedSnapshot(originId: string, pushClaimed: boolean): PublishedNews | undefined {
  const { sysEventId } = keys(originId);
  const row = stmtSysRow.get({ sysEventId }) as { event_id: string; ts: number; title?: string; message?: string; meta_json?: string } | undefined;
  if (!row) return undefined;
  return {
    origin_id: originId, event_id: row.event_id, ts: Number(row.ts),
    title: row.title ?? undefined, message: row.message ?? undefined,
    meta: parseMeta(row.meta_json), pushClaimed,
  };
}

/**
 * Publishes a draft/scheduled/hidden item. Draft and scheduled items take the
 * publication moment as their feed time (or an explicit backdate); hidden
 * items keep their original time. The one-time push is claimed atomically.
 */
export function publishNews(originId: string, opts: { now?: number; ts?: number | null; expectStatus?: NewsStatus } = {}): TransitionResult {
  const { clean, sysEventId, userPattern } = keys(originId);
  const current = clean ? getNews(clean) : null;
  if (!current) return { ok: false, error: "missing" };
  if (current.status === "published") return { ok: false, error: "invalid_transition" };
  if (opts.expectStatus && current.status !== opts.expectStatus) return { ok: false, error: "invalid_transition" };
  const now = opts.now ?? nowSec();
  // Scheduled items keep their planned time when the scheduler publishes them
  // (scheduled_at <= now), but an early manual publish must never put the item
  // in the future.
  const ts = opts.ts ?? (current.status === "hidden" ? null
    : current.status === "scheduled" && current.scheduled_at ? Math.min(current.scheduled_at, now) : now);
  let pushClaimed = false;
  linkDb.transaction(() => {
    linkDb.prepare(`
      UPDATE notif_events SET news_status = 'published', hidden = 0, scheduled_at = NULL,
        ts = CASE WHEN @ts IS NULL THEN ts ELSE @ts END, updated_at = @now
      WHERE ${ORIGIN_WHERE}
    `).run({ ts, now, sysEventId, userPattern });
    pushClaimed = Number(stmtClaimPush.run({ now, sysEventId }).changes) === 1;
  })();
  return { ok: true, item: getNews(clean)!, published: publishedSnapshot(clean, pushClaimed) };
}

export function scheduleNews(originId: string, scheduledAt: number, opts: { now?: number } = {}): TransitionResult {
  const { clean, sysEventId, userPattern } = keys(originId);
  const current = clean ? getNews(clean) : null;
  if (!current) return { ok: false, error: "missing" };
  // Already published items must be returned to draft first: scheduling must
  // never silently pull a live item out of the feed.
  if (current.status === "published") return { ok: false, error: "invalid_transition" };
  const now = opts.now ?? nowSec();
  linkDb.prepare(`
    UPDATE notif_events SET news_status = 'scheduled', hidden = 1, scheduled_at = @scheduledAt, updated_at = @now
    WHERE ${ORIGIN_WHERE}
  `).run({ scheduledAt, now, sysEventId, userPattern });
  return { ok: true, item: getNews(clean)! };
}

export function unpublishToDraft(originId: string, opts: { now?: number } = {}): TransitionResult {
  const { clean, sysEventId, userPattern } = keys(originId);
  const current = clean ? getNews(clean) : null;
  if (!current) return { ok: false, error: "missing" };
  if (current.status === "draft") return { ok: false, error: "invalid_transition" };
  const now = opts.now ?? nowSec();
  linkDb.prepare(`
    UPDATE notif_events SET news_status = 'draft', hidden = 1, scheduled_at = NULL, updated_at = @now
    WHERE ${ORIGIN_WHERE}
  `).run({ now, sysEventId, userPattern });
  return { ok: true, item: getNews(clean)! };
}

export function setNewsHidden(originId: string, hidden: boolean, opts: { now?: number } = {}): TransitionResult {
  const { clean, sysEventId, userPattern } = keys(originId);
  const current = clean ? getNews(clean) : null;
  if (!current) return { ok: false, error: "missing" };
  const expected: NewsStatus = hidden ? "published" : "hidden";
  if (current.status !== expected) return { ok: false, error: "invalid_transition" };
  const now = opts.now ?? nowSec();
  linkDb.prepare(`
    UPDATE notif_events SET news_status = @status, hidden = @hidden, updated_at = @now
    WHERE ${ORIGIN_WHERE}
  `).run({ status: hidden ? "hidden" : "published", hidden: hidden ? 1 : 0, now, sysEventId, userPattern });
  return { ok: true, item: getNews(clean)! };
}

export function deleteNews(originId: string): number {
  const { clean, sysEventId, userPattern } = keys(originId);
  if (!clean) return 0;
  return Number(linkDb.prepare(`DELETE FROM notif_events WHERE ${ORIGIN_WHERE}`).run({ sysEventId, userPattern }).changes);
}

const stmtDue = linkDb.prepare(`
  SELECT event_id FROM notif_events
  WHERE news_status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= @now
    AND event_id LIKE 'sys:broadcast:%'
  ORDER BY scheduled_at ASC
  LIMIT 50
`);

/** Publishes every scheduled item whose time has come. Idempotent. */
export function publishDueNews(now = nowSec()): PublishedNews[] {
  const due = stmtDue.all({ now }) as Array<{ event_id: string }>;
  const out: PublishedNews[] = [];
  for (const row of due) {
    const originId = extractOriginId(row.event_id);
    const result = publishNews(originId, { now, expectStatus: "scheduled" });
    if (result.ok && result.published) out.push(result.published);
  }
  return out;
}
