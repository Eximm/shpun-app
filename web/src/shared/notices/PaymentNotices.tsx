import { useEffect, useState, type CSSProperties } from "react";
import { apiFetch } from "../api/client";
import { useI18n } from "../i18n";
import { safeNoticeAction, type NoticeContent, type NoticePlacement } from "./paymentNoticeModel";
import "./paymentNotices.css";

export function NoticeDisclosure({ notice, preview = false }: { notice: NoticeContent; preview?: boolean }) {
  const accent = /^#[0-9a-f]{6}$/i.test(notice.accent) ? notice.accent : "#8ed6ff";
  const external = notice.action?.url.startsWith("https:");
  const style = { "--notice-accent": accent, "--notice-border": `${accent}45`, "--notice-fill": notice.tinted ? `${accent}12` : "transparent" } as CSSProperties;
  return <details className="payment-notice" style={style} open={notice.expanded}>
    <summary>
      {notice.icon && <span className="payment-notice__icon" aria-hidden="true">{notice.icon}</span>}
      <span className="payment-notice__title">{notice.title}</span>
      <span className="payment-notice__chevron" aria-hidden="true">⌄</span>
    </summary>
    <div className="payment-notice__content">
      <p>{notice.body}</p>
      {notice.action && safeNoticeAction(notice.action.url) && <a className="payment-notice__action" href={notice.action.url}
        target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined}
        onClick={preview ? event => event.preventDefault() : undefined}>{notice.action.label}</a>}
    </div>
  </details>;
}

export function usePaymentNotices() {
  const { lang } = useI18n();
  const [items, setItems] = useState<NoticeContent[]>([]);
  useEffect(() => {
    let active = true, controller: AbortController | null = null;
    const refresh = () => {
      if (document.hidden) return;
      controller?.abort(); controller = new AbortController();
      const current = controller;
      void apiFetch<{ items: NoticeContent[] }>(`/payment-notices?locale=${lang}`, { signal: current.signal })
        .then(result => { if (active && !current.signal.aborted) setItems(Array.isArray(result.items) ? result.items : []); })
        .catch(() => { if (active && !current.signal.aborted) setItems([]); });
    };
    refresh();
    const timer = window.setInterval(refresh, 45000);
    window.addEventListener("focus", refresh); window.addEventListener("payment-notices-updated", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { active = false; controller?.abort(); clearInterval(timer);
      window.removeEventListener("focus", refresh); window.removeEventListener("payment-notices-updated", refresh);
      document.removeEventListener("visibilitychange", refresh); };
  }, [lang]);
  return items;
}

export function PaymentNotices({ items, placement }: { items: NoticeContent[]; placement: NoticePlacement }) {
  const visible = items.filter(item => item.placement === placement);
  if (!visible.length) return null;
  return <div className="payment-notices" data-notice-placement={placement}>
    {visible.map(item => <NoticeDisclosure key={`${item.id}:${item.version}`} notice={item} />)}
  </div>;
}
