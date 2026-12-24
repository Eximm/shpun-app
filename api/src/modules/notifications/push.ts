// FILE: api/src/modules/notifications/push.ts
import type { FastifyInstance } from "fastify";
import { randomUUID, timingSafeEqual } from "crypto";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import {
  listEvents,
  listFeed,
  listNewsFeed,
  putEvent,
  type BillingPushEvent,
} from "./inbox.js";
import { formatIncoming } from "./format.js";
import { putSubscription, removeSubscription } from "./subscriptions.js";
import { sendWebPushToUser } from "./webpush.js";
import { markUserActive, isUserActive } from "./activity.js";
import { linkDb } from "../../shared/linkdb/db.js";
import {
  deleteBroadcastByOriginId,
  listBroadcasts,
  hideBroadcastByOriginId,
  updateBroadcastByOriginId,
  putNotifEvent,
  recordPushDelivery,
} from "../../shared/linkdb/notificationsRepo.js";
import { shmShpunAppAdminStatus } from "../../shared/shm/shmClient.js";
import { getNews } from "../news/repo.js";

function signaturesMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function envStr(name: string, def = "") {
  const v = String(process.env[name] ?? "").trim();
  return v || def;
}

function parseBool(v: any): boolean {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return false;
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

function parsePublishedTs(v: any): { ok: true; ts: number } | { ok: false; error: string } {
  const now = Math.floor(Date.now() / 1000);
  if (v == null || String(v).trim() === "") return { ok: true, ts: now };

  let raw = Number(v);
  if (!Number.isFinite(raw) && typeof v === "string") {
    raw = Date.parse(v) / 1000;
  }
  if (raw > 10_000_000_000) raw = Math.floor(raw / 1000);
  const ts = Math.floor(raw);

  if (!Number.isFinite(ts) || ts <= 0) return { ok: false, error: "invalid_published_at" };
  if (ts > now + 60) return { ok: false, error: "published_at_in_future" };

  return { ok: true, ts };
}

function pickKeys(body: any): { endpoint: string; p256dh: string; auth: string } {
  const root = body ?? {};
  const sub = root?.subscription ?? root;

  const endpoint = String(sub?.endpoint ?? "").trim();

  const keysObj = sub?.keys ?? {};
  const p256dh = String(keysObj?.p256dh ?? sub?.p256dh ?? "").trim();
  const auth = String(keysObj?.auth ?? sub?.auth ?? "").trim();

  return { endpoint, p256dh, auth };
}

function isBroadcastEvent(e: BillingPushEvent): boolean {
  const type = String(e?.type ?? "").trim();
  if (e?.target === "all") return true;
  if (type === "broadcast.news") return true;
  if (type.startsWith("broadcast.")) return true;
  return false;
}

function isAdminStatusOk(v: any): boolean {
  const json = v?.json ?? {};
  const isAdmin = json?.is_admin;
  if (isAdmin === 1 || isAdmin === "1" || isAdmin === true) return true;

  const role = String(json?.role ?? "").trim().toLowerCase();
  return role === "admin";
}

async function ensureAdmin(req: any, reply: any) {
  const s = getSessionFromRequest(req);
  if (!s?.shmSessionId) {
    reply.code(401).send({ ok: false, error: "unauthorized" });
    return null;
  }

  const adminRes = await shmShpunAppAdminStatus(s.shmSessionId);
  if (!adminRes.ok || !isAdminStatusOk(adminRes)) {
    reply.code(403).send({ ok: false, error: "forbidden" });
    return null;
  }

  return s;
}

const stmtListUsersWithPushSubs = linkDb.prepare(`
  SELECT DISTINCT user_id
  FROM push_subscriptions
  WHERE user_id IS NOT NULL AND user_id > 0
`);

function endpointTail(endpoint: string, n = 28) {
  const s = String(endpoint || "");
  return s.length > n ? "…" + s.slice(-n) : s;
}

export async function sendBroadcastPush(event: BillingPushEvent) {
  const rows = stmtListUsersWithPushSubs.all() as Array<{ user_id: number }>;

  let totalCandidates = 0;
  let skippedInvalid = 0;
  let activeCandidates = 0;
  let attempted = 0;
  let sentUsers = 0;
  let failedUsers = 0;
  let removedSubs = 0;

  for (const row of rows) {
    const targetUid = Number(row.user_id);
    totalCandidates += 1;

    if (!Number.isFinite(targetUid) || targetUid <= 0) {
      skippedInvalid += 1;
      continue;
    }

    if (isUserActive(targetUid)) activeCandidates += 1;

    attempted += 1;

    try {
      const wp = await sendWebPushToUser(targetUid, event);

      if (wp?.ok) {
        if (Number(wp?.sent ?? 0) > 0) sentUsers += 1;
        if (Number(wp?.failed ?? 0) > 0 && Number(wp?.sent ?? 0) <= 0) failedUsers += 1;
        removedSubs += Number(wp?.removed ?? 0) || 0;
      } else {
        failedUsers += 1;
      }
    } catch (e: any) {
      failedUsers += 1;
      console.warn("WEBPUSH_BROADCAST_USER_FAIL", {
        event_id: event.event_id ?? null,
        targetUid,
        msg: String(e?.message || e || ""),
      });
    }
  }

  return {
    totalCandidates,
    skippedInvalid,
    activeCandidates,
    attempted,
    sentUsers,
    failedUsers,
    removedSubs,
  };
}

export async function pushRoutes(app: FastifyInstance) {
  app.post("/billing/push", async (req, reply) => {
    const secret = envStr("BILLING_PUSH_SECRET", "");

    if (secret) {
      const signRaw = (req.headers as any)["x-shpun-sign"];
      const sign = String(signRaw ?? "").trim();

      if (!sign) {
        console.warn("BILLING_PUSH_REJECT", { reason: "missing_signature" });
        return reply.code(401).send({ ok: false, error: "missing_signature" });
      }

      if (!signaturesMatch(sign, secret)) {
        console.warn("BILLING_PUSH_REJECT", { reason: "bad_signature" });
        return reply.code(401).send({ ok: false, error: "bad_signature" });
      }
    }

    const body = (req.body ?? {}) as BillingPushEvent;
    const formatted = formatIncoming(body);

    console.info("BILLING_PUSH_IN", {
      event_id: (body as any)?.event_id ?? null,
      type: (body as any)?.type ?? null,
      user_id: (body as any)?.user_id ?? null,
      target: (body as any)?.target ?? null,
      toast: (body as any)?.toast ?? null,
      push: (body as any)?.push ?? null,
    });

    const wantsPush = parseBool((body as any)?.push ?? (formatted as any)?.push);
    const r = putEvent({ ...formatted, push: wantsPush });
    if (!r.ok) {
      console.warn("BILLING_PUSH_STORE_FAIL", {
        event_id: (body as any)?.event_id ?? null,
        type: (body as any)?.type ?? null,
        user_id: (body as any)?.user_id ?? null,
        error: r.error,
      });
      return reply.code(400).send({ ok: false, error: r.error });
    }

    const eventId = r.event?.event_id ?? formatted.event_id ?? null;
    const eventTs = r.event?.ts ?? formatted.ts ?? null;
    const uid = Number((r.event as any)?.user_id ?? 0);
    const broadcast = isBroadcastEvent(formatted);
    const active = uid > 0 ? isUserActive(uid) : null;

    console.info("BILLING_PUSH_DECISION", {
      event_id: eventId,
      ts: eventTs,
      uid,
      type: String(formatted?.type ?? ""),
      target: String((formatted as any)?.target ?? ""),
      wantsPush,
      body_push: (body as any)?.push ?? null,
      formatted_push: (formatted as any)?.push ?? null,
      active,
      isBroadcast: broadcast,
      dedup: Boolean(r.dedup),
    });

    try {
      if (!wantsPush) {
        const result = {
          event_id: eventId,
          uid,
          ok: true,
          mode: "skip",
          reason: "push_flag_false",
          sent: 0,
          failed: 0,
          removed: 0,
        };
        console.info("BILLING_PUSH_RESULT", result);
        recordPushDelivery({
          eventId: String(eventId || ""), userId: uid, eventType: String(formatted?.type || ""),
          mode: result.mode, reason: result.reason, ok: true,
        });
      } else if (uid > 0) {
        const payloadEvent = {
          ...formatted,
          event_id: eventId,
          ts: eventTs ?? undefined,
        };

        // Always hand the event to every subscription. Each service worker
        // already suppresses the system notification when its own app window
        // is visible. A user-level activity flag cannot safely represent all
        // browsers and devices belonging to the account.
        const wp = await sendWebPushToUser(uid, payloadEvent);
        const result = {
          event_id: eventId,
          uid,
          ok: Boolean(wp?.ok),
          mode: "single",
          reason: null,
          active,
          sent: Number(wp?.sent ?? 0),
          failed: Number(wp?.failed ?? 0),
          removed: Number(wp?.removed ?? 0),
          error: (wp as any)?.error ?? null,
        };
        console.info("BILLING_PUSH_RESULT", result);
        recordPushDelivery({
          eventId: String(eventId || ""), userId: uid, eventType: String(formatted?.type || ""),
          mode: result.mode, reason: result.reason, ok: result.ok,
          sent: result.sent, failed: result.failed, removed: result.removed,
          details: { active, error: result.error },
        });
      } else if (broadcast) {
        const payloadEvent = {
          ...formatted,
          event_id: eventId,
          ts: eventTs ?? undefined,
        };
        const delivery = await sendBroadcastPush(payloadEvent);
        const result = {
          event_id: eventId,
          uid: null,
          ok: true,
          mode: "broadcast",
          reason: null,
          ...delivery,
        };
        console.info("BILLING_PUSH_RESULT", result);
        recordPushDelivery({
          eventId: String(eventId || ""), eventType: String(formatted?.type || ""),
          mode: result.mode, reason: result.reason, ok: true,
          sent: delivery.sentUsers, failed: delivery.failedUsers, removed: delivery.removedSubs,
          details: delivery,
        });
      } else {
        const result = {
          event_id: eventId,
          uid,
          ok: true,
          mode: "skip",
          reason: "no_target_user_and_not_broadcast",
          sent: 0,
          failed: 0,
          removed: 0,
        };
        console.info("BILLING_PUSH_RESULT", result);
        recordPushDelivery({
          eventId: String(eventId || ""), userId: uid, eventType: String(formatted?.type || ""),
          mode: result.mode, reason: result.reason, ok: true,
        });
      }
    } catch (e: any) {
      console.warn("BILLING_PUSH_HANDLER_FAIL", {
        event_id: eventId,
        uid,
        msg: String(e?.message || e || ""),
      });
      recordPushDelivery({
        eventId: String(eventId || ""), userId: uid, eventType: String(formatted?.type || ""),
        mode: "handler_error", reason: "exception", ok: false, failed: 1,
        details: { message: String(e?.message || e || "") },
      });
    }

    return reply.send({
      ok: true,
      dedup: r.dedup,
      event_id: eventId,
      ts: eventTs,
      delivered: r.delivered ?? null,
    });
  });

  app.get("/admin/broadcasts", async (req, reply) => {
    const s = await ensureAdmin(req, reply);
    if (!s) return;

    const q = (req.query ?? {}) as any;
    const limit = Number(q.limit ?? 200);
    const { items } = listBroadcasts({ limit });

    return reply.send({ ok: true, items });
  });


  app.post("/admin/broadcast", async (req, reply) => {
    const s = await ensureAdmin(req, reply);
    if (!s) return;

    const body = (req.body ?? {}) as any;
    const title   = String(body?.title   ?? "").trim();
    const message = String(body?.message ?? "").trim();
    const published = parsePublishedTs(body?.publishedTs ?? body?.publishedAt);

    if (!title && !message) {
      return reply.code(400).send({ ok: false, error: "title_or_message_required" });
    }
    if (!published.ok) {
      return reply.code(400).send({ ok: false, error: published.error });
    }

    const originId  = randomUUID();
    const event_id  = `sys:broadcast:${originId}`;
    const ts        = published.ts;

    const wantsPush = parseBool(body?.push);
    const r = putNotifEvent({
      pushRequested: wantsPush,
      event_id,
      ts,
      type:    "broadcast.news",
      level:   "info",
      title:   title   || undefined,
      message: message || undefined,
      target:  "all",
      toast:   false,
    });

    if (!r.ok) return reply.code(500).send({ ok: false, error: r.error });

    let pushResult: Awaited<ReturnType<typeof sendBroadcastPush>> | null = null;

    if (wantsPush) {
      pushResult = await sendBroadcastPush({
        event_id,
        ts,
        type: "broadcast.news",
        level: "info",
        title: title || undefined,
        message: message || undefined,
        target: "all",
      });

      console.info("ADMIN_BROADCAST_PUSH_RESULT", {
        event_id,
        ts,
        ...pushResult,
      });
      recordPushDelivery({
        eventId: event_id, eventType: "broadcast.news", mode: "admin_broadcast", ok: true,
        sent: pushResult.sentUsers, failed: pushResult.failedUsers, removed: pushResult.removedSubs,
        details: pushResult,
      });
    }

    return reply.send({
      ok: true,
      originId,
      event_id,
      ts,
      dedup: r.dedup,
      pushRequested: wantsPush,
      pushResult,
    });
  });

  app.delete("/admin/broadcast/:originId", async (req, reply) => {
    const s = await ensureAdmin(req, reply);
    if (!s) return;

    const params = (req.params ?? {}) as any;
    const originId = String(params.originId ?? "").trim();
    if (!originId) {
      return reply.code(400).send({ ok: false, error: "missing_origin_id" });
    }

    const del = deleteBroadcastByOriginId(originId);
    if (!del.ok) {
      return reply.code(500).send({ ok: false, error: del.error });
    }

    return reply.send({ ok: true, originId, deleted: del.deleted });
  });

  app.patch("/admin/broadcast/:originId/hide", async (req, reply) => {
    const s = await ensureAdmin(req, reply);
    if (!s) return;

    const originId = String((req.params as any)?.originId ?? "").trim();
    if (!originId) return reply.code(400).send({ ok: false, error: "missing_origin_id" });

    const body = (req.body ?? {}) as any;
    const hidden = Boolean(body?.hidden ?? true);

    // Drafts and scheduled news are hidden by design; the legacy toggle must
    // not expose them. Their lifecycle is managed via /admin/news.
    const status = getNews(originId)?.status;
    if (status === "draft" || status === "scheduled") {
      return reply.code(409).send({ ok: false, error: "news_not_published" });
    }

    const result = hideBroadcastByOriginId(originId, hidden);
    if (!result.ok) return reply.code(500).send({ ok: false, error: result.error });

    return reply.send({ ok: true, originId, hidden, updated: result.updated });
  });

  app.put("/admin/broadcast/:originId", async (req, reply) => {
    const s = await ensureAdmin(req, reply);
    if (!s) return;

    const originId = String((req.params as any)?.originId ?? "").trim();
    if (!originId) return reply.code(400).send({ ok: false, error: "missing_origin_id" });

    const body = (req.body ?? {}) as any;
    const title   = body?.title   != null ? String(body.title).trim()   : undefined;
    const message = body?.message != null ? String(body.message).trim() : undefined;
    const published = body?.publishedTs != null || body?.publishedAt != null
      ? parsePublishedTs(body?.publishedTs ?? body?.publishedAt)
      : null;

    if (title === undefined && message === undefined && published === null) {
      return reply.code(400).send({ ok: false, error: "nothing_to_update" });
    }
    if (published && !published.ok) {
      return reply.code(400).send({ ok: false, error: published.error });
    }

    const result = updateBroadcastByOriginId(originId, {
      title,
      message,
      ts: published?.ts,
    });
    if (!result.ok) return reply.code(500).send({ ok: false, error: result.error });

    return reply.send({ ok: true, originId, updated: result.updated });
  });

  app.post("/notifications/activity", async (req, reply) => {
    const s = getSessionFromRequest(req);
    const uid = s?.userId ? Number(s.userId) : 0;
    if (!uid) return reply.code(401).send({ ok: false, error: "unauthorized" });

    markUserActive(uid);
    return reply.send({ ok: true });
  });

  app.get("/notifications/push/public-key", async (req, reply) => {
    const s = getSessionFromRequest(req);
    const uid = s?.userId ? Number(s.userId) : 0;
    if (!uid) return reply.code(401).send({ ok: false, error: "unauthorized" });

    const publicKey = envStr("VAPID_PUBLIC_KEY", "");
    if (!publicKey) {
      return reply.code(503).send({ ok: false, error: "vapid_missing" });
    }

    return reply.send({ ok: true, publicKey });
  });

  app.post("/notifications/push/subscribe", async (req, reply) => {
    const s = getSessionFromRequest(req);
    const uid = s?.userId ? Number(s.userId) : 0;
    if (!uid) return reply.code(401).send({ ok: false, error: "unauthorized" });

    const subBody = req.body ?? {};
    const { endpoint, p256dh, auth } = pickKeys(subBody);

    if (!endpoint || !p256dh || !auth) {
      console.warn("PUSH_SUBSCRIBE_BAD", {
        uid,
        endpointPresent: Boolean(endpoint),
        p256dhPresent: Boolean(p256dh),
        authPresent: Boolean(auth),
      });
      return reply.code(400).send({ ok: false, error: "bad_subscription" });
    }

    const saved = putSubscription(uid, {
      endpoint,
      keys: { p256dh, auth },
      ts: Math.floor(Date.now() / 1000),
    });

    if (!saved.ok) {
      console.warn("PUSH_SUBSCRIBE_STORE_FAIL", { uid, error: saved.error });
      return reply.code(500).send({ ok: false, error: "subscription_store_failed" });
    }

    console.info("PUSH_SUBSCRIBE_OK", {
      uid,
      endpoint: endpointTail(endpoint),
      reassigned: saved.reassigned,
    });

    return reply.send({ ok: true, reassigned: saved.reassigned });
  });

  app.post("/notifications/push/unsubscribe", async (req, reply) => {
    const s = getSessionFromRequest(req);
    const uid = s?.userId ? Number(s.userId) : 0;
    if (!uid) return reply.code(401).send({ ok: false, error: "unauthorized" });

    const body = (req.body ?? {}) as any;
    const endpoint = String(body?.endpoint ?? "").trim();

    removeSubscription(uid, endpoint || null);

    console.info("PUSH_UNSUBSCRIBE_OK", {
      uid,
      endpoint: endpoint ? endpointTail(endpoint) : null,
      removeMode: endpoint ? "single" : "all_for_user",
    });

    return reply.send({ ok: true });
  });

  app.get("/notifications", async (req, reply) => {
    const s = getSessionFromRequest(req);
    const uid = s?.userId ? Number(s.userId) : 0;
    if (!uid) return reply.code(401).send({ ok: false, error: "unauthorized" });

    const q = (req.query ?? {}) as any;
    const afterTs = Number(q.afterTs ?? 0);
    const afterId = String(q.afterId ?? "");
    const limit = Number(q.limit ?? 200);

    const { items, nextCursor } = listEvents({ afterTs, afterId, userId: uid, limit });

    return reply.send({ ok: true, items, nextCursor });
  });

  app.get("/notifications/feed", async (req, reply) => {
    const s = getSessionFromRequest(req);
    const uid = s?.userId ? Number(s.userId) : 0;
    if (!uid) return reply.code(401).send({ ok: false, error: "unauthorized" });

    const q = (req.query ?? {}) as any;
    const beforeTs = Number(q.beforeTs ?? 0);
    const beforeId = String(q.beforeId ?? "");
    const limit = Number(q.limit ?? 50);
    const onlyNews = parseBool(q.onlyNews);

    const { items, nextBefore } = onlyNews
      ? listNewsFeed({ userId: uid, beforeTs, beforeId, limit })
      : listFeed({ userId: uid, beforeTs, beforeId, limit });

    return reply.send({ ok: true, items, nextBefore });
  });
}
