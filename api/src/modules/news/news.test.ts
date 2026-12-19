import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-news-"));

const Fastify = (await import("fastify")).default;
const content = await import("./content.js");
const repo = await import("./repo.js");
const { runNewsSchedulerTick } = await import("./scheduler.js");
const { newsRoutes, parseTimestamp } = await import("./routes.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
const { listNotifNewsFeed, listNotifFeed, putNotifEvent } = await import("../../shared/linkdb/notificationsRepo.js");

const pushed: string[] = [];
const app = Fastify();
await newsRoutes(app, {
  authorize: async (sid) => sid === "admin",
  notify: async (item) => { pushed.push(item.origin_id); },
});
putSession("news-admin", { shmSessionId: "admin", shmUserId: 1, createdAt: Date.now() });
putSession("news-user", { shmSessionId: "user", shmUserId: 2, createdAt: Date.now() });
const admin = { "x-app-sid": "news-admin" };
const user = { "x-app-sid": "news-user" };
test.after(async () => { await app.close(); });

const feedIds = () => listNotifNewsFeed({ userId: 2, limit: 200 }).items.map((e) => e.event_id);
const flush = () => new Promise((resolve) => setImmediate(resolve));

/* ── content sanitization ───────────────────────────────────────────── */

test("only in-app paths and http(s) URLs without credentials are accepted", () => {
  for (const ok of ["/help/a/shpun-easy", "/feed?x=1", "https://app.shpun.net/help/a/shpun-easy", "http://example.com/a"]) {
    assert.equal(content.isSafeNewsUrl(ok), true, ok);
  }
  for (const bad of [
    "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "//evil.example/x",
    "https://user:pass@evil.example", "https://exa mple.com", "/a\\b", "ftp://example.com", "", "mailto:a@b.c",
    "/x\u0000y", "https://example.com/\n",
  ]) {
    assert.equal(content.isSafeNewsUrl(bad), false, JSON.stringify(bad));
  }
});

test("buttons are trimmed, empty rows dropped, unsafe or excessive ones rejected", () => {
  assert.deepEqual(content.normalizeNewsButtons([{ label: "  Узнать  больше ", url: " /help/a/shpun-easy " }, { label: "", url: "" }]),
    { ok: true, buttons: [{ label: "Узнать больше", url: "/help/a/shpun-easy" }] });
  assert.deepEqual(content.normalizeNewsButtons([{ label: "x", url: "javascript:alert(1)" }]), { ok: false, error: "invalid_button_url" });
  assert.deepEqual(content.normalizeNewsButtons([{ label: "", url: "/feed" }]), { ok: false, error: "invalid_button_label" });
  assert.deepEqual(content.normalizeNewsButtons(Array(5).fill({ label: "a", url: "/" })), { ok: false, error: "too_many_buttons" });
  assert.deepEqual(content.normalizeNewsButtons("nope"), { ok: false, error: "invalid_buttons" });
});

test("markup is flattened to plain text for push bodies", () => {
  const md = "**Встречайте** *Shpun Easy*!\n\n- [Подробнее](https://app.shpun.net/help/a/shpun-easy)\n- snake_case_name";
  assert.equal(content.newsMarkupToPlainText(md), "Встречайте Shpun Easy!\n\nПодробнее\nsnake_case_name");
  assert.equal(content.pushBodyFromMarkup("a ".repeat(200), 20).length, 20);
  assert.equal(content.validateNewsText("", "").ok, false);
  assert.equal(content.validateNewsText("t", "x\u0000").ok, false);
});

test("timestamps accept seconds, milliseconds and ISO strings", () => {
  assert.equal(parseTimestamp(1_800_000_000), 1_800_000_000);
  assert.equal(parseTimestamp(1_800_000_000_000), 1_800_000_000);
  assert.equal(parseTimestamp("2027-01-01T00:00:00Z"), 1798761600);
  assert.equal(parseTimestamp("garbage"), null);
});

/* ── lifecycle ──────────────────────────────────────────────────────── */

test("admin endpoints require an admin session", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/admin/news" })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: "/admin/news", headers: user })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/admin/news", headers: user, payload: { title: "x" } })).statusCode, 403);
});

test("drafts never reach the user feed; publishing does, and push goes out once", async () => {
  const created = await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: {
    title: "Draft", message: "**hello** https://app.shpun.net/help", action: "draft", push: true,
    buttons: [{ label: "Open", url: "/help/a/shpun-easy" }],
  } });
  assert.equal(created.statusCode, 201);
  const item = created.json().item;
  assert.equal(item.status, "draft");
  assert.equal(item.format, "md");
  assert.deepEqual(item.buttons, [{ label: "Open", url: "/help/a/shpun-easy" }]);
  assert.ok(!feedIds().includes(`sys:broadcast:${item.origin_id}`));
  assert.ok(!listNotifFeed({ userId: 2, limit: 200 }).items.some((e) => e.event_id.endsWith(item.origin_id)));

  const published = await app.inject({ method: "POST", url: `/admin/news/${item.origin_id}/publish`, headers: admin, payload: {} });
  assert.equal(published.statusCode, 200);
  assert.equal(published.json().item.status, "published");
  assert.equal(published.json().pushQueued, true);
  await flush();
  assert.deepEqual(pushed.filter((id) => id === item.origin_id), [item.origin_id]);

  const feedItem = listNotifNewsFeed({ userId: 2, limit: 200 }).items.find((e) => e.event_id === `sys:broadcast:${item.origin_id}`);
  assert.ok(feedItem, "published item is in the feed");
  assert.equal((feedItem!.meta as any).format, "md");
  assert.deepEqual((feedItem!.meta as any).buttons, [{ label: "Open", url: "/help/a/shpun-easy" }]);
  assert.equal((feedItem!.meta as any).short.message, "hello https://app.shpun.net/help");

  // Publishing twice is rejected; draft → publish again never re-pushes.
  assert.equal((await app.inject({ method: "POST", url: `/admin/news/${item.origin_id}/publish`, headers: admin, payload: {} })).statusCode, 409);
  assert.equal((await app.inject({ method: "POST", url: `/admin/news/${item.origin_id}/unpublish`, headers: admin })).json().item.status, "draft");
  assert.ok(!feedIds().includes(`sys:broadcast:${item.origin_id}`));
  const again = await app.inject({ method: "POST", url: `/admin/news/${item.origin_id}/publish`, headers: admin, payload: {} });
  assert.equal(again.json().pushQueued, false);
  await flush();
  assert.equal(pushed.filter((id) => id === item.origin_id).length, 1);
});

test("hide/show only applies to published items and keeps feed time", async () => {
  const created = (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: {
    title: "Visible", message: "text", action: "publish", publishedTs: 1_700_000_000,
  } })).json().item;
  assert.equal(created.status, "published");
  assert.equal(created.ts, 1_700_000_000);
  const hidden = await app.inject({ method: "POST", url: `/admin/news/${created.origin_id}/hide`, headers: admin, payload: { hidden: true } });
  assert.equal(hidden.json().item.status, "hidden");
  assert.ok(!feedIds().includes(`sys:broadcast:${created.origin_id}`));
  assert.equal((await app.inject({ method: "POST", url: `/admin/news/${created.origin_id}/hide`, headers: admin, payload: { hidden: true } })).statusCode, 409);
  const shown = await app.inject({ method: "POST", url: `/admin/news/${created.origin_id}/hide`, headers: admin, payload: { hidden: false } });
  assert.equal(shown.json().item.status, "published");
  assert.equal(shown.json().item.ts, 1_700_000_000);

  const draft = (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: { title: "d", action: "draft" } })).json().item;
  assert.equal((await app.inject({ method: "POST", url: `/admin/news/${draft.origin_id}/hide`, headers: admin, payload: { hidden: false } })).statusCode, 409);
});

test("validation errors are 4xx and reject unsafe content", async () => {
  const bad = async (payload: object) => (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload })).json().error;
  assert.equal(await bad({ title: "", message: "" }), "title_or_message_required");
  assert.equal(await bad({ title: "x", buttons: [{ label: "x", url: "javascript:alert(1)" }] }), "invalid_button_url");
  assert.equal(await bad({ title: "x", action: "schedule", scheduledAt: Math.floor(Date.now() / 1000) - 10 }), "scheduled_at_in_past");
  assert.equal(await bad({ title: "x", action: "publish", publishedTs: Math.floor(Date.now() / 1000) + 3600 }), "published_at_in_future");
  assert.equal(await bad({ title: "x", action: "nope" }), "invalid_action");
  assert.equal((await app.inject({ method: "GET", url: "/admin/news?status=bogus", headers: admin })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/admin/news/missing/publish", headers: admin, payload: {} })).statusCode, 404);
});

/* ── scheduler ──────────────────────────────────────────────────────── */

test("scheduled items publish when due, exactly once, even after a restart", async () => {
  const now = Math.floor(Date.now() / 1000);
  const at = now + 120;
  const created = (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: {
    title: "Planned", message: "soon", action: "schedule", scheduledAt: at, push: true,
  } })).json().item;
  assert.equal(created.status, "scheduled");
  assert.equal(created.scheduled_at, at);

  const notified: string[] = [];
  const notify = async (item: { origin_id: string }) => { notified.push(item.origin_id); };

  // Not yet due.
  assert.equal((await runNewsSchedulerTick(notify, at - 1)).length, 0);
  assert.ok(!feedIds().includes(`sys:broadcast:${created.origin_id}`));

  // A "restarted" scheduler is just a fresh tick over the persisted state.
  const first = await runNewsSchedulerTick(notify, at + 3600);
  assert.deepEqual(first.map((x) => x.origin_id), [created.origin_id]);
  assert.equal(first[0].ts, at, "feed time is the planned time");
  const second = await runNewsSchedulerTick(notify, at + 7200);
  assert.equal(second.length, 0);
  assert.deepEqual(notified, [created.origin_id]);
  assert.equal(repo.getNews(created.origin_id)?.status, "published");
  assert.ok(feedIds().includes(`sys:broadcast:${created.origin_id}`));
});

test("rescheduling and returning a scheduled item to draft cancels publication", async () => {
  const now = Math.floor(Date.now() / 1000);
  const created = (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: {
    title: "Cancel me", action: "schedule", scheduledAt: now + 600,
  } })).json().item;
  const moved = await app.inject({ method: "POST", url: `/admin/news/${created.origin_id}/schedule`, headers: admin, payload: { scheduledAt: now + 1200 } });
  assert.equal(moved.json().item.scheduled_at, now + 1200);
  await app.inject({ method: "POST", url: `/admin/news/${created.origin_id}/unpublish`, headers: admin });
  assert.equal((await runNewsSchedulerTick(async () => {}, now + 5000)).some((x) => x.origin_id === created.origin_id), false);
  assert.equal(repo.getNews(created.origin_id)?.status, "draft");

  // Publishing a scheduled item early uses "now", never the future planned time.
  const early = (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: {
    title: "Early", action: "schedule", scheduledAt: now + 7200,
  } })).json().item;
  const earlyPublished = (await app.inject({ method: "POST", url: `/admin/news/${early.origin_id}/publish`, headers: admin, payload: {} })).json().item;
  assert.equal(earlyPublished.status, "published");
  assert.ok(earlyPublished.ts <= Math.floor(Date.now() / 1000) + 1, "early publication is not dated in the future");
  assert.equal(earlyPublished.scheduled_at, null);

  // A published item must be returned to draft before it can be scheduled.
  const live = (await app.inject({ method: "POST", url: "/admin/news", headers: admin, payload: { title: "live", action: "publish" } })).json().item;
  assert.equal((await app.inject({ method: "POST", url: `/admin/news/${live.origin_id}/schedule`, headers: admin, payload: { scheduledAt: now + 600 } })).statusCode, 409);
});

/* ── legacy compatibility ───────────────────────────────────────────── */

test("legacy plain-text and billing news are listed as published and editable", async () => {
  putNotifEvent({ event_id: "sys:broadcast:legacy-1", ts: 1_600_000_000, type: "broadcast.news", title: "Old", message: "plain https://example.com", target: "all" });
  putNotifEvent({ event_id: "u:5:b:legacy-2", ts: 1_600_000_001, type: "broadcast.news", title: "Copy", message: "x", target: "user", user_id: 5 });
  putNotifEvent({ event_id: "u:6:b:legacy-2", ts: 1_600_000_001, type: "broadcast.news", title: "Copy", message: "x", target: "user", user_id: 6 });

  const list = (await app.inject({ method: "GET", url: "/admin/news?status=published", headers: admin })).json();
  const legacy = list.items.find((x: any) => x.origin_id === "legacy-1");
  assert.equal(legacy.status, "published");
  assert.equal(legacy.format, "plain");
  assert.equal(list.items.find((x: any) => x.origin_id === "legacy-2").copies, 2);
  assert.ok(list.counts.draft >= 1 && list.counts.published >= 1);

  const edited = await app.inject({ method: "PUT", url: "/admin/news/legacy-1", headers: admin, payload: {
    title: "Old", message: "now *rich*", buttons: [{ label: "Go", url: "https://example.com" }],
  } });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().item.format, "md");
  assert.equal(edited.json().item.ts, 1_600_000_000);

  const unpublished = await app.inject({ method: "POST", url: "/admin/news/legacy-2/unpublish", headers: admin });
  assert.equal(unpublished.json().item.status, "draft");
  assert.equal(repo.getNews("legacy-2")?.copies, 2);

  const del = await app.inject({ method: "DELETE", url: "/admin/news/legacy-2", headers: admin });
  assert.equal(del.json().deleted, 2);
});
