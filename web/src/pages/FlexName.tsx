import { useEffect, useId, useRef, useState } from "react";
import { ApiError, apiFetch } from "../shared/api/client";
import { useI18n } from "../shared/i18n";
import "./FlexName.css";

export type FlexLabel = { displayName: string | null; nameVersion: number };

export function FlexName({ usi, name, version, onSave, reload }: {
  usi: number; name: string | null; version: number;
  onSave: (label: FlexLabel) => void; reload: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const pen = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState(version);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const expanded = draft !== null;
  const clean = (draft ?? "").normalize("NFC").trim().replace(/\s+/gu, " ");
  const count = Array.from(clean).length;
  const changed = openedAt !== version;

  useEffect(() => {
    if (expanded) { input.current?.focus(); input.current?.select(); }
  }, [expanded]);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(timer);
  }, [saved]);

  function close() {
    setDraft(null);
    setError("");
    pen.current?.focus();
  }
  async function save() {
    if (busy || changed || count > 40) return;
    setBusy(true);
    setError("");
    try {
      const result = await apiFetch<FlexLabel>(`/services/${usi}/name`, {
        method: "PUT", headers: { "X-Flex-Name": "1" },
        body: { displayName: clean || null, nameVersion: openedAt },
      });
      if (!Number.isSafeInteger(result.nameVersion) || result.nameVersion < openedAt ||
          !(result.displayName === null || typeof result.displayName === "string")) throw new Error();
      onSave({ displayName: result.displayName, nameVersion: result.nameVersion });
      close();
      setSaved(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        reload();
        setError(t("services.name.conflict"));
      } else setError(t(e instanceof ApiError && e.status === 400 ? "services.name.invalid" : "services.name.failed"));
      input.current?.focus();
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" ref={pen} className="flex-name__pen" aria-expanded={expanded}
      aria-label={t("services.name.edit") + " №" + usi} aria-controls={expanded ? id : undefined}
      disabled={busy} onClick={() => {
        if (expanded) return close();
        setSaved(false); setOpenedAt(version); setDraft(name ?? "");
      }}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={saved ? "M4 12l5 5L20 6" : expanded ? "M6 6l12 12M18 6L6 18" : "M15 5l4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15z"} />
      </svg>
    </button>
    <span className="flex-name__sr" role="status">{saved ? t("services.name.saved") : ""}</span>
    {expanded && <form id={id} className="flex-name__editor" onSubmit={e => { e.preventDefault(); void save(); }}
      onKeyDown={e => { if (e.key === "Escape" && !busy && !e.nativeEvent.isComposing) { e.preventDefault(); close(); } }}>
      <label htmlFor={id+"-input"}>{t("services.name.label")} <span>{count} / 40</span></label>
      <input id={id+"-input"} value={draft} ref={input} autoComplete="off" readOnly={busy}
        placeholder={t("services.name.example")} aria-invalid={count>40} aria-describedby={id+"-hint"}
        onChange={e => {setDraft(e.target.value); setError("");}} />
      <small id={id+"-hint"}>{t("services.name.hint")}</small>
      {(changed || error || count>40) && <div role="alert">{changed ? t("services.name.conflict") : count>40 ? t("services.name.invalid") : error}</div>}
      <div className="flex-name__actions">
        <button type="button" className="btn" disabled={busy} onClick={close}>{t("services.name.cancel")}</button>
        <button type="submit" className="btn btn--primary" disabled={busy || count>40 || changed || clean===(name ?? "")}>
          {busy ? "…" : t(clean ? "services.name.save" : "services.name.reset")}
        </button>
      </div>
    </form>}
  </>;
}
