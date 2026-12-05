import { useEffect, useState, type FormEvent } from "react";
import { apiFetch, ApiError } from "../../shared/api/client";
import { useI18n } from "../../shared/i18n";
import { NoticeDisclosure } from "../../shared/notices/PaymentNotices";
import { emptyNotice, isoDateInput, localDateInput, noticePayload, safeNoticeAction, type NoticeDraft, type PaymentNotice } from "../../shared/notices/paymentNoticeModel";
import { AdminSectionHeader, ADMIN_SECTION_ICON, ModalShell } from "./shared";

export function PaymentNoticesSection() {
  const { t } = useI18n();
  const [items, setItems] = useState<PaymentNotice[]>([]);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const [draft, setDraft] = useState<NoticeDraft | null>(null);
  const [editing, setEditing] = useState<PaymentNotice | null>(null);
  const [deleting, setDeleting] = useState<PaymentNotice | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<{ items: PaymentNotice[] }>("/admin/payment-notices", { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setItems(result.items); })
      .catch(() => { if (!controller.signal.aborted) setError(t("notices.load_failed")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [t]);

  function failure(err: unknown) {
    setError(t(err instanceof ApiError && err.code === "notice_conflict" ? "notices.conflict"
      : err instanceof ApiError && err.code === "notice_limit" ? "notices.limit" : "notices.save_failed"));
  }
  function changed(item?: PaymentNotice, deletedId?: string) {
    setItems(current => [...current.filter(row => row.id !== (item?.id ?? deletedId)), ...(item ? [item] : [])]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)));
    window.dispatchEvent(new Event("payment-notices-updated"));
    setMessage(t("notices.saved"));
  }
  function edit(item?: PaymentNotice, duplicate = false) {
    setEditing(duplicate ? null : item ?? null);
    setDraft(item ? { ...noticePayload(item), enabled: duplicate ? false : item.enabled } : emptyNotice());
    setError(""); setMessage("");
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!draft) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await apiFetch<{ item: PaymentNotice }>(editing ? `/admin/payment-notices/${editing.id}` : "/admin/payment-notices", {
        method: editing ? "PUT" : "POST", body: { ...noticePayload(draft), ...(editing ? { version: editing.version } : { enabled: false }) },
      });
      changed(result.item); setDraft(null); setEditing(null);
    } catch (err) { failure(err); }
    finally { setBusy(false); }
  }
  async function toggle(item: PaymentNotice) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await apiFetch<{ item: PaymentNotice }>(`/admin/payment-notices/${item.id}`, {
        method: "PUT", body: { ...noticePayload(item), version: item.version, enabled: !item.enabled },
      }); changed(result.item);
    } catch (err) { failure(err); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!deleting) return;
    setBusy(true); setError("");
    try {
      await apiFetch(`/admin/payment-notices/${deleting.id}?version=${deleting.version}`, { method: "DELETE" });
      changed(undefined, deleting.id); setDeleting(null);
    } catch (err) { failure(err); setDeleting(null); }
    finally { setBusy(false); }
  }
  const valid = draft && draft.title.trim() && draft.body.trim()
    && (!draft.action || (draft.action.label.trim() && safeNoticeAction(draft.action.url.trim())))
    && (!draft.startsAt || !draft.endsAt || Date.parse(draft.startsAt) < Date.parse(draft.endsAt));

  return <div className="card"><div className="card__body">
    <AdminSectionHeader icon={ADMIN_SECTION_ICON.paymentNotices} title={t("notices.admin_title")} subtitle={t("notices.admin_sub")}
      actions={<button type="button" className="btn btn--primary" disabled={loading || busy || !!draft} onClick={() => edit()}>{t("notices.add")}</button>} />
    {error && <p className="pre" role="alert">{error}</p>}
    {message && <p className="p" role="status">{message}</p>}
    {draft && <form className="notice-admin-editor" onSubmit={event => void save(event)}>
      <h3>{t(editing ? "notices.edit_title" : "notices.new_title")}</h3>
      <div className="notice-admin-fields">
        <label className="field notice-admin-wide"><span className="field__label">{t("notices.field.title")}</span>
          <input className="input" value={draft.title} maxLength={120} required disabled={busy} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label className="field notice-admin-wide"><span className="field__label">{t("notices.field.body")}</span>
          <textarea className="input" value={draft.body} maxLength={6000} rows={7} required disabled={busy} onChange={event => setDraft({ ...draft, body: event.target.value })} />
          <small className="p">{t("notices.plain_text")}</small></label>
        <label className="field"><span className="field__label">{t("notices.field.placement")}</span>
          <select className="input" aria-label={t("notices.field.placement")} value={draft.placement} disabled={busy} onChange={event => setDraft({ ...draft, placement: event.target.value as NoticeDraft["placement"] })}>
            {(["top", "methods", "requisites"] as const).map(value => <option key={value} value={value}>{t(`notices.placement.${value}`)}</option>)}
          </select></label>
        <label className="field"><span className="field__label">{t("notices.field.order")}</span>
          <input className="input" type="number" min={-10000} max={10000} step={1} value={draft.sortOrder} disabled={busy} onChange={event => setDraft({ ...draft, sortOrder: Number(event.target.value) || 0 })} /></label>
        <label className="field"><span className="field__label">{t("notices.field.icon")}</span>
          <input className="input" value={draft.icon} maxLength={12} disabled={busy} onChange={event => setDraft({ ...draft, icon: event.target.value })} /></label>
        <label className="field"><span className="field__label">{t("notices.field.color")}</span>
          <div className="notice-admin-presets"><input type="color" value={draft.accent} disabled={busy} onChange={event => setDraft({ ...draft, accent: event.target.value })} />
            <input className="input" value={draft.accent} pattern="#[a-fA-F0-9]{6}" maxLength={7} required disabled={busy} onChange={event => setDraft({ ...draft, accent: event.target.value })} /></div></label>
        <label className="field"><span className="field__label">{t("notices.field.start")}</span>
          <input className="input" type="datetime-local" value={localDateInput(draft.startsAt)} disabled={busy} onChange={event => setDraft({ ...draft, startsAt: isoDateInput(event.target.value) })} /></label>
        <label className="field"><span className="field__label">{t("notices.field.end")}</span>
          <input className="input" type="datetime-local" value={localDateInput(draft.endsAt)} disabled={busy} onChange={event => setDraft({ ...draft, endsAt: isoDateInput(event.target.value) })} /></label>
        <label className="field"><span className="field__label">{t("notices.field.locale")}</span>
          <select className="input" aria-label={t("notices.field.locale")} value={draft.locale} disabled={busy} onChange={event => setDraft({ ...draft, locale: event.target.value as NoticeDraft["locale"] })}>
            {(["all", "ru", "en"] as const).map(value => <option key={value} value={value}>{t(`notices.locale.${value}`)}</option>)}
          </select></label>
      </div>
      <p className="p">{t("notices.schedule_hint")}</p>
      <div className="notice-admin-checks">
        <label><input type="checkbox" checked={draft.tinted} disabled={busy} onChange={event => setDraft({ ...draft, tinted: event.target.checked })} />{t("notices.field.tinted")}</label>
        <label><input type="checkbox" checked={draft.expanded} disabled={busy} onChange={event => setDraft({ ...draft, expanded: event.target.checked })} />{t("notices.field.expanded")}</label>
        <label><input type="checkbox" checked={!!draft.action} disabled={busy} onChange={event => setDraft({ ...draft, action: event.target.checked ? { label: "", url: "" } : null })} />{t("notices.field.action")}</label>
      </div>
      {draft.action && <div className="notice-admin-fields">
        <label className="field"><span className="field__label">{t("notices.field.action_label")}</span>
          <input className="input" value={draft.action.label} maxLength={80} required disabled={busy} onChange={event => setDraft({ ...draft, action: { ...draft.action!, label: event.target.value } })} /></label>
        <label className="field"><span className="field__label">{t("notices.field.action_url")}</span>
          <input className="input" value={draft.action.url} maxLength={1000} required disabled={busy} onChange={event => setDraft({ ...draft, action: { ...draft.action!, url: event.target.value } })} /></label>
      </div>}
      <div className="notice-admin-preview"><span className="field__label">{t("notices.preview")}</span>
        <NoticeDisclosure key={`preview:${draft.expanded}`} preview notice={{ ...draft, title: draft.title || t("notices.preview_title"), id: "preview", version: 0 }} /></div>
      <p className="p">{t(editing?.enabled ? "notices.live_edit_hint" : "notices.draft_hint")}</p>
      <div className="actions actions--2">
        <button className="btn btn--primary" type="submit" disabled={busy || !valid}>{t(busy ? "common.saving" : "common.save")}</button>
        <button className="btn" type="button" disabled={busy} onClick={() => { setDraft(null); setEditing(null); }}>{t("common.cancel")}</button>
      </div>
    </form>}
    {loading ? <p className="p">{t("common.loading")}</p> : <div className="notice-admin-list">
      {!items.length && <p className="p">{t("notices.empty")}</p>}
      {items.map(item => <section className="notice-admin-row" key={item.id}>
        <div className="notice-admin-row__text"><strong>{item.title}</strong><small>{t(`notices.placement.${item.placement}`)} · {item.sortOrder} · {t(`notices.locale.${item.locale}`)}</small>
          {item.enabled && item.startsAt && Date.parse(item.startsAt) > Date.now() && <small>{t("notices.scheduled")}</small>}
          {item.enabled && item.endsAt && Date.parse(item.endsAt) <= Date.now() && <small>{t("notices.expired")}</small>}
        </div>
        <label className="notice-admin-state"><input role="switch" type="checkbox" aria-label={t("notices.toggle", { title: item.title })} checked={item.enabled}
          disabled={busy || editing?.id === item.id} onChange={() => void toggle(item)} />{t(item.enabled ? "notices.enabled" : "notices.disabled")}</label>
        <div className="notice-admin-row__actions">
          <button type="button" className="btn" disabled={busy || !!draft} onClick={() => edit(item)}>{t("common.edit")}</button>
          <button type="button" className="btn" disabled={busy || !!draft} onClick={() => edit(item, true)}>{t("notices.duplicate")}</button>
          <button type="button" className="btn" disabled={busy || !!draft} onClick={() => setDeleting(item)}>{t("common.delete")}</button>
        </div>
      </section>)}
    </div>}
    {deleting && <ModalShell title={t("notices.delete_title")} onClose={() => { if (!busy) setDeleting(null); }}>
      <p className="p">{t("notices.delete_text", { title: deleting.title })}</p>
      <div className="actions actions--2"><button type="button" className="btn btn--danger" disabled={busy} onClick={() => void remove()}>{t("common.delete")}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setDeleting(null)}>{t("common.cancel")}</button></div>
    </ModalShell>}
  </div></div>;
}
