import { createContext, useEffect, useState } from "react";
import { apiFetch } from "./api/client";
import { useI18n } from "./i18n";

export type Tip = { enabled: boolean; icon: string; ru: string; en: string };
type PublicSettings = { easyEnabled: boolean; flex: Tip | null; easy: Tip | null; flexEasy: boolean };
const empty: PublicSettings = { easyEnabled: false, flex: null, easy: null, flexEasy: false };
export const ConnectorContext = createContext(empty);

export function useConnectors() {
  const [settings, set] = useState(empty);
  useEffect(() => {
    let controller: AbortController | undefined;
    function load() {
      controller?.abort();
      const { signal } = controller = new AbortController();
      void apiFetch<PublicSettings>("/connectors", { signal })
        .then(s => { if (!signal.aborted) set(s); })
        .catch(() => { if (!signal.aborted) set(empty); });
    }
    load();
    window.addEventListener("focus", load);
    window.addEventListener("connectors-updated", load);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", load);
      window.removeEventListener("connectors-updated", load);
    };
  }, []);
  return settings;
}

export function ConnectorTip({ tip }: { tip: Tip | null }) {
  const { lang } = useI18n();
  if (!tip?.enabled) return null;
  return <div className="svc-row__plusHint">
    <span className="svc-row__plusHintIcon" aria-hidden="true">{tip.icon}</span>
    <p style={{ overflowWrap: "anywhere", minWidth: 0 }}>{lang === "en" && tip.en || tip.ru}</p>
  </div>;
}
