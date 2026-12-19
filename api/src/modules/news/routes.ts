// api/src/modules/news/routes.ts
//
// Admin editorial API for news: drafts, scheduled publication, publish now,
// return to draft, hide/show, delete. User-facing reads stay on the existing
// /notifications/feed endpoints (they only ever see hidden = 0 rows).
// Errors are 4xx on purpose: the app.shpun.net mirror rewrites 5xx bodies.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { ensureAdmin } from "../admin/routes.js";
import { normalizeNewsButtons, validateNewsText } from "./content.js";
import {
  createNews, deleteNews, getNews, listNews, NEWS_STATUSES, publishNews, scheduleNews,
  setNewsHidden, unpublishToDraft, updateNews, type NewsStatus, type PublishedNews,
} from "./repo.js";
import type { NewsNotifier } from "./scheduler.js";

const SCHEDULE_MIN_LEAD_SEC = 30;
const SCHEDULE_MAX_AHEAD_SEC = 366 * 24 * 60 * 60;

export function parseTimestamp(v: unknown): number | null {
  if (v == null || String(v).trim() === "") return null;
  let raw = Number(v);
  if (!Number.isFinite(raw) && typeof v === "string") raw = Date.parse(v) / 1000;
  if (!Number.isFinite(raw)) return null;
  if (raw > 10_000_000_000) raw = raw / 1000;
  const ts = Math.floor(raw);
  return ts > 0 ? ts : null;
}

type Body = Record<string, unknown>;

function validatePublishedTs(v: unknown, now: number): { ok: true; ts: number | null } | { ok: false; error: string } {
  if (v == null || String(v).trim() === "") return { ok: true, ts: null };
  const ts = parseTimestamp(v);
  if (!ts) return { ok: false, error: "invalid_published_at" };
  if (ts > now + 60) return { ok: false, error: "published_at_in_future" };
  return { ok: true, ts };
}

function validateScheduledAt(v: unknown, now: number): { ok: true; ts: number } | { ok: false; error: string } {
  const ts = parseTimestamp(v);
  if (!ts) return { ok: false, error: "invalid_scheduled_at" };
  if (ts < now + SCHEDULE_MIN_LEAD_SEC) return { ok: false, error: "scheduled_at_in_past" };
  if (ts > now + SCHEDULE_MAX_AHEAD_SEC) return { ok: false, error: "scheduled_at_too_far" };
  return { ok: true, ts };
}

function parseContent(body: Body) {
  const text = validateNewsText(body.title, body.message);
  if (!text.ok) return text;
  const buttons = normalizeNewsButtons(body.buttons);
  if (!buttons.ok) return buttons;
  return { ok: true as const, title: text.title, message: text.message, buttons: buttons.buttons };
}

export async function newsRoutes(
  app: FastifyInstance,
  opts: { authorize?: (shmSessionId: string) => Promise<boolean>; notify?: NewsNotifier } = {},
) {
  const authorize = opts.authorize ?? ensureAdmin;
  const notify = opts.notify ?? (async (item: PublishedNews) => {
    const { notifyNewsByPush } = await import("./notify.js");
    await notifyNewsByPush(item);
  });

  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "no-store");
    const session = getSessionFromRequest(req);
    if (!session?.shmSessionId) { reply.code(401).send({ ok: false, error: "unauthorized" }); return false; }
    if (!(await authorize(session.shmSessionId))) { reply.code(403).send({ ok: false, error: "forbidden" }); return false; }
    return true;
  };

  // Push delivery can take a while for many subscribers; the editor gets its
  // answer immediately and delivery is logged in push_delivery_log.
  const dispatch = (item: PublishedNews | undefined) => {
    if (!item?.pushClaimed) return false;
    void notify(item).catch((error: any) => {
      console.warn("ADMIN_NEWS_PUSH_FAIL", { origin_id: item.origin_id, msg: String(error?.message ?? error ?? "") });
    });
    return true;
  };

  const originOf = (req: FastifyRequest) => String((req.params as any)?.originId ?? "").trim();

  const sendTransition = (reply: FastifyReply, result: ReturnType<typeof publishNews>) => {
    if (!result.ok) {
      return reply.code(result.error === "missing" ? 404 : 409).send({ ok: false, error: result.error === "missing" ? "news_not_found" : "invalid_transition" });
    }
    const pushQueued = dispatch(result.published);
    return reply.send({ ok: true, item: result.item, pushQueued });
  };

  app.get("/admin/news", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const q = (req.query ?? {}) as Record<string, unknown>;
    const status = String(q.status ?? "all");
    if (status !== "all" && !(NEWS_STATUSES as readonly string[]).includes(status)) {
      return reply.code(400).send({ ok: false, error: "invalid_status" });
    }
    const { items, counts } = listNews({ status: status as NewsStatus | "all", limit: Number(q.limit ?? 300) });
    return reply.send({ ok: true, items, counts });
  });

  app.get("/admin/news/:originId", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const item = getNews(originOf(req));
    if (!item) return reply.code(404).send({ ok: false, error: "news_not_found" });
    return reply.send({ ok: true, item });
  });

  app.post("/admin/news", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const body = (req.body ?? {}) as Body;
    const content = parseContent(body);
    if (!content.ok) return reply.code(400).send({ ok: false, error: content.error });

    const now = Math.floor(Date.now() / 1000);
    const action = String(body.action ?? "draft");
    const push = body.push === true || body.push === 1 || body.push === "1" || body.push === "true";

    if (action === "draft") {
      const created = createNews({ ...content, status: "draft", push, now });
      return reply.code(201).send({ ok: true, item: getNews(created.origin_id), pushQueued: false });
    }
    if (action === "schedule") {
      const at = validateScheduledAt(body.scheduledAt, now);
      if (!at.ok) return reply.code(400).send({ ok: false, error: at.error });
      const created = createNews({ ...content, status: "scheduled", scheduledAt: at.ts, push, now });
      return reply.code(201).send({ ok: true, item: getNews(created.origin_id), pushQueued: false });
    }
    if (action === "publish") {
      const published = validatePublishedTs(body.publishedTs, now);
      if (!published.ok) return reply.code(400).send({ ok: false, error: published.error });
      const created = createNews({ ...content, status: "published", publishedTs: published.ts, push, now });
      const pushQueued = dispatch(created);
      return reply.code(201).send({ ok: true, item: getNews(created.origin_id), pushQueued });
    }
    return reply.code(400).send({ ok: false, error: "invalid_action" });
  });

  app.put("/admin/news/:originId", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const body = (req.body ?? {}) as Body;
    const content = parseContent(body);
    if (!content.ok) return reply.code(400).send({ ok: false, error: content.error });
    const now = Math.floor(Date.now() / 1000);
    const published = validatePublishedTs(body.publishedTs, now);
    if (!published.ok) return reply.code(400).send({ ok: false, error: published.error });
    const push = body.push == null ? undefined : body.push === true || body.push === 1 || body.push === "1" || body.push === "true";
    const result = updateNews(originOf(req), { ...content, push, publishedTs: published.ts, now });
    if (result === "missing") return reply.code(404).send({ ok: false, error: "news_not_found" });
    return reply.send({ ok: true, item: result });
  });

  app.post("/admin/news/:originId/publish", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const now = Math.floor(Date.now() / 1000);
    const published = validatePublishedTs(((req.body ?? {}) as Body).publishedTs, now);
    if (!published.ok) return reply.code(400).send({ ok: false, error: published.error });
    return sendTransition(reply, publishNews(originOf(req), { now, ts: published.ts }));
  });

  app.post("/admin/news/:originId/schedule", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const now = Math.floor(Date.now() / 1000);
    const at = validateScheduledAt(((req.body ?? {}) as Body).scheduledAt, now);
    if (!at.ok) return reply.code(400).send({ ok: false, error: at.error });
    return sendTransition(reply, scheduleNews(originOf(req), at.ts, { now }));
  });

  app.post("/admin/news/:originId/unpublish", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    return sendTransition(reply, unpublishToDraft(originOf(req)));
  });

  app.post("/admin/news/:originId/hide", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const hidden = ((req.body ?? {}) as Body).hidden !== false;
    return sendTransition(reply, setNewsHidden(originOf(req), hidden));
  });

  app.delete("/admin/news/:originId", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const deleted = deleteNews(originOf(req));
    if (!deleted) return reply.code(404).send({ ok: false, error: "news_not_found" });
    return reply.send({ ok: true, deleted });
  });
}
