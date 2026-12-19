// web/src/pages/admin/BroadcastsSection.tsx
//
// News editor: drafts, scheduled publication, publish/unpublish, hide/show,
// formatted text with links and CTA buttons, and a live preview rendered by
// the same components the user feed uses.

import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiFetch } from "../../shared/api/client";
import { useI18n } from "../../shared/i18n";
import { NewsBody, NewsButtons, renderNewsText } from "../../shared/ui/newsRichText";
import { isSafeNewsUrl, newsPlainText } from "../../shared/news/newsMarkup";
import { AdminSectionHeader, ModalShell, ADMIN_SECTION_ICON } from "./shared";
import { formatDateTime, truncateText } from "./utils";
import type { NewsAdminItem, NewsButtonDraft, NewsListResp, NewsItemResp, NewsStatus } from "./types";

const PREVIEW_LIMIT = 180;
const MAX_BUTTONS = 4;
const FILTERS: Array<NewsStatus | "all"> = ["all", "draft", "scheduled", "published", "hidden"];

type Translate = ReturnType<typeof useI18n>["t"];
type PublishMode = "draft" | "publish" | "schedule";

type EditorState = {
  originId: string | null; // null → creating
  status: NewsStatus | null;
  title: string;
  message: string;
  buttons: NewsButtonDraft[];
  push: boolean;
  pushLocked: boolean; // push already sent for this item
  mode: PublishMode;
  scheduledAt: string;
  publishedAt: string;
};

function toDateTimeLocal(tsSec?: number | null) {
  if (!tsSec || !Number.isFinite(tsSec)) return "";
  const date = new Date(tsSec * 1000);
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return localDate.toISOString().slice(0, 16);
}

function parseLocalDateTime(value: string): number | null {
  if (!value.trim()) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

function nowSec() { return Math.floor(Date.now() / 1000); }

function errorText(error: unknown, t: Translate, fallbackKey: string) {
  if (error instanceof ApiError && error.code) {
    const key = `admin.news.err.${error.code}`;
    const text = t(key);
    if (text && text !== key) return text;
  }
  return error instanceof Error && error.message ? error.message : t(fallbackKey);
}

function statusChipClass(status: NewsStatus) {
  if (status === "published") return "chip chip--ok";
  if (status === "scheduled") return "chip chip--soft";
  if (status === "hidden") return "chip chip--warn";
  return "chip";
}

function emptyEditor(): EditorState {
  return {
    originId: null, status: null, title: "", message: "", buttons: [], push: true, pushLocked: false,
    mode: "draft", scheduledAt: toDateTimeLocal(nowSec() + 3600), publishedAt: "",
  };
}

function editorFromItem(item: NewsAdminItem): EditorState {
  return {
    originId: item.origin_id,
    status: item.status,
    title: item.title || "",
    message: item.message || "",
    buttons: item.buttons.map((b) => ({ ...b })),
    push: item.push_on_publish,
    pushLocked: item.pushed_at != null,
    mode: "draft",
    scheduledAt: toDateTimeLocal(item.scheduled_at ?? nowSec() + 3600),
    publishedAt: item.status === "published" || item.status === "hidden" ? toDateTimeLocal(item.ts) : "",
  };
}

/* ── Editor toolbar helpers ─────────────────────────────────────────── */

function wrapSelection(
  area: HTMLTextAreaElement | null,
  value: string,
  apply: (selected: string) => { text: string; selectFrom: number; selectTo: number },
  onChange: (next: string) => void,
) {
  if (!area) return;
  const start = area.selectionStart ?? value.length;
  const end = area.selectionEnd ?? value.length;
  const { text, selectFrom, selectTo } = apply(value.slice(start, end));
  const next = value.slice(0, start) + text + value.slice(end);
  onChange(next);
  requestAnimationFrame(() => {
    area.focus();
    area.setSelectionRange(start + selectFrom, start + selectTo);
  });
}

/* ── Preview ────────────────────────────────────────────────────────── */

function NewsPreview({ title, message, buttons, ts, t }: {
  title: string; message: string; buttons: NewsButtonDraft[]; ts: number; t: Translate;
}) {
  const preview = truncateText(newsPlainText(message, "md").split("\n").find((l) => l.trim()) || "", 165);
  return (
    <div className="admin-newsPreview">
      <div className="admin-newsPreview__label">{t("admin.news.preview.card")}</div>
      <div className="list__item feed-item feed-newsCard feed-item--info">
        <div className="feed-newsCard__top">
          <div className="kicker">{formatDateTime(ts)}</div>
          <span className="chip chip--soft">{t("feed.chip.news")}</span>
        </div>
        <div className="feed-newsCard__title">{renderNewsText(title || t("feed.item.fallback"))}</div>
        {preview && <div className="list__sub feed-news__preview">{renderNewsText(preview)}</div>}
      </div>
      <div className="admin-newsPreview__label">{t("admin.news.preview.full")}</div>
      <div className="admin-newsPreview__modal">
        <div className="kicker">{formatDateTime(ts)}</div>
        <div className="modal__title">{renderNewsText(title || t("feed.item.fallback"))}</div>
        <div className="list__sub feed__fulltext feed__fulltext--rich admin-gap-top-sm">
          {message.trim()
            ? <NewsBody text={message} format="md" inert />
            : <span className="muted">{t("admin.news.preview.empty")}</span>}
        </div>
        <NewsButtons buttons={buttons} inert />
      </div>
    </div>
  );
}

/* ── Section ────────────────────────────────────────────────────────── */

export function BroadcastsSection() {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<NewsAdminItem[]>([]);
  const [counts, setCounts] = useState<Partial<Record<NewsStatus, number>>>({});
  const [filter, setFilter] = useState<NewsStatus | "all">("all");
  const [error, setError] = useState<string | null>(null);

  const [opened, setOpened] = useState<NewsAdminItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleValue, setScheduleValue] = useState("");

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement | null>(null);

  async function load() {
    setLoading(true); setError(null);
    try {
      const r = await apiFetch<NewsListResp>("/admin/news?limit=300", { method: "GET" });
      setItems(Array.isArray(r.items) ? r.items : []);
      setCounts(r.counts || {});
    } catch (e: unknown) {
      setError(errorText(e, t, "admin.broadcasts.err.load"));
      setItems([]);
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = useMemo(
    () => (filter === "all" ? items : items.filter((x) => x.status === filter)),
    [items, filter],
  );

  function replaceItem(item: NewsAdminItem) {
    setItems((prev) => {
      const exists = prev.some((x) => x.origin_id === item.origin_id);
      return exists ? prev.map((x) => (x.origin_id === item.origin_id ? item : x)) : [item, ...prev];
    });
    if (opened?.origin_id === item.origin_id) setOpened(item);
  }

  function statusLabel(status: NewsStatus) { return t(`admin.news.status.${status}`); }

  function timeLine(item: NewsAdminItem) {
    if (item.status === "scheduled") return t("admin.news.when.scheduled", { at: formatDateTime(item.scheduled_at) });
    if (item.status === "draft") return t("admin.news.when.draft", { at: formatDateTime(item.updated_at ?? item.ts) });
    return formatDateTime(item.ts);
  }

  async function transition(item: NewsAdminItem, action: "publish" | "unpublish" | "hide" | "show" | "schedule", scheduledAt?: number) {
    const path = action === "show" ? "hide" : action;
    const body = action === "hide" ? { hidden: true }
      : action === "show" ? { hidden: false }
      : action === "schedule" ? { scheduledAt }
      : {};
    setBusy(action); setActionError(null);
    try {
      const r = await apiFetch<NewsItemResp>(`/admin/news/${encodeURIComponent(item.origin_id)}/${path}`, { method: "POST", body });
      replaceItem(r.item);
      setScheduleOpen(false);
      void load();
    } catch (e: unknown) {
      setActionError(errorText(e, t, "admin.news.err.action"));
    } finally { setBusy(null); }
  }

  async function removeOne(item: NewsAdminItem) {
    if (!window.confirm(t("admin.news.confirm.delete", { title: item.title || item.origin_id }))) return;
    setBusy("delete"); setActionError(null);
    try {
      await apiFetch(`/admin/news/${encodeURIComponent(item.origin_id)}`, { method: "DELETE" });
      setItems((prev) => prev.filter((x) => x.origin_id !== item.origin_id));
      setOpened(null);
      void load();
    } catch (e: unknown) {
      setActionError(errorText(e, t, "admin.broadcasts.err.delete"));
    } finally { setBusy(null); }
  }

  function confirmPublish(item: NewsAdminItem) {
    if (item.push_on_publish && item.pushed_at == null && !window.confirm(t("admin.news.confirm.publish_push"))) return;
    void transition(item, "publish");
  }

  function confirmUnpublish(item: NewsAdminItem) {
    if (item.status === "published" && !window.confirm(t("admin.news.confirm.unpublish"))) return;
    void transition(item, "unpublish");
  }

  /* ── editor ─────────────────────────────────────────────────────── */

  function patchEditor(patch: Partial<EditorState>) {
    setEditor((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  function setButton(index: number, patch: Partial<NewsButtonDraft>) {
    setEditor((prev) => prev ? { ...prev, buttons: prev.buttons.map((b, i) => (i === index ? { ...b, ...patch } : b)) } : prev);
  }

  function moveButton(index: number, delta: number) {
    setEditor((prev) => {
      if (!prev) return prev;
      const next = prev.buttons.slice();
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...prev, buttons: next };
    });
  }

  function format(kind: "bold" | "italic" | "link" | "list") {
    if (!editor) return;
    const onChange = (message: string) => patchEditor({ message });
    if (kind === "bold" || kind === "italic") {
      const marker = kind === "bold" ? "**" : "*";
      wrapSelection(textRef.current, editor.message, (sel) => {
        const inner = sel || t("admin.news.toolbar.sample");
        return { text: `${marker}${inner}${marker}`, selectFrom: marker.length, selectTo: marker.length + inner.length };
      }, onChange);
      return;
    }
    if (kind === "link") {
      const url = window.prompt(t("admin.news.toolbar.link_prompt"), "https://");
      if (!url) return;
      const clean = url.trim();
      if (!isSafeNewsUrl(clean)) { window.alert(t("admin.news.err.invalid_button_url")); return; }
      wrapSelection(textRef.current, editor.message, (sel) => {
        const label = sel || t("admin.news.toolbar.link_label");
        return { text: `[${label}](${clean})`, selectFrom: 1, selectTo: 1 + label.length };
      }, onChange);
      return;
    }
    wrapSelection(textRef.current, editor.message, (sel) => {
      const lines = (sel || t("admin.news.toolbar.sample")).split("\n");
      const text = lines.map((l) => (l.trim() ? `- ${l.replace(/^[-•]\s+/, "")}` : l)).join("\n");
      return { text, selectFrom: 0, selectTo: text.length };
    }, onChange);
  }

  function validateEditor(state: EditorState): string | null {
    if (!state.title.trim() && !state.message.trim()) return t("admin.broadcasts.err.fill");
    for (const b of state.buttons) {
      if (!b.label.trim() && !b.url.trim()) continue;
      if (!b.label.trim()) return t("admin.news.err.invalid_button_label");
      if (!isSafeNewsUrl(b.url.trim())) return t("admin.news.err.invalid_button_url");
    }
    if (!state.originId && state.mode === "schedule") {
      const at = parseLocalDateTime(state.scheduledAt);
      if (!at || at < nowSec() + 30) return t("admin.news.err.scheduled_at_in_past");
    }
    if (state.publishedAt) {
      const ts = parseLocalDateTime(state.publishedAt);
      if (!ts || ts > nowSec() + 60) return t("admin.broadcasts.err.date");
    }
    return null;
  }

  async function saveEditor() {
    if (!editor) return;
    const problem = validateEditor(editor);
    if (problem) { setSaveError(problem); return; }
    const buttons = editor.buttons
      .map((b) => ({ label: b.label.trim(), url: b.url.trim() }))
      .filter((b) => b.label || b.url);
    const base = { title: editor.title.trim(), message: editor.message.trim(), buttons };
    const publishedTs = parseLocalDateTime(editor.publishedAt);
    setSaving(true); setSaveError(null);
    try {
      let r: NewsItemResp;
      if (editor.originId) {
        r = await apiFetch<NewsItemResp>(`/admin/news/${encodeURIComponent(editor.originId)}`, {
          method: "PUT",
          body: { ...base, ...(editor.pushLocked ? {} : { push: editor.push }), ...(publishedTs ? { publishedTs } : {}) },
        });
      } else {
        if (editor.mode === "publish" && editor.push && !window.confirm(t("admin.news.confirm.publish_push"))) {
          setSaving(false);
          return;
        }
        r = await apiFetch<NewsItemResp>("/admin/news", {
          method: "POST",
          body: {
            ...base,
            action: editor.mode,
            push: editor.push,
            ...(editor.mode === "schedule" ? { scheduledAt: parseLocalDateTime(editor.scheduledAt) } : {}),
            ...(editor.mode === "publish" && publishedTs ? { publishedTs } : {}),
          },
        });
      }
      replaceItem(r.item);
      setEditor(null);
      setOpened(r.item);
      void load();
    } catch (e: unknown) {
      setSaveError(errorText(e, t, editor.originId ? "admin.broadcasts.err.save" : "admin.broadcasts.err.create"));
    } finally { setSaving(false); }
  }

  const editorPreviewTs = editor
    ? editor.mode === "schedule" && !editor.originId
      ? parseLocalDateTime(editor.scheduledAt) ?? nowSec()
      : parseLocalDateTime(editor.publishedAt) ?? nowSec()
    : nowSec();

  const submitLabel = !editor ? "" : editor.originId
    ? t("common.save")
    : editor.mode === "publish" ? t("admin.news.action.publish_now")
    : editor.mode === "schedule" ? t("admin.news.action.schedule")
    : t("admin.news.action.save_draft");

  /* ── render ─────────────────────────────────────────────────────── */

  return (
    <>
      <div className="card">
        <div className="card__body">
          <AdminSectionHeader
            icon={ADMIN_SECTION_ICON.broadcasts}
            kicker={t("admin.tab.broadcasts")}
            title={t("admin.section.broadcasts.title")}
            subtitle={t("admin.section.broadcasts.subtitle")}
            actions={
              <>
                <button className="btn btn--accent" type="button"
                  onClick={() => { setEditor(emptyEditor()); setSaveError(null); }}>
                  {`+ ${t("common.create")}`}
                </button>
                <button className="btn btn--soft" type="button" onClick={() => void load()} disabled={loading}>
                  {loading ? t("common.refreshing") : t("common.refresh")}
                </button>
              </>
            }
          />

          <div className="admin-newsFilters admin-gap-top-md" role="tablist" aria-label={t("admin.news.filter.aria")}>
            {FILTERS.map((key) => {
              const count = key === "all"
                ? Object.values(counts).reduce((sum, n) => sum + (n || 0), 0)
                : counts[key] || 0;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  className={`btn ${filter === key ? "btn--accent" : "btn--soft"} admin-newsFilters__btn`}
                  onClick={() => setFilter(key)}
                >
                  {key === "all" ? t("admin.news.filter.all") : statusLabel(key)}
                  <span className="admin-newsFilters__count">{count}</span>
                </button>
              );
            })}
          </div>

          {error && <div className="pre admin-gap-top-md">{error}</div>}

          <div className="list admin-gap-top-md">
            {loading && !items.length ? (
              <><div className="skeleton h1" /><div className="skeleton p" /><div className="skeleton p" /></>
            ) : visible.length === 0 ? (
              <div className="pre">{filter === "all" ? t("admin.broadcasts.empty") : t("admin.news.empty_filter")}</div>
            ) : visible.map((item) => {
              const plain = newsPlainText(item.message, item.format);
              return (
                <div key={item.origin_id} className={`list__item admin-rowCard admin-newsRow admin-newsRow--${item.status}`}>
                  <div className="list__main">
                    <div className="kicker admin-newsRow__meta">
                      <span className={statusChipClass(item.status)}>{statusLabel(item.status)}</span>
                      <span>{timeLine(item)}</span>
                      {item.buttons.length > 0 && <span className="chip chip--soft">{t("admin.news.badge.buttons", { n: item.buttons.length })}</span>}
                      {item.push_on_publish && item.pushed_at == null && item.status !== "published" && (
                        <span className="chip chip--soft">{t("admin.news.badge.push_pending")}</span>
                      )}
                    </div>
                    <div className="list__title admin-gap-top-xs">{renderNewsText(item.title || t("feed.item.fallback"))}</div>
                    {plain && <div className="list__sub">{truncateText(plain.replace(/\s+/g, " "), PREVIEW_LIMIT)}</div>}
                  </div>
                  <div className="admin-rowActions admin-rowActions--inline">
                    <button className="btn btn--soft" type="button"
                      onClick={() => { setOpened(item); setActionError(null); setScheduleOpen(false); }}>
                      {t("admin.broadcasts.action.open")}
                    </button>
                    <button className="btn btn--soft" type="button"
                      onClick={() => { setEditor(editorFromItem(item)); setSaveError(null); }}>
                      {t("admin.broadcasts.action.edit")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* View modal: the item as users see it, plus lifecycle actions */}
      {opened && !editor && (
        <ModalShell
          title={opened.title || t("feed.item.fallback")}
          kicker={`${statusLabel(opened.status)} · ${timeLine(opened)}`}
          onClose={() => { setOpened(null); setScheduleOpen(false); }}
        >
          <div className="list__sub feed__fulltext feed__fulltext--rich">
            <NewsBody text={opened.message || ""} format={opened.format} inert />
          </div>
          <NewsButtons buttons={opened.buttons} inert />

          <div className="admin-inlineMeta admin-gap-top-md">
            <span><strong>{t("admin.news.meta.id")}</strong> {opened.origin_id}</span>
            {opened.copies > 1 && <span>{t("admin.news.meta.copies", { n: opened.copies })}</span>}
            <span>
              {opened.pushed_at != null
                ? t("admin.news.meta.pushed", { at: formatDateTime(opened.pushed_at) })
                : opened.push_on_publish ? t("admin.news.meta.push_on_publish") : t("admin.news.meta.no_push")}
            </span>
            {opened.format === "plain" && <span>{t("admin.news.meta.legacy")}</span>}
          </div>

          {scheduleOpen && (
            <div className="list__item admin-tightItem admin-gap-top-md">
              <div className="list__main">
                <label className="field">
                  <span className="field__label">{t("admin.news.field.scheduled_at")}</span>
                  <input className="input" type="datetime-local" value={scheduleValue}
                    min={toDateTimeLocal(nowSec() + 60)}
                    onChange={(e) => setScheduleValue(e.target.value)} />
                </label>
                <div className="actions actions--2 admin-gap-top-sm">
                  <button className="btn btn--soft" type="button" onClick={() => setScheduleOpen(false)}>{t("common.cancel")}</button>
                  <button className="btn btn--accent" type="button" disabled={busy === "schedule"}
                    onClick={() => {
                      const at = parseLocalDateTime(scheduleValue);
                      if (!at || at < nowSec() + 30) { setActionError(t("admin.news.err.scheduled_at_in_past")); return; }
                      void transition(opened, "schedule", at);
                    }}>
                    {busy === "schedule" ? "…" : t("admin.news.action.schedule")}
                  </button>
                </div>
              </div>
            </div>
          )}

          {actionError && <div className="pre admin-gap-top-md">{actionError}</div>}

          <div className="actions actions--2 admin-gap-top-lg">
            <button className="btn btn--soft" type="button" onClick={() => { setEditor(editorFromItem(opened)); setSaveError(null); }}>
              ✏️ {t("admin.broadcasts.action.edit")}
            </button>
            {(opened.status === "draft" || opened.status === "scheduled") && (
              <button className="btn btn--accent" type="button" disabled={!!busy} onClick={() => confirmPublish(opened)}>
                {busy === "publish" ? "…" : `📢 ${t("admin.news.action.publish_now")}`}
              </button>
            )}
            {opened.status === "published" && (
              <button className="btn btn--soft" type="button" disabled={!!busy} onClick={() => void transition(opened, "hide")}>
                {busy === "hide" ? "…" : `🙈 ${t("admin.broadcasts.action.hide")}`}
              </button>
            )}
            {opened.status === "hidden" && (
              <button className="btn btn--accent" type="button" disabled={!!busy} onClick={() => void transition(opened, "show")}>
                {busy === "show" ? "…" : `👁 ${t("admin.broadcasts.action.show")}`}
              </button>
            )}
          </div>
          <div className="actions actions--2 admin-gap-top-md">
            {opened.status !== "published" && (
              <button className="btn btn--soft" type="button" disabled={!!busy}
                onClick={() => {
                  setScheduleValue(toDateTimeLocal(opened.scheduled_at ?? nowSec() + 3600));
                  setScheduleOpen(true);
                }}>
                🕒 {opened.status === "scheduled" ? t("admin.news.action.reschedule") : t("admin.news.action.schedule")}
              </button>
            )}
            {opened.status !== "draft" && (
              <button className="btn btn--soft" type="button" disabled={!!busy} onClick={() => confirmUnpublish(opened)}>
                {busy === "unpublish" ? "…" : `↩️ ${t("admin.news.action.to_draft")}`}
              </button>
            )}
          </div>
          <div className="actions actions--1 admin-gap-top-md">
            <button className="btn btn--danger" type="button" disabled={!!busy} onClick={() => void removeOne(opened)}>
              {busy === "delete" ? t("admin.broadcasts.action.deleting") : t("admin.broadcasts.action.delete_all")}
            </button>
          </div>
        </ModalShell>
      )}

      {/* Editor modal */}
      {editor && (
        <ModalShell
          title={editor.originId ? t("admin.news.editor.edit_title") : t("admin.broadcasts.new_title")}
          kicker={editor.status ? statusLabel(editor.status) : t("admin.tab.broadcasts")}
          onClose={() => setEditor(null)}
          cardClassName="admin-newsEditorCard"
        >
          <div className="admin-newsEditor">
            <div className="admin-newsEditor__form">
              <label className="field">
                <span className="field__label">{t("admin.broadcasts.field.title")}</span>
                <input className="input" value={editor.title} maxLength={200}
                  onChange={(e) => patchEditor({ title: e.target.value })}
                  placeholder={t("admin.broadcasts.field.title_news_ph")} />
              </label>

              <div className="field admin-gap-top-sm">
                <span className="field__label">{t("admin.broadcasts.field.text")}</span>
                <div className="admin-newsToolbar" role="toolbar" aria-label={t("admin.news.toolbar.aria")}>
                  <button type="button" className="btn btn--soft admin-newsToolbar__btn" title={t("admin.news.toolbar.bold")} aria-label={t("admin.news.toolbar.bold")} onClick={() => format("bold")}><strong>{t("admin.news.toolbar.bold_short")}</strong></button>
                  <button type="button" className="btn btn--soft admin-newsToolbar__btn" title={t("admin.news.toolbar.italic")} aria-label={t("admin.news.toolbar.italic")} onClick={() => format("italic")}><em>{t("admin.news.toolbar.italic_short")}</em></button>
                  <button type="button" className="btn btn--soft admin-newsToolbar__btn" title={t("admin.news.toolbar.link")} aria-label={t("admin.news.toolbar.link")} onClick={() => format("link")}>🔗</button>
                  <button type="button" className="btn btn--soft admin-newsToolbar__btn" title={t("admin.news.toolbar.list")} aria-label={t("admin.news.toolbar.list")} onClick={() => format("list")}>•</button>
                </div>
                <textarea
                  ref={textRef}
                  className="input admin-newsEditor__text"
                  value={editor.message}
                  maxLength={8000}
                  onChange={(e) => patchEditor({ message: e.target.value })}
                  placeholder={t("admin.broadcasts.field.text_ph")}
                />
                <span className="admin-fieldHint">{t("admin.news.hint.syntax")}</span>
              </div>

              <div className="field admin-gap-top-md">
                <span className="field__label">{t("admin.news.field.buttons")}</span>
                {editor.buttons.map((button, index) => (
                  <div key={index} className="admin-newsButtonRow">
                    <input className="input" value={button.label} maxLength={60}
                      placeholder={t("admin.news.field.button_label_ph")}
                      aria-label={t("admin.news.field.button_label_ph")}
                      onChange={(e) => setButton(index, { label: e.target.value })} />
                    <input className="input" value={button.url} maxLength={1000}
                      placeholder={t("admin.news.field.button_url_ph")}
                      aria-label={t("admin.news.field.button_url_ph")}
                      onChange={(e) => setButton(index, { url: e.target.value })} />
                    <div className="admin-newsButtonRow__actions">
                      <button type="button" className="btn btn--soft" disabled={index === 0} aria-label={t("admin.news.field.button_up")} title={t("admin.news.field.button_up")} onClick={() => moveButton(index, -1)}>↑</button>
                      <button type="button" className="btn btn--soft" aria-label={t("admin.news.field.button_remove")} title={t("admin.news.field.button_remove")}
                        onClick={() => patchEditor({ buttons: editor.buttons.filter((_, i) => i !== index) })}>✕</button>
                    </div>
                    {button.url.trim() && !isSafeNewsUrl(button.url.trim()) && (
                      <span className="admin-fieldHint admin-fieldHint--error">{t("admin.news.err.invalid_button_url")}</span>
                    )}
                  </div>
                ))}
                {editor.buttons.length < MAX_BUTTONS && (
                  <button type="button" className="btn btn--soft admin-gap-top-sm"
                    onClick={() => patchEditor({ buttons: [...editor.buttons, { label: "", url: "" }] })}>
                    + {t("admin.news.field.button_add")}
                  </button>
                )}
                <span className="admin-fieldHint">{t("admin.news.hint.buttons")}</span>
              </div>

              {!editor.originId && (
                <div className="field admin-gap-top-md">
                  <span className="field__label">{t("admin.news.field.publication")}</span>
                  <div className="admin-newsModes" role="radiogroup">
                    {(["draft", "publish", "schedule"] as PublishMode[]).map((mode) => (
                      <label key={mode} className={`admin-newsModes__opt${editor.mode === mode ? " is-active" : ""}`}>
                        <input type="radio" name="news-mode" checked={editor.mode === mode} onChange={() => patchEditor({ mode })} />
                        <span>{t(`admin.news.mode.${mode}`)}</span>
                      </label>
                    ))}
                  </div>
                  {editor.mode === "schedule" && (
                    <label className="field admin-gap-top-sm">
                      <span className="field__label">{t("admin.news.field.scheduled_at")}</span>
                      <input className="input" type="datetime-local" value={editor.scheduledAt}
                        min={toDateTimeLocal(nowSec() + 60)}
                        onChange={(e) => patchEditor({ scheduledAt: e.target.value })} />
                    </label>
                  )}
                  {editor.mode === "publish" && (
                    <label className="field admin-gap-top-sm">
                      <span className="field__label">{t("admin.broadcasts.field.published_at")}</span>
                      <input className="input" type="datetime-local" value={editor.publishedAt}
                        max={toDateTimeLocal(nowSec())}
                        onChange={(e) => patchEditor({ publishedAt: e.target.value })} />
                      <span className="admin-fieldHint">{t("admin.broadcasts.field.published_hint")}</span>
                    </label>
                  )}
                </div>
              )}

              {editor.originId && (editor.status === "published" || editor.status === "hidden") && (
                <label className="field admin-gap-top-md">
                  <span className="field__label">{t("admin.broadcasts.field.published_at")}</span>
                  <input className="input" type="datetime-local" value={editor.publishedAt}
                    max={toDateTimeLocal(nowSec())}
                    onChange={(e) => patchEditor({ publishedAt: e.target.value })} />
                  <span className="admin-fieldHint">{t("admin.broadcasts.field.date_hint")}</span>
                </label>
              )}

              {!editor.pushLocked && (
                <label className="admin-pushToggle admin-gap-top-md">
                  <input type="checkbox" checked={editor.push} onChange={(e) => patchEditor({ push: e.target.checked })} />
                  <span className="admin-pushToggle__track" aria-hidden="true" />
                  <span className="admin-pushToggle__text">
                    <strong>{t("admin.news.push.label")}</strong>
                    <small>{editor.push ? t("admin.news.push.on") : t("admin.broadcasts.push.off")}</small>
                  </span>
                </label>
              )}
              {editor.pushLocked && <div className="admin-fieldHint admin-gap-top-md">{t("admin.news.push.already_sent")}</div>}
            </div>

            <NewsPreview title={editor.title} message={editor.message} buttons={editor.buttons} ts={editorPreviewTs} t={t} />
          </div>

          {saveError && <div className="pre admin-gap-top-md">{saveError}</div>}
          <div className="actions actions--2 admin-gap-top-lg">
            <button className="btn btn--soft" type="button" onClick={() => setEditor(null)} disabled={saving}>
              {t("common.cancel")}
            </button>
            <button className="btn btn--accent" type="button" onClick={() => void saveEditor()} disabled={saving}>
              {saving ? t("common.saving") : submitLabel}
            </button>
          </div>
        </ModalShell>
      )}
    </>
  );
}
