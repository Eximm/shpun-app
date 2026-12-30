import { ConnectorContext, ConnectorTip, useConnectors } from "../shared/connectors";
// FILE: web/src/pages/Services.tsx

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { markReturnSetupComplete } from "../shared/returnBonus";
import { ReturnBonusCard } from "../shared/ui/ReturnBonusCard";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { bindEasy, normalizeEasyCode, requestEasyApk } from "../shared/api/easy";
import "./easyTest.css";
import { easyTestMode } from "../shared/easyTestMode";
import { SharedDevices } from "./connect/SharedDevices";
import { apiFetch } from "../shared/api/client";
import { toast } from "../shared/ui/toast";
import { toastApiError } from "../shared/ui/toast/toastApiError";
import { normalizeError } from "../shared/api/errorText";
import { getMood } from "../shared/payments-mood";
import { useI18n } from "../shared/i18n";
import { ServiceNote } from "../shared/ui/ServiceNote";
import { PasswordReminder } from "../app/auth/PasswordReminder";
import { useMe } from "../app/auth/useMe";
import { flexPrimaryService, visibleFlexServices, useFlexPrimaryImport } from "../shared/flexPrimaryImport";
import { shouldOfferConnectionAssistant } from "../shared/connectionAssistant";
import type { Platform } from "./connect/ConnectMarzban";

/* ─── Types ─────────────────────────────────────────────────────────────── */

type UiStatus = "active" | "blocked" | "pending" | "not_paid" | "removed" | "error" | "init";

type ApiServiceItem = {
  userServiceId: number;
  serviceId: number;
  title: string;
  displayName?: string | null; // своё название, заданное владельцем
  descr: string;
  category: string;
  status: UiStatus;
  statusRaw: string;
  createdAt: string | null;
  expireAt: string | null;
  daysLeft: number | null;
  price: number;
  periodMonths: number;
  currency: string;
  parent?: number | null; // user_service_id родительской услуги (может отсутствовать)
};

type ApiServicesResponse = { ok: true; items: ApiServiceItem[] };
type ServiceKind = "amneziawg" | "marzban" | "flex" | "marzban_router" | "unknown";

/* ─── Utils ─────────────────────────────────────────────────────────────── */

type T = (k: string, fb?: string) => string;

const NAME_MAX = 40;
function serviceName(s: ApiServiceItem) { return s.displayName || s.title; }

function go(url: string) { window.location.assign(url); }

function detectKind(category?: string): ServiceKind {
  const c = String(category || "").trim().toLowerCase();
  if (!c) return "unknown";
  if (c.startsWith("vpn-")) return "amneziawg";
  if (c === "remnawave" || c === "remnawave-wl") return "flex";
  if (c === "remnawave-r") return "marzban_router";
  if (c === "marzban" || c.startsWith("marzban-")) {
    return c === "marzban-r" ? "marzban_router" : "marzban";
  }
  return "unknown";
}

function isFlexPlus(category?: string) {
  return String(category || "").trim().toLowerCase() === "remnawave-wl";
}

function kindTitle(k: ServiceKind, t: T) {
  switch (k) {
    case "amneziawg":      return t("services.kind.amneziawg");
    case "marzban":        return t("services.kind.marzban");
    case "flex":           return t("services.kind.flex");
    case "marzban_router": return t("services.kind.marzban_router");
    default:               return t("services.kind.unknown");
  }
}

function kindDescr(k: ServiceKind, t: T) {
  switch (k) {
    case "marzban":        return t("services.kind_descr.marzban");
    case "flex":           return t("services.kind_descr.flex");
    case "marzban_router": return t("services.kind_descr.marzban_router");
    case "amneziawg":      return t("services.kind_descr.amneziawg");
    default:               return t("services.kind_descr.unknown");
  }
}

function kindIcon(k: ServiceKind): string {
  if (k === "flex") return "✨";
  switch (k) {
    case "marzban":        return "🛰️";
    case "marzban_router": return "📡";
    case "amneziawg":      return "🔑";
    default:               return "📦";
  }
}

function quickConnectLabel(service: ApiServiceItem, t: T) {
  if (isFlexPlus(service.category)) return t("services.connect.quick_mobile");
  if (detectKind(service.category) === "marzban_router") return t("services.connect.quick_router");
  return t("services.connect.quick");
}

function statusLabel(s: UiStatus, t: T) {
  switch (s) {
    case "active":   return t("services.status.active");
    case "pending":  return t("services.status.pending");
    case "init":     return t("services.status.init");
    case "not_paid": return t("services.status.not_paid");
    case "blocked":  return t("services.status.blocked");
    case "removed":  return t("services.status.removed");
    case "error":    return t("services.status.error");
    default:         return t("services.status.default");
  }
}

function statusTint(s: UiStatus) {
  switch (s) {
    case "active":
      return { bg: "rgba(43,227,143,.06)", border: "rgba(43,227,143,.22)", stripe: "#2be38f", chipBg: "rgba(43,227,143,.12)", chipBorder: "rgba(43,227,143,.28)", chipColor: "#2be38f" };
    case "pending":
    case "init":
      return { bg: "rgba(59,130,246,.06)", border: "rgba(59,130,246,.22)", stripe: "#3b82f6", chipBg: "rgba(59,130,246,.12)", chipBorder: "rgba(59,130,246,.28)", chipColor: "#93c5fd" };
    case "not_paid":
      return { bg: "rgba(245,158,11,.06)", border: "rgba(245,158,11,.22)", stripe: "#f59e0b", chipBg: "rgba(245,158,11,.12)", chipBorder: "rgba(245,158,11,.28)", chipColor: "#f59e0b" };
    case "blocked":
  return {
    bg: "rgba(255,77,109,.06)", border: "rgba(255,77,109,.22)", stripe: "#ff4d6d", chipBg: "rgba(255,77,109,.12)", chipBorder: "rgba(255,77,109,.28)", chipColor: "#ff4d6d"
  };
    case "error":
      return { bg: "rgba(255,77,109,.06)", border: "rgba(255,77,109,.22)", stripe: "#ff4d6d", chipBg: "rgba(255,77,109,.12)", chipBorder: "rgba(255,77,109,.28)", chipColor: "#ff4d6d" };
    default:
      return { bg: "rgba(255,255,255,.03)", border: "rgba(255,255,255,.09)", stripe: "rgba(255,255,255,.20)", chipBg: "rgba(255,255,255,.06)", chipBorder: "rgba(255,255,255,.12)", chipColor: "rgba(255,255,255,.55)" };
  }
}

function fmtDate(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "2-digit" });
}

function fmtMoney(n: number, cur: string) {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: cur || "RUB", maximumFractionDigits: 0 }).format(Number(n || 0)); }
  catch { return `${n} ${cur || "RUB"}`; }
}

function daysLeftText(s: ApiServiceItem, t: T) {
  const left = s.daysLeft;
  if (s.status === "active" && left != null)
    return left >= 0
      ? t("services.hint.days_left").replace("{days}", String(left))
      : t("services.hint.expired");
  if (s.status === "not_paid") return t("services.hint.not_paid");
  if (s.status === "blocked")  return t("services.hint.blocked");
  if (s.status === "pending")  return t("services.hint.pending");
  if (s.status === "init")     return t("services.hint.init");
  if (s.status === "error")    return t("services.hint.error");
  return "";
}

function statusSortWeight(s: UiStatus) {
  const w: Record<UiStatus, number> = { active: 0, pending: 1, not_paid: 2, blocked: 3, init: 4, error: 5, removed: 6 };
  return w[s] ?? 99;
}

function canDeleteStatus(s: UiStatus) { return !["pending", "init", "removed", "active"].includes(s); }
function canStopStatus(s: UiStatus)   { return s === "active"; }

function deleteConfirmText(s: ApiServiceItem, t: T) {
  if (s.status === "not_paid") return t("services.delete_confirm.not_paid");
  if (s.status === "blocked")  return t("services.delete_confirm.blocked");
  if (s.status === "error")    return t("services.delete_confirm.error");
  return t("services.delete_confirm.default");
}

function normStatus(s: any): UiStatus {
  const v = String(s || "").toLowerCase();
  const valid: UiStatus[] = ["active", "blocked", "pending", "not_paid", "removed", "error", "init"];
  return valid.includes(v as UiStatus) ? (v as UiStatus) : "error";
}

/* ─── Lazy connect components ────────────────────────────────────────────── */

const ConnectAmneziaWG = React.lazy(() => import("./connect/ConnectAmneziaWG"));
const ConnectMarzban   = React.lazy(() => import("./connect/ConnectMarzban.tsx"));
const ConnectRouter    = React.lazy(() => import("./connect/ConnectRouter"));

/* ─── Progress bar ───────────────────────────────────────────────────────── */

function DaysProgress({ daysLeft, periodMonths }: { daysLeft: number | null; periodMonths: number }) {
  if (daysLeft == null || daysLeft < 0) return null;
  const total = (periodMonths || 1) * 30;
  const pct   = Math.min(100, Math.max(0, Math.round((daysLeft / total) * 100)));
  const color = daysLeft <= 5 ? "#f59e0b" : daysLeft <= 10 ? "#f59e0b" : "#2be38f";
  return (
    <div className="svc-progress" style={{ height: 3, borderRadius: 99, background: "rgba(255,255,255,.08)", overflow: "hidden", margin: "6px 0 0" }}>
      <div className="svc-progress__bar" style={{ height: "100%", width: `${pct}%`, borderRadius: 99, background: color, transition: "width 500ms ease" }} />
    </div>
  );
}

/* ─── PaymentSuccessModal ────────────────────────────────────────────────── */

function PaymentSuccessModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(onClose, 5000);
    return () => window.clearTimeout(t);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div role="dialog" aria-modal="true" className="modal" onMouseDown={onClose}>
      <div className="card modal__card" onMouseDown={(e) => e.stopPropagation()} style={{ textAlign: "center" }}>
        <div className="card__body">
          <div style={{ fontSize: 52, marginBottom: 8 }}>✅</div>
          <div className="h1" style={{ fontSize: 20, marginBottom: 8 }}>{t("services.payment_success.title")}</div>
          <p className="p" style={{ opacity: 0.75 }}>{t("services.payment_success.text")}</p>
          <button className="btn btn--primary" type="button" onClick={onClose} style={{ marginTop: 20, width: "100%" }}>{t("services.payment_success.ok")}</button>
          <p className="p" style={{ marginTop: 10, opacity: 0.4, fontSize: 12 }}>{t("services.payment_success.autoclose")}</p>
        </div>
      </div>
    </div>,
    document.body
  );
}

/* ─── Modal ─────────────────────────────────────────────────────────────── */

function Modal({ title, open, children, confirmText, cancelText, loading, error,
  confirmClassName = "btn btn--primary", onClose, onConfirm, footerHint, closeLabel }: {
  title: string; open: boolean; children: React.ReactNode; confirmText?: string; cancelText?: string;
  loading?: boolean; error?: string | null; confirmClassName?: string;
  onClose: () => void; onConfirm: () => void; footerHint?: string; closeLabel: string;
}) {
  const { t } = useI18n();
  const resolvedConfirmText = confirmText ?? t("common.ok");
  const resolvedCancelText = cancelText ?? t("common.close");
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card modal__card">
        <div className="card__body">
          <div className="modal__head">
            <div className="modal__title">{title}</div>
            <button className="btn modal__close" onClick={onClose} aria-label={closeLabel} disabled={!!loading}>✕</button>
          </div>
          <div className="modal__content">{children}</div>
          {error ? <div className="pre" style={{ marginTop: 12, borderColor: "rgba(255,77,109,0.30)" }}>{error}</div> : null}
          <div className="actions actions--2" style={{ marginTop: 14 }}>
            <button className="btn" onClick={onClose} disabled={!!loading}>{resolvedCancelText}</button>
            <button className={confirmClassName} onClick={onConfirm} disabled={!!loading}>{loading ? "…" : resolvedConfirmText}</button>
          </div>
          {footerHint && <p className="p" style={{ opacity: 0.55, fontSize: 12, marginTop: 8 }}>{footerHint}</p>}
        </div>
      </div>
    </div>
  );
}

/* ─── ConnectInline ──────────────────────────────────────────────────────── */

function ConnectInline({ kind, service, mobileKey, onDone, t }: {
  kind: ServiceKind;
  service: ApiServiceItem;
  mobileKey?: ApiServiceItem | null;
  onDone?: () => void;
  t: T;
}) {
  const { me } = useMe();
  const primaryImportStarted = useFlexPrimaryImport(me?.profile.id ?? 0, service.userServiceId);
  const [platform, setPlatform] = useState<Platform>();
  const assistantMode = new URLSearchParams(window.location.search).get("assistant") === "1";
  const [assistantFinished, setAssistantFinished] = useState(() => {
    if (!assistantMode) return false;
    try { return sessionStorage.getItem(`connection-assistant.connect-step.v1:${service.userServiceId}`) === "done"; }
    catch { return false; }
  });
  const connectRootRef = useRef<HTMLDivElement>(null);
  const assistantFinishRef = useRef<HTMLDivElement>(null);
  const assistantScrolledRef = useRef(false);

  useEffect(() => {
    if (!assistantMode || assistantScrolledRef.current) return;
    assistantScrolledRef.current = true;
    const scrollToSteps = () => {
      if (kind === "flex" || kind === "marzban") return;
      connectRootRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
    };
    const frame = window.requestAnimationFrame(scrollToSteps);
    const timer = window.setTimeout(scrollToSteps, 350);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [assistantMode, kind]);

  useEffect(() => {
    if (!assistantMode || !assistantFinished) return;
    let restoreTimer: number | null = null;
    const scrollToFinish = (behavior: ScrollBehavior = "smooth") => {
      assistantFinishRef.current?.scrollIntoView({ behavior, block: "center", inline: "nearest" });
    };
    const restoreFocus = () => {
      if (restoreTimer != null) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(() => scrollToFinish("smooth"), 120);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") restoreFocus();
    };
    const frame = window.requestAnimationFrame(() => scrollToFinish("smooth"));
    const settleTimer = window.setTimeout(() => scrollToFinish("auto"), 380);
    window.addEventListener("focus", restoreFocus);
    window.addEventListener("pageshow", restoreFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (restoreTimer != null) window.clearTimeout(restoreTimer);
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
      window.removeEventListener("focus", restoreFocus);
      window.removeEventListener("pageshow", restoreFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [assistantFinished, assistantMode]);

  const mobileKeyBlock = mobileKey && primaryImportStarted ? (
    <section className="cm__additionalKey cm__plusCard" ref={assistantFinishRef} aria-labelledby={`flex-plus-title-${mobileKey.userServiceId}`}>
      <div className="cm__plusHead">
        <span className="cm__plusIcon" aria-hidden="true">📶</span>
        <div>
          <div className="cm__plusEyebrow">{t("services.flex_plus.label")}</div>
          <h3 className="cm__plusTitle" id={`flex-plus-title-${mobileKey.userServiceId}`}>{t("services.flex_plus.next_title")}</h3>
        </div>
      </div>
      <div className="cm__plusPurpose"><p>{t("services.flex_plus.next_text")}</p></div>
      <p className="cm__plusNote">{t("services.flex_plus.everyday_hint")}</p>
      {mobileKey.status === "active" ? (
        <Suspense fallback={<p className="p">{t("services.loading_short")}</p>}>
          <ConnectMarzban key={mobileKey.userServiceId} usi={mobileKey.userServiceId} service={mobileKey} compact platformOverride={platform} />
        </Suspense>
      ) : (
        <>
          <p className="p">{t(mobileKey.status === "pending" || mobileKey.status === "init" ? "services.flex_plus.preparing" : "services.flex_plus.unavailable")}</p>
          <button className="btn" type="button" onClick={onDone}>{t("services.refresh_status")}</button>
        </>
      )}
    </section>
  ) : mobileKey ? (
    <ServiceNote className="cm__additionalKey">
      {t("services.flex_plus.after_primary_hint")}
    </ServiceNote>
  ) : null;

  return (
    <div className="svc__connect assistant-connect-target" ref={connectRootRef}>
      {assistantMode && (
        <div className="assistant-connect-exit">
          <span>{t("assistant.connect.exit_hint")}</span>
          <button className="btn" type="button" onClick={() => window.location.assign("/home")}>
            {t("assistant.connect.exit")}
          </button>
        </div>
      )}
      <div className="row svc__connectHead">
        <div className="services-cat__title svc__connectTitle">{t("services.connect.title")}</div>
      </div>
      <div className="svc__connectBody">
        <Suspense fallback={<p className="p">{t("services.loading_short")}</p>}>
          {kind === "amneziawg"      ? <ConnectAmneziaWG usi={service.userServiceId} service={service} onDone={onDone} /> : null}
          {(kind === "marzban" || kind === "flex") ? (
            <ConnectMarzban
              usi={service.userServiceId}
              service={service}
              onDone={onDone}
              onAssistantStepChange={(step) => setAssistantFinished(step === "done")}
              onPlatformChange={setPlatform}
              afterImport={mobileKeyBlock}
              additionalDevicesUsi={mobileKey?.userServiceId}
            />
          ) : null}
          {kind === "marzban_router" ? <ConnectRouter    usi={service.userServiceId} service={service} onDone={onDone} /> : null}
          {kind === "unknown" ? <div className="pre">{t("services.connect.unavailable")}</div> : null}
        </Suspense>
        {assistantMode && kind !== "unknown" && (!["flex", "marzban"].includes(kind) || assistantFinished) && (
          <div className="assistant-finish" ref={mobileKey && primaryImportStarted ? undefined : assistantFinishRef}>
            <div className="assistant-finish__title">{t("assistant.finish.title")}</div>
            <p>{t("assistant.finish.text")}</p>
            <div className="actions actions--2">
              <button className="btn btn--primary" type="button" onClick={() => {
                try {
                  markReturnSetupComplete(Number(me?.profile.id || 0), service.userServiceId);
                  localStorage.removeItem("connection-assistant.snoozed-until.v1");
                  sessionStorage.removeItem("connection-assistant.screen.v1");
                  sessionStorage.setItem("landing_destination", "home");
                } catch { /* ignore */ }
                window.location.assign("/home?connected=1");
              }}>
                {t("assistant.finish.done")}
              </button>
              <button className="btn" type="button" onClick={() => window.location.assign(`/support?topic=connection&usi=${encodeURIComponent(String(service.userServiceId))}`)}>
                {t("assistant.finish.help")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type EasyTone = "ok" | "info" | "warn" | "error";
const EASY_ICON: Record<EasyTone, string> = { ok: "✅", info: "ℹ️", warn: "🔒", error: "⚠️" };

function EasyStatus({ tone, children }: { tone: EasyTone; children: React.ReactNode }) {
  return (
    <div className={"easy-status easy-status--" + tone} role={tone === "error" ? "alert" : "status"} aria-live="polite">
      <span className="easy-status__icon" aria-hidden="true">{EASY_ICON[tone]}</span>
      <span>{children}</span>
    </div>
  );
}

const EASY_BIND_RESULT: Record<string, [EasyTone, string]> = {
  pending: ["info", "services.easy.pending"], bound: ["ok", "services.easy.bound"],
  invalid: ["error", "services.easy.invalid"], unknown: ["error", "services.easy.unknown"],
  login: ["error", "services.easy.login"], refresh: ["error", "services.easy.refresh"],
  limit: ["error", "services.easy.limit"], failure: ["error", "services.easy.failure"],
};

function EasyBinding({ usi, t }: { usi: number; t: T }) {
  const [code, setCode] = useState("");
  const [status, setStatus] = useState("");
  const request = useRef<AbortController | null>(null);
  const key = useRef("");
  const id = "easy-code-" + usi;
  const done = status === "pending" || status === "bound";
  const busy = status === "busy";
  useEffect(() => () => request.current?.abort(), []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (request.current || done) return;
    if (!normalizeEasyCode(code)) return setStatus("invalid");
    const controller = new AbortController();
    request.current = controller;
    setStatus("busy");
    try {
      key.current ||= crypto.randomUUID();
      const result = await bindEasy(usi, code, key.current, controller.signal);
      if (result !== "failure") key.current = "";
      if (result === "pending" || result === "bound") setCode("");
      setStatus(result);
    } catch {
      if (!controller.signal.aborted) setStatus("failure");
    } finally {
      request.current = null;
    }
  }
  return (
    <div className="easy-step">
      {!done && <form onSubmit={submit} className="easy-step__form">
        <label htmlFor={id} className="easy-step__label">{t("services.easy.prompt")}</label>
        <input id={id} className="easy-code" type="text" inputMode="numeric" autoComplete="off" autoFocus
          placeholder="000 000" dir="ltr" disabled={busy} value={code}
          aria-invalid={status === "invalid" || status === "unknown"}
          onChange={e => {
            const value = e.target.value.replace(/[ \u00a0\u202f]/g, "");
            if (!/^[0-9]{0,6}$/.test(value)) { setCode(""); setStatus("invalid"); key.current = ""; return; }
            setCode(value.replace(/^([0-9]{3})([0-9])/, "$1 $2"));
            key.current = "";
            setStatus("");
          }} />
        <button type="submit" disabled={busy || !normalizeEasyCode(code)} className="btn btn--primary">
          {t(busy ? "services.easy.sending" : "services.easy.submit")}
        </button>
      </form>}
      {status && !busy && EASY_BIND_RESULT[status] && <EasyStatus tone={EASY_BIND_RESULT[status][0]}>{t(EASY_BIND_RESULT[status][1])}</EasyStatus>}
    </div>
  );
}

function EasyDownload({ usi, t }: { usi: number; t: T }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: EasyTone; key: string } | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, [usi]);

  async function download() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage(null);
    try {
      const result = await requestEasyApk(usi, controller.signal);
      if (result.error) {
        setMessage({ tone: "error", key: result.error });
        return;
      }
      const file = result.file;
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "ShpunEasy.apk";
      document.body.appendChild(link);
      try { link.click(); setMessage({ tone: "ok", key: "services.easy.saved" }); } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch {
      if (!controller.signal.aborted) setMessage({ tone: "error", key: "services.easy.failed" });
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }
  return (
    <div className="easy-step">
      <EasyStatus tone="warn">{t("services.easy.private")}</EasyStatus>
      {busy && <EasyStatus tone="info"><span className="easy-building">{t("services.easy.building")}</span></EasyStatus>}
      <button className="btn btn--primary" type="button" disabled={busy} aria-busy={busy} onClick={download}>
        {t(busy ? "services.easy.preparing" : "services.easy.download")}
      </button>
      {message && <EasyStatus tone={message.tone}>{t(message.key)}</EasyStatus>}
    </div>
  );
}

/** Easy connector: the same «Настроить устройство» flow as Flex, with two ways to get the phone connected. */
function EasyConnect({ usi, mobileUsi, t, embedded }: { embedded?: boolean; usi: number; mobileUsi: number; t: T }) {
  const [way, setWay] = useState<"choose" | "apk" | "code">("choose");
  const options = [
    { id: "apk" as const, icon: "📲", title: "services.easy.choose_apk", sub: "services.easy.choose_apk_sub" },
    { id: "code" as const, icon: "🔢", title: "services.easy.choose_code", sub: "services.easy.choose_code_sub" },
  ];
  return (
    <div className="svc__connect easy-connect">
      <div className="svc__connectBody easy-connect__body">
        {way === "choose" ? (
          <div className="easy-choice" role="group" aria-label={t("services.easy.title")}>
            {options.map(o => (
              <button key={o.id} type="button" className="easy-choice__item" onClick={() => setWay(o.id)}>
                <span className="easy-choice__icon" aria-hidden="true">{o.icon}</span>
                <span className="easy-choice__copy">
                  <strong>{t(o.title)}</strong>
                  <small>{t(o.sub)}</small>
                </span>
                <span className="easy-choice__arrow" aria-hidden="true">›</span>
              </button>
            ))}
          </div>
        ) : (
          <>
            {way === "apk" ? <EasyDownload key={"apk-" + usi} usi={usi} t={t} /> : <EasyBinding key={"bind-" + usi} usi={usi} t={t} />}
            <button type="button" className="btn easy-back" onClick={() => setWay("choose")}>‹ {t("services.easy.back")}</button>
          </>
        )}
        {!embedded && <SharedDevices t={t} subtitle={t("services.easy.devices_sub")}
          keys={[{ usi, label: t("services.easy.key_main") }, { usi: mobileUsi, label: t("services.easy.key_mobile") }]} />}
      </div>
    </div>
  );
}

/* ─── ServiceRow — одна услуга ───────────────────────────────────────────── */

function ServiceRow({ s, expanded, connectOpen, onToggle, onToggleConnect, onRefresh, onAskDelete, onAskStop, onAskRename, t, isChild = false, mobileKey = null }: {
  s: ApiServiceItem; expanded: boolean; connectOpen: boolean; isChild?: boolean;
  mobileKey?: ApiServiceItem | null;
  onToggle: () => void; onToggleConnect: () => void; onRefresh: () => void;
  onAskDelete: (s: ApiServiceItem) => void; onAskStop: (s: ApiServiceItem) => void;
  onAskRename: (s: ApiServiceItem) => void; t: T;
}) {
  const tint       = statusTint(s.status);
  const kind       = detectKind(s.category);
  const connectors = React.useContext(ConnectorContext);
  const easyMode = easyTestMode(s, mobileKey, connectors.easyEnabled === true);
  const isEasy = easyMode === "easy";
  const canConnect = (isEasy || (easyMode === "standard" && kind !== "unknown")) && s.status === "active";
  const assistantMode = new URLSearchParams(window.location.search).get("assistant") === "1";
  const hint       = daysLeftText(s, t);
  const until      = s.expireAt ? fmtDate(s.expireAt) : "";
  const payUrl     = `/payments?reason=service&usi=${encodeURIComponent(String(s.userServiceId))}`;
  const supportUrl = `/support?topic=service&usi=${encodeURIComponent(String(s.userServiceId))}`;

  return (
    <div data-usi={s.userServiceId} className={"svc-row" + (isChild ? " svc-row--child" : "") + (expanded ? " svc-row--expanded" : "")} style={{
      borderRadius: isChild ? "0 0 11px 11px" : 11,
      background: tint.bg,
      border: isChild ? "none" : `.5px solid ${tint.border}`,
      "--svc-stripe": tint.stripe,
    } as React.CSSProperties}>

      {/* Заголовок — кликабельный */}
      <button className={`svc-row__toggle${assistantMode && connectOpen ? " svc-row__toggle--assistant-muted" : ""}`} type="button" onClick={onToggle} aria-expanded={expanded} disabled={assistantMode && connectOpen} style={{
        width: "100%", display: "flex", alignItems: "center", gap: 10,
        padding: isChild ? "10px 12px" : "10px 12px",
        background: "transparent", border: "none", cursor: "pointer", textAlign: "left",
      }}>
        {/* Цветная полоска */}
        <div className="svc-row__stripe" style={{ width: 3, height: 36, borderRadius: 99, flexShrink: 0, background: tint.stripe }} />

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3 }}>
            <span style={{ display: "inline-flex", padding: "2px 8px", borderRadius: 999, fontSize: 10, fontWeight: 800, background: tint.chipBg, border: `.5px solid ${tint.chipBorder}`, color: tint.chipColor, whiteSpace: "nowrap" }}>
              {statusLabel(s.status, t)}
            </span>
          </div>
          <div style={{ fontSize: 13, fontWeight: 800, color: "rgba(255,255,255,.90)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            #{s.userServiceId} — {serviceName(s)}
          </div>
          {s.displayName && <div style={{ fontSize: 11, color: "rgba(255,255,255,.55)", marginTop: 2 }}>{s.title}</div>}
          {(until || hint) && (
            <div style={{ fontSize: 10, color: "rgba(255,255,255,.40)", marginTop: 2 }}>
              {until ? `${t("services.meta.until")}: ${until}` : ""}{until && hint ? " · " : ""}{hint}
            </div>
          )}
          {s.status === "active" && <DaysProgress daysLeft={s.daysLeft} periodMonths={s.periodMonths} />}
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "rgba(255,255,255,.45)", whiteSpace: "nowrap" }}>
            {fmtMoney(s.price, s.currency)} / {s.periodMonths || 1}{t("services.month_short")}
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,.30)" }}>{expanded ? "▲" : "▼"}</div>
        </div>
      </button>

      {easyMode === "waiting" && s.status === "active" && !isChild && (
        <div className="svc-row__plusHint" role="status">
          <span className="svc-row__plusHintIcon" aria-hidden="true">⏳</span>
          <p>{t("services.easy.waiting")}</p>
        </div>
      )}
      {isEasy && <ConnectorTip tip={connectors.easy} />}
      {mobileKey && easyMode === "standard" && <ConnectorTip tip={connectors.flex} />}
      {canConnect && !(assistantMode && connectOpen) && (
        <div className="svc-row__quickConnect">
          <button className="btn btn--primary" type="button" onClick={onToggleConnect}>
            {connectOpen ? t("services.connect.hide") : quickConnectLabel(s, t)}
          </button>
        </div>
      )}

      {/* Действия */}
      {expanded && (
        <div className="svc-row__details" style={{ padding: "0 12px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
          {!isChild && s.status !== "removed" && (
            <button className="btn" onClick={() => onAskRename(s)} type="button" style={{ width: "100%" }}>
              ✏️ {t("services.rename.button")}
            </button>
          )}
          {!isChild && canStopStatus(s.status) && (
            <button className="btn" onClick={() => onAskStop(s)} type="button" style={{ width: "100%", fontSize: 11, color: "rgba(255,255,255,.40)", borderColor: "rgba(255,255,255,.08)" }}>
              🛑 {t("services.stop.button")}
            </button>
          )}
          {s.descr?.trim() && <ServiceNote>{s.descr}</ServiceNote>}

          {isChild && (
            <div style={{
              display: "flex", alignItems: "flex-start", gap: 8,
              padding: "8px 10px", borderRadius: 9,
              background: "rgba(96,165,250,0.07)",
              border: "0.5px solid rgba(96,165,250,0.22)",
            }}>
              <span style={{ fontSize: 14, flexShrink: 0, lineHeight: 1.4 }}>🔁</span>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.65)", lineHeight: 1.45 }}>
                <b style={{ color: "rgba(147,197,253,0.90)" }}>{isFlexPlus(s.category) ? t("services.flex_plus.child_title") : t("services.wl.child_title")}</b> — {isFlexPlus(s.category) ? t("services.flex_plus.child_text") : t("services.wl.child_text")}
              </div>
            </div>
          )}

          {s.status === "not_paid" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <button className="btn btn--primary" onClick={() => go(payUrl)} type="button">💳 {t("services.pay")}</button>
              <button className="btn" onClick={onRefresh} type="button">↻ {t("services.refresh")}</button>
            </div>
          )}
          {(s.status === "pending" || s.status === "init") && (
            <button className="btn btn--primary" onClick={onRefresh} type="button" style={{ width: "100%" }}>↻ {t("services.refresh_status")}</button>
          )}
          {s.status === "blocked" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <button className="btn btn--primary" onClick={() => go(payUrl)} type="button">💳 {t("services.topup")}</button>
              <button className="btn" onClick={() => go(supportUrl)} type="button">🛟 {t("services.support")}</button>
            </div>
          )}
          {s.status === "error" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <button className="btn btn--primary" onClick={onRefresh} type="button">↻ {t("services.refresh")}</button>
              <button className="btn" onClick={() => go(supportUrl)} type="button">🛟 {t("services.support")}</button>
            </div>
          )}

          {connectOpen && canConnect && !assistantMode && connectors.flexEasy &&
            !s.parent && s.serviceId === 51 && s.category === "remnawave" &&
            mobileKey?.serviceId === 50 && mobileKey.parent === s.userServiceId &&
            mobileKey.category === "remnawave-wl" && mobileKey.status === "active" && (
              <details className="easy-flex-option">
                <summary>{t("services.easy.title")}</summary>
                <EasyConnect embedded key={"flex-easy-" + s.userServiceId} usi={s.userServiceId} mobileUsi={mobileKey.userServiceId} t={t} />
              </details>
          )}
          {connectOpen && canConnect && (isEasy
            ? <EasyConnect key={"easy-" + s.userServiceId} usi={s.userServiceId} mobileUsi={mobileKey!.userServiceId} t={t} />
            : <ConnectInline kind={kind} service={s} mobileKey={mobileKey} onDone={onRefresh} t={t} />)}

          {!isChild && canDeleteStatus(s.status) && (
            <button className="btn btn--danger" onClick={() => onAskDelete(s)} type="button" style={{ width: "100%" }}>
              🗑️ {t("services.delete.button")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── ServiceCard — основная карточка, может содержать WL ───────────────── */

function ServiceCard({ main, children, expandedId, connectOpenId, onToggle, onToggleConnect, onRefresh, onAskDelete, onAskStop, onAskRename, t }: {
  main: ApiServiceItem; children: ApiServiceItem[];
  expandedId: number | null; connectOpenId: number | null;
  onToggle: (id: number) => void; onToggleConnect: (id: number) => void; onRefresh: () => void;
  onAskDelete: (s: ApiServiceItem) => void; onAskStop: (s: ApiServiceItem) => void;
  onAskRename: (s: ApiServiceItem) => void; t: T;
}) {
  const tint = statusTint(main.status);
  const mobileKey = main.category === "remnawave" ? children.find((child) => isFlexPlus(child.category) && child.status !== "removed") ?? null : null;
  const visibleChildren = children.filter((child) => flexPrimaryService(child, [main, ...children]) === child);

  const pulseAnim =
    main.status === "blocked" || main.status === "error"
      ? "svc-danger-pulse 1.8s ease-in-out infinite"
      : main.status === "not_paid"
        ? "svc-warn-pulse 2.2s ease-in-out infinite"
        : undefined;

  return (
    <div className={`svc-card svc-card--${main.status}`} style={{
      borderRadius: 12,
      background: tint.bg,
      border: `.5px solid ${tint.border}`,
      overflow: "hidden",
      animation: pulseAnim,
      "--svc-stripe": tint.stripe,
    } as React.CSSProperties}>
      {/* Основная услуга */}
      <ServiceRow
        s={main}
        expanded={expandedId === main.userServiceId}
        connectOpen={connectOpenId === main.userServiceId}
        onToggle={() => onToggle(main.userServiceId)}
        onToggleConnect={() => onToggleConnect(main.userServiceId)}
        onRefresh={onRefresh}
        onAskDelete={onAskDelete}
        onAskStop={onAskStop}
        onAskRename={onAskRename}
        mobileKey={mobileKey}
        t={t}
      />

      {/* WL дочерние ключи */}
      {visibleChildren.map((child) => (
        <React.Fragment key={child.userServiceId}>
          {/* Разделитель с меткой */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 12px", margin: "2px 0" }}>
            <div style={{ flex: 1, height: ".5px", background: "rgba(96,165,250,.20)" }} />
            <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 9, fontWeight: 800, color: "rgba(96,165,250,.65)", textTransform: "uppercase", letterSpacing: ".08em" }}>
              <span>🔁</span>
              <span>{isFlexPlus(child.category) ? t("services.flex_plus.separator") : t("services.wl.separator")}</span>
            </div>
            <div style={{ flex: 1, height: ".5px", background: "rgba(96,165,250,.20)" }} />
          </div>

          {/* Дочерняя карточка */}
          <div style={{ background: "rgba(96,165,250,.04)" }}>
            <ServiceRow
              s={child}
              isChild
              expanded={expandedId === child.userServiceId}
              connectOpen={connectOpenId === child.userServiceId}
              onToggle={() => onToggle(child.userServiceId)}
              onToggleConnect={() => onToggleConnect(child.userServiceId)}
              onRefresh={onRefresh}
              onAskDelete={onAskDelete}
              onAskStop={onAskStop}
              onAskRename={onAskRename}
              t={t}
            />
          </div>
        </React.Fragment>
      ))}
    </div>
  );
}

/* ─── Groups state ───────────────────────────────────────────────────────── */

const STORAGE_KEY = "services.groups.v1";

function readGroupsState(): Record<ServiceKind, boolean> | null {
  try {
    const obj = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!obj || typeof obj !== "object") return null;
    const pick = (k: ServiceKind, def: boolean) => typeof obj[k] === "boolean" ? obj[k] : def;
    return { amneziawg: pick("amneziawg", false), marzban: pick("marzban", true), flex: pick("flex", true), marzban_router: pick("marzban_router", false), unknown: pick("unknown", false) };
  } catch { return null; }
}

function saveGroupsState(v: Record<ServiceKind, boolean>) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)); } catch { /* ignore */ }
}

/* ─── Services page ──────────────────────────────────────────────────────── */

export function Services() {
  const connectors = useConnectors();
  const { t } = useI18n();
  const { me } = useMe();
  const location = useLocation();
  const navigate = useNavigate();

  const [loading,  setLoading]  = useState(true);
  const [showInitialLoading, setShowInitialLoading] = useState(false);
  const [error,    setError]    = useState<unknown>(null);
  const [items,    setItems]    = useState<ApiServiceItem[]>([]);
  const visibleItems = useMemo(() => visibleFlexServices(items), [items]);

  const [expandedId,    setExpandedId]    = useState<number | null>(null);
  const [connectOpenId, setConnectOpenId] = useState<number | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ApiServiceItem | null>(null);
  const [deleteBusy,   setDeleteBusy]   = useState(false);
  const [deleteError,  setDeleteError]  = useState<unknown>(null);

  const [stopTarget, setStopTarget] = useState<ApiServiceItem | null>(null);
  const [stopBusy,   setStopBusy]   = useState(false);
  const [stopError,  setStopError]  = useState<unknown>(null);

  const [renameTarget, setRenameTarget] = useState<ApiServiceItem | null>(null);
  const [renameText,   setRenameText]   = useState("");
  const [renameBusy,   setRenameBusy]   = useState(false);
  const [renameError,  setRenameError]  = useState(false);

  const [openGroups, setOpenGroups] = useState<Record<ServiceKind, boolean>>(
    () => readGroupsState() ?? { amneziawg: false, marzban: true, flex: true, marzban_router: false, unknown: false }
  );

  const [paySuccessOpen, setPaySuccessOpen] = useState<boolean>(() => {
    try { return new URLSearchParams(window.location.search).get("payment") === "success"; }
    catch { return false; }
  });

  useEffect(() => {
    const sp = new URLSearchParams(location.search);
    if (sp.get("payment") === "success") {
      sp.delete("payment");
      const next = sp.toString();
      navigate(location.pathname + (next ? `?${next}` : ""), { replace: true });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { saveGroupsState(openGroups); }, [openGroups]);

  useEffect(() => {
    if (!loading) {
      setShowInitialLoading(false);
      return;
    }
    const id = window.setTimeout(() => setShowInitialLoading(true), 220);
    return () => window.clearTimeout(id);
  }, [loading]);

  const prevStatusesRef = useRef<Map<number, UiStatus> | null>(null);
  const statusInitRef   = useRef(false);
  const focusedUsiRef   = useRef<number | null>(null);
  const activeGroupsPreparedRef = useRef(false);

  async function load(opts?: { silent?: boolean; toastOnSuccess?: boolean }) {
    const silent         = !!opts?.silent;
    const toastOnSuccess = !!opts?.toastOnSuccess;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const r = await apiFetch("/services", { method: "GET" }) as ApiServicesResponse;
      setItems(r.items || []);
      if (toastOnSuccess) toast.info(t("services.toast.updated"), { description: getMood("service_status_updated") ?? t("services.toast.updated_desc") });
    } catch (e) {
      setError(e);
      if (!silent) toastApiError(e, { title: t("services.toast.refresh_failed") });
    } finally { if (!silent) setLoading(false); }
  }

  async function onConfirmStop() {
    if (!stopTarget || stopBusy) return;
    setStopBusy(true); setStopError(null);
    try {
      await apiFetch(`/services/${encodeURIComponent(String(stopTarget.userServiceId))}/stop`, { method: "POST" });
      setStopTarget(null);
      toast.success(t("services.toast.blocked"), { description: getMood("service_blocked") ?? t("services.toast.blocked_pause_desc") });
      await load({ silent: true });
    } catch (e) { setStopError(e); toastApiError(e, { title: t("services.toast.block_failed") }); }
    finally { setStopBusy(false); }
  }

  async function onConfirmRename() {
    if (!renameTarget || renameBusy) return;
    setRenameBusy(true); setRenameError(false);
    const usi = renameTarget.userServiceId;
    try {
      const r = await apiFetch(`/services/${encodeURIComponent(String(usi))}/name`, {
        method: "PUT", body: { displayName: renameText },
      }) as { displayName: string | null };
      setItems((cur) => cur.map((x) => x.userServiceId === usi ? { ...x, displayName: r.displayName } : x));
      setRenameTarget(null);
      toast.success(t("services.rename.saved"));
    } catch { setRenameError(true); }
    finally { setRenameBusy(false); }
  }

  async function onConfirmDelete() {
    if (!deleteTarget || deleteBusy) return;
    setDeleteBusy(true); setDeleteError(null);
    const usi = deleteTarget.userServiceId;
    try {
      await apiFetch(`/services/${encodeURIComponent(String(usi))}`, { method: "DELETE" });
      setDeleteTarget(null);
      setExpandedId((cur) => cur === usi ? null : cur);
      setConnectOpenId((cur) => cur === usi ? null : cur);
      toast.success(getMood("service_removed") ?? t("services.toast.deleted"), { description: t("services.toast.deleted_desc") });
      await load({ silent: true });
    } catch (e) { setDeleteError(e); toastApiError(e, { title: t("services.toast.delete_failed") }); }
    finally { setDeleteBusy(false); }
  }

  useEffect(() => { void load({ silent: false }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (loading || activeGroupsPreparedRef.current || !items.length) return;
    const activeKinds = new Set(
      items.filter((item) => item.status === "active").map((item) => detectKind(item.category))
    );
    activeGroupsPreparedRef.current = true;
    if (!activeKinds.size) return;
    setOpenGroups((current) => {
      const next = { ...current };
      activeKinds.forEach((kind) => { next[kind] = true; });
      return next;
    });
  }, [items, loading]);

  useEffect(() => {
    if (loading || !items.length || !me) return;
    const sp = new URLSearchParams(location.search);
    let target = Number(sp.get("usi") || "0");
    if (!Number.isFinite(target) || target <= 0) return;
    if (focusedUsiRef.current === target) return;

    let item = items.find((x) => x.userServiceId === target) ?? null;
    if (!item) return;

    focusedUsiRef.current = target;
    // Links to a bundled key always open its main service.
    item = flexPrimaryService(item, items);
    target = item.userServiceId;
    setOpenGroups((cur) => ({ ...cur, [detectKind(item.category)]: true }));
    setExpandedId(target);
    if (sp.get("connect") === "1" && item.status === "active") setConnectOpenId(target);

    window.setTimeout(() => {
      const serviceRow = document.querySelector<HTMLElement>(`[data-usi="${target}"]`);
      const assistantStep = sp.get("assistant") === "1"
        ? serviceRow?.querySelector<HTMLElement>(".cm__focusStep--active")
        : null;
      const assistantConnector = sp.get("assistant") === "1"
        ? serviceRow?.querySelector<HTMLElement>(".assistant-connect-target")
        : null;
      (assistantStep ?? assistantConnector ?? serviceRow)?.scrollIntoView({
        behavior: "smooth",
        block: assistantStep ? "center" : "start",
      });
    }, 120);
  }, [items, loading, location.search, me]);

  useEffect(() => {
    const cur = new Map<number, UiStatus>();
    for (const it of items) cur.set(it.userServiceId, normStatus(it.status));
    if (!statusInitRef.current) { prevStatusesRef.current = cur; statusInitRef.current = true; return; }
    const prev = prevStatusesRef.current || new Map<number, UiStatus>();
    for (const it of items) {
      const before = prev.get(it.userServiceId); const after = cur.get(it.userServiceId);
      if (!before || !after || before === after) continue;
      const title = serviceName(it) || `${t("services.item")} #${it.userServiceId}`;
      if (after === "blocked") toast.error(title, { description: getMood("service_blocked") ?? t("services.toast.service_blocked") });
      else if (after === "not_paid") toast.info(title, { description: t("services.toast.service_not_paid_long") });
      else if (after === "active" && ["pending","not_paid","blocked","init"].includes(before)) toast.success(title, { description: getMood("service_activated") ?? t("services.toast.service_active_desc") });
      else if (after === "removed") toast.success(title, { description: getMood("service_removed") ?? t("services.toast.service_removed") });
    }
    prevStatusesRef.current = cur;
  }, [items, t]);

  /* ── Группировка: по kind, внутри — основные + WL привязаны по parent ── */
  const groups = useMemo(() => {
    const byKind: Record<ServiceKind, { main: ApiServiceItem; children: ApiServiceItem[] }[]> = {
      amneziawg: [], marzban: [], flex: [], marzban_router: [], unknown: [],
    };

    // Разделяем на основные (parent=null/undefined) и дочерние WL (parent — число)
    const serviceIds = new Set(items.map((item) => item.userServiceId));
    const mainItems = items.filter(x => !x.parent || !serviceIds.has(x.parent));
    const wlItems   = items.filter(x => x.parent && serviceIds.has(x.parent));

    // Индекс WL по parent userServiceId
    const wlByParent = new Map<number, ApiServiceItem[]>();
    for (const wl of wlItems) {
      if (wl.parent == null) continue;
      const arr = wlByParent.get(wl.parent) ?? [];
      arr.push(wl);
      wlByParent.set(wl.parent, arr);
    }

    // Сортировка основных
    const sortFn = (a: ApiServiceItem, b: ApiServiceItem) => {
      const d = statusSortWeight(a.status) - statusSortWeight(b.status);
      return d !== 0 ? d : a.userServiceId - b.userServiceId;
    };

    mainItems.sort(sortFn);

    for (const main of mainItems) {
      const kind     = detectKind(main.category);
      const children = (wlByParent.get(main.userServiceId) ?? []).sort(sortFn);
      byKind[kind].push({ main, children });
    }

    return byKind;
  }, [items]);

  const toggleGroup = (kind: ServiceKind) => setOpenGroups((cur) => ({ ...cur, [kind]: !cur[kind] }));

  const handleToggle = (id: number) => {
    setExpandedId((cur) => cur === id ? null : id);
    setConnectOpenId((cur) => cur === id ? null : cur);
  };
  const handleToggleConnect = (id: number) => {
    setExpandedId(id);
    setConnectOpenId((cur) => cur === id ? null : id);
  };

  /* ── Loading ── */
  if (loading) {
    return (
      <section className="section services-page services-page--preload" aria-busy="true">
        {showInitialLoading && (
          <div className="services-loading-inline" aria-live="polite">
            <div className="services-loading-inline__title">{t("services.title")}</div>
            <div className="services-loading-inline__text">{t("services.loading")}</div>
            <div className="app-loader__skeleton app-loader__skeleton--services" aria-hidden="true">
              <div className="skeleton app-loader__skeletonLine" />
              <div className="skeleton app-loader__skeletonService" />
              <div className="skeleton app-loader__skeletonService" />
            </div>
          </div>
        )}
      </section>
    );
  }


  /* ── Error ── */
  if (error) {
    return (
      <div className="section">
        <div className="card"><div className="card__body">
          <h1 className="h1">{t("services.title")}</h1>
          <p className="p">{normalizeError(error).description ?? t("services.error.text")}</p>
          <div className="actions actions--1" style={{ marginTop: 12 }}>
            <button className="btn btn--primary" onClick={() => void load({ silent: false })} type="button">{t("services.retry")}</button>
          </div>
        </div></div>
      </div>
    );
  }

  const hasServices    = visibleItems.length > 0;
  const attnCount      = visibleItems.filter((x) => x.status === "blocked" || x.status === "not_paid").length;
  const activeCount    = visibleItems.filter((x) => x.status === "active").length;
  const hasActiveServices = activeCount > 0;
  const stopErrText    = stopError   ? normalizeError(stopError).description   : null;
  const deleteErrText  = deleteError ? normalizeError(deleteError).description : null;

  /* ── Render ── */
  return (
    <ConnectorContext.Provider value={connectors}>
    <div className={`section services-page${hasServices ? " services-page--has-services" : ""}`}>

      <ReturnBonusCard />
      <PaymentSuccessModal open={paySuccessOpen} onClose={() => setPaySuccessOpen(false)} />

      {/* ── Главный следующий шаг ── */}
      {hasServices ? (
        <section className={`card services-focus-panel${hasActiveServices ? "" : " services-focus-panel--attention"}`} aria-labelledby="services-focus-title">
          <div className="card__body services-focus">
            <div>
              <div className="services-focus__meta">
                <span className="services-focus__eyebrow">
                  {hasActiveServices
                    ? t("services.focus.active").replace("{count}", String(activeCount))
                    : t("services.focus.attention")}
                </span>
                {attnCount > 0 && (
                  <span className="services-focus__notice">{t("services.meta.attention")}: <b>{attnCount}</b></span>
                )}
              </div>
              <h1 className="services-focus__title" id="services-focus-title">
                {hasActiveServices ? t("services.focus.connect_title") : t("services.focus.check_title")}
              </h1>
              <p className="services-focus__text">
                {hasActiveServices ? t("services.focus.connect_text") : t("services.focus.check_text")}
              </p>
            </div>
            <button className="btn services-focus__refresh" onClick={() => void load({ silent: false, toastOnSuccess: true })} type="button" aria-label={t("services.refresh")}>
              <span aria-hidden="true">↻</span>
            </button>
          </div>
        </section>
      ) : (
        <div className="card services-summary-card">
          <div className="card__body">
            <div className="services-top__title">{t("services.title")}</div>
            <div className="services-top__sub">{t("services.sub")}</div>
          </div>
        </div>
      )}

      {/* ── Empty state ── */}
      {!hasServices && (
        <div className="section">
          <div className="card services-empty">
            <div className="card__body">
              <div className="services-empty__eyebrow">{t("services.empty.eyebrow")}</div>
              <div className="services-empty__title">{t("services.empty.title")}</div>
              <p className="services-empty__text">{t("services.empty.text")}</p>

              <div className="services-empty__actions">
                <button className="btn btn--primary services-empty__cta" onClick={() => go("/services/order")} type="button">
                  {t("services.empty.cta")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {shouldOfferConnectionAssistant(visibleItems) && new URLSearchParams(location.search).get("assistant") !== "1" && (
        <div className="card" style={{ marginTop: 12, marginBottom: 12 }}>
          <div className="card__body">
            <h2 className="h1">{t("services.assistant.title")}</h2>
            <p className="p">{t("services.assistant.text")}</p>
            <button className="btn" type="button" style={{ marginTop: 12, width: "100%", whiteSpace: "normal", overflowWrap: "anywhere" }} onClick={() => go("/assistant")}>
              {t("services.assistant.open")}
            </button>
          </div>
        </div>
      )}

      {/* ── Группы услуг ── */}
      {hasServices && (["flex", "marzban", "marzban_router", "amneziawg", "unknown"] as ServiceKind[]).map((kind) => {
        const arr = groups[kind];
        if (!arr?.length) return null;
        const open = !!openGroups[kind];
        const icon = kindIcon(kind);
        const total = arr.reduce((acc, g) => acc + visibleFlexServices([g.main, ...g.children]).length, 0);

        return (
          <div className="section services-group" key={kind}>
            <div className="card services-group__card">
              <div className="card__body">
                <button type="button" className="services-cat__head services-cat__head--toggle" onClick={() => toggleGroup(kind)} aria-expanded={open}>
                  <div className="services-cat__headLeft">
                    <div className="services-cat__titleRow">
                      <span style={{ fontSize: 18, lineHeight: 1 }}>{icon}</span>
                      <div className="services-cat__title">{kindTitle(kind, t)}</div>
                      <span className="services-cat__chev" aria-hidden>{open ? "▲" : "▼"}</span>
                    </div>
                  </div>
                  <span className="badge" style={{ flexShrink: 0 }}>{total}</span>
                </button>
                <ServiceNote>{kindDescr(kind, t)}</ServiceNote>

                {open && (
                  <div className="services-group__list" style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                    {arr.map(({ main, children }) => (
                      <ServiceCard
                        key={main.userServiceId}
                        main={main}
                        children={children}
                        expandedId={expandedId}
                        connectOpenId={connectOpenId}
                        onToggle={handleToggle}
                        onToggleConnect={handleToggleConnect}
                        onRefresh={() => void load({ silent: false })}
                        onAskDelete={(svc) => { setDeleteError(null); setDeleteTarget(svc); }}
                        onAskStop={(svc) => { setStopError(null); setStopTarget(svc); }}
                        onAskRename={(svc) => { setRenameError(false); setRenameText(svc.displayName ?? ""); setRenameTarget(svc); }}
                        t={t}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {hasServices && (
        <div className="services-more">
          <button className="btn btn--primary" onClick={() => go("/services/order")} type="button">
            + {t("services.cta.add_more")}
          </button>
        </div>
      )}

      {/* ── Rename modal ── */}
      <Modal
        title={t("services.rename.title")}
        open={!!renameTarget} loading={renameBusy} error={renameError ? t("services.rename.failed") : null}
        onClose={() => { if (!renameBusy) setRenameTarget(null); }}
        onConfirm={onConfirmRename} confirmText={t("services.rename.save")}
        cancelText={t("services.cancel")} closeLabel={t("services.close")}>
        {renameTarget && (
          <form onSubmit={(e) => { e.preventDefault(); void onConfirmRename(); }}>
            <label className="p" htmlFor="service-name" style={{ display: "block", marginBottom: 8 }}>
              {t("services.rename.hint").replace("{title}", renameTarget.title)}
            </label>
            <input id="service-name" className="input" autoFocus autoComplete="off" maxLength={NAME_MAX}
              value={renameText} placeholder={renameTarget.title} readOnly={renameBusy}
              onChange={(e) => setRenameText(e.target.value)} />
          </form>
        )}
      </Modal>

      {/* ── Stop modal ── */}
      {hasActiveServices && !paySuccessOpen && new URLSearchParams(location.search).get("assistant") !== "1" && <PasswordReminder />}

      <Modal
        title={stopTarget ? t("services.modal.stop.title_named").replace("{title}", serviceName(stopTarget)) : t("services.modal.stop.title")}
        open={!!stopTarget} loading={stopBusy} error={stopErrText} confirmClassName="btn btn--danger"
        onClose={() => { if (!stopBusy) { setStopTarget(null); setStopError(null); } }}
        onConfirm={onConfirmStop} confirmText={t("services.stop.button")}
        cancelText={t("services.cancel")} footerHint={t("services.modal.footer_hint")} closeLabel={t("services.close")}>
        {stopTarget && (
          <>
            <p className="p"><b>{t("services.modal.stop.what_happens")}</b></p>
            <p className="p">{t("services.modal.stop.text").replace("{title}", serviceName(stopTarget))}</p>
            <div className="pre" style={{ borderColor: "rgba(245,158,11,.28)", marginTop: 10 }}>
              <div>⚠️ {t("services.modal.stop.warn1")}</div>
              <div>{t("services.modal.stop.warn2")}</div>
            </div>
            <div className="pre" style={{ marginTop: 8 }}>
              <div>{t("services.modal.status")}: <b>{statusLabel(stopTarget.status, t)}</b></div>
              <div>{t("services.modal.type")}: <b>{kindTitle(detectKind(stopTarget.category), t)}</b></div>
              <div>{t("services.modal.plan")}: <b>{fmtMoney(stopTarget.price, stopTarget.currency)}</b> / {stopTarget.periodMonths || 1}{t("services.month_short")}</div>
              {stopTarget.expireAt && <div>{t("services.modal.until")}: <b>{fmtDate(stopTarget.expireAt)}</b></div>}
            </div>
          </>
        )}
      </Modal>

      {/* ── Delete modal ── */}
      <Modal
        title={deleteTarget ? t("services.modal.delete.title_named").replace("{title}", serviceName(deleteTarget)) : t("services.modal.delete.title")}
        open={!!deleteTarget} loading={deleteBusy} error={deleteErrText} confirmClassName="btn btn--danger"
        onClose={() => { if (!deleteBusy) { setDeleteTarget(null); setDeleteError(null); } }}
        onConfirm={onConfirmDelete} confirmText={t("services.delete.confirm")}
        cancelText={t("services.cancel")} footerHint={t("services.modal.footer_hint")} closeLabel={t("services.close")}>
        {deleteTarget && (
          <>
            <p className="p"><b>{t("services.modal.delete.confirm_title")}</b></p>
            <p className="p">{deleteConfirmText(deleteTarget, t)}</p>
            <div className="pre" style={{ marginTop: 8 }}>
              <div>{t("services.modal.status")}: <b>{statusLabel(deleteTarget.status, t)}</b></div>
              <div>{t("services.modal.type")}: <b>{kindTitle(detectKind(deleteTarget.category), t)}</b></div>
              <div>{t("services.modal.plan")}: <b>{fmtMoney(deleteTarget.price, deleteTarget.currency)}</b> / {deleteTarget.periodMonths || 1}{t("services.month_short")}</div>
              {deleteTarget.expireAt && <div>{t("services.modal.until")}: <b>{fmtDate(deleteTarget.expireAt)}</b></div>}
            </div>
          </>
        )}
      </Modal>

    </div>
    </ConnectorContext.Provider>
  );
}
