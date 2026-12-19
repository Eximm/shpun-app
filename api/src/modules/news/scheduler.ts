// api/src/modules/news/scheduler.ts
//
// Publishes scheduled news. The schedule lives in SQLite (news_status /
// scheduled_at), so a container restart loses nothing: the first tick runs
// right at startup and catches up on anything that came due while the API
// was down. Each item is published once (conditional UPDATE) and its push is
// claimed atomically, so overlapping ticks cannot double-send.

import { publishDueNews, type PublishedNews } from "./repo.js";

export type NewsNotifier = (news: PublishedNews) => Promise<void>;

const DEFAULT_INTERVAL_MS = 30_000;

export async function runNewsSchedulerTick(notify: NewsNotifier, now = Math.floor(Date.now() / 1000)) {
  const published = publishDueNews(now);
  for (const item of published) {
    console.info("NEWS_SCHEDULED_PUBLISHED", { origin_id: item.origin_id, ts: item.ts, push: item.pushClaimed });
    if (!item.pushClaimed) continue;
    try {
      await notify(item);
    } catch (error: any) {
      console.warn("NEWS_SCHEDULED_PUSH_FAIL", { origin_id: item.origin_id, msg: String(error?.message ?? error ?? "") });
    }
  }
  return published;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startNewsScheduler(notify: NewsNotifier, intervalMs = DEFAULT_INTERVAL_MS) {
  if (timer) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runNewsSchedulerTick(notify);
    } catch (error: any) {
      console.warn("NEWS_SCHEDULER_FAIL", { msg: String(error?.message ?? error ?? "") });
    } finally {
      running = false;
    }
  };
  void tick();
  timer = setInterval(() => void tick(), intervalMs);
  if (typeof timer.unref === "function") timer.unref();
}

export function stopNewsScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
