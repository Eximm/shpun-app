// api/src/modules/news/notify.ts
//
// Delivers a freshly published admin news item to Web Push subscribers, the
// same channel /admin/broadcast used before. The push body is the plain-text
// rendering of the markup (meta.short.message), never raw markdown.

import { sendBroadcastPush } from "../notifications/push.js";
import { recordPushDelivery } from "../../shared/linkdb/notificationsRepo.js";
import type { PublishedNews } from "./repo.js";

export async function notifyNewsByPush(item: PublishedNews) {
  const short = (item.meta?.short ?? {}) as { title?: string; message?: string };
  const result = await sendBroadcastPush({
    event_id: item.event_id,
    ts: item.ts,
    type: "broadcast.news",
    level: "info",
    title: item.title,
    message: short.message ?? item.message,
    target: "all",
    meta: item.meta,
  });
  console.info("ADMIN_NEWS_PUSH_RESULT", { event_id: item.event_id, ts: item.ts, ...result });
  recordPushDelivery({
    eventId: item.event_id, eventType: "broadcast.news", mode: "admin_news", ok: true,
    sent: result.sentUsers, failed: result.failedUsers, removed: result.removedSubs,
    details: result,
  });
  return result;
}
