import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api/client";
import { useI18n } from "../i18n";
import telegramIcon from "../../assets/brand-icons/telegram.svg";

type Challenge = { id: string; secret: string; nonce: string; clientId: string; expiresAt: number };
type LoginSdk = { auth: (options: { client_id: number; nonce: string; scope: string[] }, callback: (value: { id_token?: string; error?: string }) => void) => void };
let scriptPromise: Promise<void> | null = null;
let modernSdk: LoginSdk | undefined;
function sdk(): LoginSdk | undefined { return modernSdk; }
function loadSdk() {
  if (sdk()) return Promise.resolve();
  if (!scriptPromise) scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script"); script.src = "https://oauth.telegram.org/js/telegram-login.js?6"; script.async = true;
    const timer = setTimeout(() => { script.remove(); scriptPromise = null; reject(new Error("sdk_timeout")); }, 10000);
    script.onload = () => { clearTimeout(timer); modernSdk = (window as any).Telegram?.Login; if (sdk()) resolve(); else { scriptPromise = null; reject(new Error("sdk_missing")); } };
    script.onerror = () => { clearTimeout(timer); script.remove(); scriptPromise = null; reject(new Error("sdk_failed")); };
    document.head.appendChild(script);
  });
  return scriptPromise;
}
export function useTelegramOidc() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => { let stopped = false; void apiFetch<{ enabled: boolean }>("/auth/telegram_oidc/config")
    .then(value => { if (!stopped) setEnabled(value.enabled === true); }).catch(() => {}); return () => { stopped = true; }; }, []);
  return enabled;
}
export function TelegramLoginButton({ mode, metadata, onComplete, disabled = false }: {
  mode: "login" | "register" | "bind"; metadata?: () => Promise<Record<string, unknown>>;
  onComplete: (value: any) => Promise<unknown>; disabled?: boolean;
}) {
  const { t } = useI18n();
  const [challenge, setChallenge] = useState<Challenge | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const alive = useRef(true), inFlight = useRef(false);
  const epoch = useRef(0);
  const metadataRef = useRef(metadata); metadataRef.current = metadata;
  async function prepare(resetError = true) {
    const generation = ++epoch.current;
    if (resetError) setError(false); setChallenge(null);
    try {
      const [, value] = await Promise.all([loadSdk(), (async () => apiFetch<Challenge>("/auth/telegram_oidc/begin", { method: "POST", body: { ...(await metadataRef.current?.()), mode } }))()]);
      if (alive.current && epoch.current === generation) setChallenge(value);
    } catch { if (alive.current && epoch.current === generation) setError(true); }
  }
  useEffect(() => { alive.current = true; void prepare(); return () => { alive.current = false; epoch.current++; inFlight.current = false; }; }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  function open() {
    if (inFlight.current || !challenge || !sdk()) return;
    if (Date.now() >= challenge.expiresAt) { void prepare(); return; }
    inFlight.current = true; setBusy(true); setError(false);
    const generation = epoch.current; let handled = false;
    // Keep popup opening synchronous with the user gesture, including on iOS.
    try { sdk()!.auth({ client_id: Number(challenge.clientId), nonce: challenge.nonce, scope: ["profile", "write"] }, value => {
      if (!alive.current || !inFlight.current || handled || epoch.current !== generation) return;
      handled = true;
      void (async () => {
        try {
          if (!value.id_token) { if (value.error !== "popup_closed") setError(true); return; }
          const response = await apiFetch("/auth/telegram_oidc/complete", { method: "POST", body: { id: challenge.id, secret: challenge.secret, id_token: value.id_token } });
          await onComplete(response);
        } catch { if (alive.current) setError(true); }
        finally { inFlight.current = false; if (alive.current) { setBusy(false); void prepare(false); } }
      })();
    }); } catch { inFlight.current = false; setBusy(false); setError(true); }
  }
  return <div className="telegram-login-modern">
    <button type="button" className="btn loginRegisterChoice__btn loginAuthMethodButton" style={{ width: "100%", marginTop: 10 }} disabled={disabled || busy || (!challenge && !error)} onClick={() => error && !challenge ? void prepare() : open()}>
      <img src={telegramIcon} className="loginAuthMethodButton__icon" alt="" aria-hidden="true" />
      <span>{t(error && !challenge ? "telegramOidc.retry" : busy || !challenge ? "telegramOidc.loading" : "telegramOidc.continue")}</span>
    </button>
    <div style={{ fontSize: 12, opacity: .65, marginTop: 8, textAlign: "center", lineHeight: 1.45 }}>{t("telegramOidc.hint")}</div>
    {error && <p role="alert" style={{ color: "#f2b2b2", fontSize: 12 }}>{t("telegramOidc.error")}</p>}
  </div>;
}
