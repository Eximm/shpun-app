// web/src/app/auth/AuthGate.tsx

import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMe, refetchMe } from "./useMe";
import { resetAuthenticatedClientState } from "./authState";
import { FirstLoginOnboardingModal } from "./FirstLoginOnboardingModal";
import { BonusOpportunityModal, type BonusOpportunity } from "./BonusOpportunityModal";
import { useOnboardingPromptSlot } from "../../shared/onboardingPromptCoordinator";
import {
  enablePushByUserGesture,
  ensurePushSubscribed,
  getPushState,
  isPushSupported,
  type PushState,
} from "../notifications/push";
import { toast } from "../../shared/ui/toast";
import { apiFetch } from "../../shared/api/client";
import { useI18n } from "../../shared/i18n";
import { isTelegramMiniAppEnv } from "../../shared/telegram/sdk";
import { hasSeenOnboardingPrompt, markOnboardingPromptSeen } from "../../shared/onboardingPromptSession";
import {
  captureReferralFromLocation,
  parseReferralFromSearch,
  readPendingPartnerId,
  readPendingReferralAlias,
} from "../../shared/referrals/capture";

const AUTH_PENDING_KEY = "auth:pending";
const AUTH_PENDING_AT_KEY = "auth:pending_at";
const AUTH_SESSION_ID_PREFIX = "auth.session.id:u:";
const AUTH_EVER_KEY = "auth:ever_succeeded";
const ONBOARDING_DISMISSED_PREFIX = "onboarding.dismissed:";
const BONUS_OFFER_DISMISSED_PREFIX = "bonus-offer.dismissed:";

function bonusOfferDismissedKey(userId: number, authSessionId: string, offerId: string): string {
  return `${BONUS_OFFER_DISMISSED_PREFIX}${userId}:${authSessionId || "current"}:${offerId}`;
}

function bonusFlowHandled(userId: number, authSessionId: string): boolean {
  try { return sessionStorage.getItem(bonusOfferDismissedKey(userId, authSessionId, "handled")) === "1"; }
  catch { return false; }
}

function readBonusOfferDismissed(userId: number, authSessionId: string, offerId: string): boolean {
  try {
    return bonusFlowHandled(userId, authSessionId) || sessionStorage.getItem(bonusOfferDismissedKey(userId, authSessionId, offerId)) === "1";
  } catch {
    return false;
  }
}

function writeBonusOfferDismissed(userId: number, authSessionId: string, offerId: string) {
  try {
    sessionStorage.setItem(bonusOfferDismissedKey(userId, authSessionId, offerId), "1");
    sessionStorage.setItem(bonusOfferDismissedKey(userId, authSessionId, "handled"), "1");
  } catch {
    // ignore
  }
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function hasEverSucceededAuth(): boolean {
  try {
    return localStorage.getItem(AUTH_EVER_KEY) === "1";
  } catch {
    return false;
  }
}

function hasFreshAuthPending(): boolean {
  try {
    const provider = String(sessionStorage.getItem(AUTH_PENDING_KEY) || "").trim();
    const ts = Number(sessionStorage.getItem(AUTH_PENDING_AT_KEY) || "0");
    if (!provider) return false;
    if (!ts) return true;
    return Date.now() - ts <= 15_000;
  } catch {
    return false;
  }
}

function clearAuthPending() {
  try {
    sessionStorage.removeItem(AUTH_PENDING_KEY);
    sessionStorage.removeItem(AUTH_PENDING_AT_KEY);
  } catch {
    // ignore
  }
}

function authSessionIdKey(uid: number) {
  return `${AUTH_SESSION_ID_PREFIX}${uid}`;
}

function readAuthSessionId(uid: number): string {
  if (!uid) return "";
  try {
    return String(localStorage.getItem(authSessionIdKey(uid)) || "");
  } catch {
    return "";
  }
}

function writeAuthSessionId(uid: number, value: string) {
  if (!uid || !value) return;
  try {
    localStorage.setItem(authSessionIdKey(uid), value);
  } catch {
    // ignore
  }
}

function ensureAuthSessionId(uid: number): string {
  if (!uid) return "";
  const existing = readAuthSessionId(uid);
  if (existing) return existing;
  const fallback = `${uid}:persisted`;
  writeAuthSessionId(uid, fallback);
  return fallback;
}

function dismissedKey(uid: number, authSessionId: string) {
  if (!uid) return "";
  return `${ONBOARDING_DISMISSED_PREFIX}u:${uid}:a:${authSessionId || "none"}`;
}

function readDismissed(uid: number, authSessionId: string): boolean {
  const key = dismissedKey(uid, authSessionId);
  if (!key) return false;
  try {
    return sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(uid: number, authSessionId: string, value: boolean) {
  const key = dismissedKey(uid, authSessionId);
  if (!key) return;
  try {
    if (value) sessionStorage.setItem(key, "1");
    else sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function isPushPromptShownThisSession(): boolean {
  return hasSeenOnboardingPrompt("push");
}

function markPushPromptShownThisSession() {
  markOnboardingPromptSeen("push");
}

function isPushActive(s: PushState): boolean {
  return (
    isPushSupported() &&
    !s.disabledByUser &&
    s.permission === "granted" &&
    s.hasSubscription
  );
}

function hasReferralContext(search: string): boolean {
  const captured = parseReferralFromSearch(search);
  return captured.partnerId > 0 || Boolean(captured.alias) ||
    readPendingPartnerId() > 0 || Boolean(readPendingReferralAlias());
}

function shouldNotifyExpiredSession(pathname: string, search: string): boolean {
  const p = String(pathname || "").trim().toLowerCase();
  if (p === "/login" || p === "/register" || p === "/set-password") return false;
  if (hasFreshAuthPending()) return false;
  if (hasReferralContext(search)) return false;
  if (!hasEverSucceededAuth()) return false;
  return true;
}

// ─── PushOnboardingModal ──────────────────────────────────────────────────────

function PushOnboardingModal({
  open,
  busy,
  permission,
  guide,
  t,
  onAccept,
  onDismiss,
}: {
  open: boolean;
  busy: boolean;
  permission: string;
  guide: boolean;
  t: (key: string) => string;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  if (!open) return null;

  const isDenied = permission === "denied";
  const showGuide = guide || isDenied;
  const title = showGuide ? t("pwa.onboarding.push.guide.title") : t("pwa.onboarding.push.title");

  const hint = showGuide
    ? (isDenied ? t("pwa.onboarding.push.denied") : t("pwa.onboarding.push.guide.text"))
    : t("pwa.onboarding.push.text");

  const primaryText = showGuide
    ? t("pwa.onboarding.button.ok")
    : t("pwa.onboarding.button.enable");

  return (
    <div
      role="dialog"
      aria-modal="true"
      onMouseDown={onDismiss}
      className="modal push-onboarding"
      style={{ zIndex: 9999 }}
    >
      <div
        className="card modal__card push-onboarding__card"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="card__body">
          <div className="onboarding-modal__head">
            <div className="onboarding-modal__icon" aria-hidden="true">
              {showGuide ? "🛠️" : "🔔"}
            </div>
            <div>
              <div className="modal__title">
                {title}
              </div>
              <p className="p onboarding-modal__text">
                {hint}
              </p>
            </div>
          </div>
          {showGuide ? (
            <div className="pre pwa-install-steps">
              {t("pwa.onboarding.push.guide.steps")}
            </div>
          ) : null}
          <div className={`actions ${showGuide ? "actions--1" : "actions--2"} modal-actions`}>
            {showGuide ? (
              <button
                className="btn btn--primary"
                type="button"
                onClick={onDismiss}
                disabled={busy}
              >
                {t("pwa.onboarding.button.ok")}
              </button>
            ) : (
              <>
                <button className="btn" type="button" onClick={onDismiss} disabled={busy}>
                  {t("pwa.onboarding.button.later")}
                </button>
                <button
                  className="btn btn--primary"
                  type="button"
                  onClick={onAccept}
                  disabled={busy}
                >
                  {busy ? "..." : primaryText}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── AuthGate ─────────────────────────────────────────────────────────────────

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { me, loading, authRequired } = useMe();
  const { t } = useI18n();
  const loc = useLocation();
  const navigate = useNavigate();

  const notifiedRef = useRef(false);
  const successShownRef = useRef(false);

  const [pushPromptOpen, setPushPromptOpen] = useState(false);
  const [pushPromptBusy, setPushPromptBusy] = useState(false);
  const [pushGuideOpen, setPushGuideOpen] = useState(false);
  const [pushState, setPushState] = useState<PushState>({
    supported: false,
    permission: "unsupported",
    hasSubscription: false,
    standalone: false,
    disabledByUser: false,
  });
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [bonusOpportunities, setBonusOpportunities] = useState<BonusOpportunity[]>([]);
  const [bonusChecked, setBonusChecked] = useState(false);
  const [bonusPromptClosed, setBonusPromptClosed] = useState(false);
  const telegramMiniApp = useMemo(() => isTelegramMiniAppEnv(), []);

  const uid = useMemo(() => {
    const n = Number((me as any)?.profile?.id ?? (me as any)?.profile?.user_id ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }, [me]);

  const currentAuthSessionId = useMemo(
    () => (uid ? ensureAuthSessionId(uid) : ""),
    [uid]
  );
  const serverAuthSessionId = String((me as any)?.authSessionId ?? currentAuthSessionId);
  const onboardingCheckedForUidRef = useRef<number>(0);

  const login = String((me as any)?.profile?.login ?? "").trim();
  const isTelegramBotLogin = login.startsWith("@");
  const emailStepDone = Boolean((me as any)?.profile?.emailStepDone);
  const passwordStepDone = Boolean((me as any)?.profile?.passwordStepDone);

  const needsFirstLoginOnboardingRaw =
    !!me && isTelegramBotLogin && (!emailStepDone || !passwordStepDone);

  const needsFirstLoginOnboarding =
    needsFirstLoginOnboardingRaw && !onboardingDismissed;
  const activeBonusOpportunity = bonusOpportunities.find(
    (offer) => !readBonusOfferDismissed(uid, serverAuthSessionId, offer.id)
  ) ?? null;
  const showBonusOpportunity = Boolean(activeBonusOpportunity) && !bonusPromptClosed;
  const assistantFlow = ["/assistant", "/payments", "/services/order"].includes(loc.pathname) || new URLSearchParams(loc.search).get("assistant") === "1";
  const profilePromptGranted = useOnboardingPromptSlot("profile", needsFirstLoginOnboarding && bonusChecked && !bonusFlowHandled(uid, serverAuthSessionId) && !showBonusOpportunity && !me?.returnBonus?.pending && !assistantFlow);
  const bonusPromptGranted = useOnboardingPromptSlot(
    "bonus_offer",
    showBonusOpportunity && !assistantFlow
  );
  const pushPromptGranted = useOnboardingPromptSlot(
    "push",
    !needsFirstLoginOnboarding && bonusChecked && !bonusFlowHandled(uid, serverAuthSessionId) && !showBonusOpportunity && !me?.returnBonus?.pending && !assistantFlow && pushPromptOpen
  );

  const authInProgress = hasFreshAuthPending();

  useEffect(() => {
    const onInstalled = () => {
      setPushPromptOpen(false);

      window.setTimeout(() => {
        if (!uid || telegramMiniApp || needsFirstLoginOnboarding) return;
        void getPushState().then((s) => {
          setPushState(s);
          if (
            s.standalone &&
            s.permission !== "granted" &&
            !isPushActive(s)
          ) {
            setPushPromptOpen(true);
          }
        }).catch(() => {});
      }, 450);
    };

    window.addEventListener("appinstalled", onInstalled);

    return () => {
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [needsFirstLoginOnboarding, telegramMiniApp, uid]);

  useEffect(() => {
    if (!authInProgress) return;

    let attempts = 0;
    const MAX_ATTEMPTS = 25;
    let cancelled = false;

    const poll = async () => {
      if (cancelled) return;
      attempts++;

      try {
        const status = await apiFetch<{
          ok: true;
          authenticated: boolean;
          user_id?: number | null;
        }>("/auth/status", { method: "GET" });

        if (status?.authenticated) {
          try {
            await refetchMe();
          } finally {
            clearAuthPending();
          }
          return;
        }
      } catch {
        // ignore
      }

      if (attempts < MAX_ATTEMPTS && !cancelled) {
        window.setTimeout(poll, 300);
      } else if (!cancelled) {
        clearAuthPending();
      }
    };

    const t = window.setTimeout(poll, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [authInProgress]);

  // ── Effects ───────────────────────────────────────────────────────────────

  useEffect(() => {
    captureReferralFromLocation();
  }, []);

  useEffect(() => {
    if (!uid || !currentAuthSessionId) {
      setOnboardingDismissed(false);
      setBonusOpportunities([]);
      setBonusPromptClosed(false);
      return;
    }
    setOnboardingDismissed(readDismissed(uid, currentAuthSessionId));
  }, [uid, currentAuthSessionId, serverAuthSessionId]);

  useEffect(() => {
    let cancelled = false;
    setBonusPromptClosed(false);
    setBonusChecked(false);
    if (!uid || loading) {
      setBonusOpportunities([]);
      return () => { cancelled = true; };
    }
    void apiFetch<{ ok: true; items: BonusOpportunity[] }>("/promo/opportunities")
      .then((result) => {
        if (!cancelled) setBonusOpportunities(Array.isArray(result.items) ? result.items : []);
      })
      .catch(() => {
        if (!cancelled) setBonusOpportunities([]);
      }).finally(() => { if (!cancelled) setBonusChecked(true); });
    return () => { cancelled = true; };
  }, [uid, serverAuthSessionId, loading]);

  useEffect(() => {
    if (!uid || !currentAuthSessionId) return;
    if (!needsFirstLoginOnboardingRaw) {
      writeDismissed(uid, currentAuthSessionId, false);
      setOnboardingDismissed(false);
    }
  }, [uid, currentAuthSessionId, needsFirstLoginOnboardingRaw]);

  useEffect(() => {
    if (!me || loading || !uid || telegramMiniApp) return;
    try {
      const provider = sessionStorage.getItem(AUTH_PENDING_KEY);
      const ts = Number(sessionStorage.getItem(AUTH_PENDING_AT_KEY) || "0");
      if (!provider || (ts && Date.now() - ts > 10_000)) return;
      writeAuthSessionId(uid, `${uid}:${ts || Date.now()}`);
    } catch {
      // ignore
    }
  }, [me, loading, uid, telegramMiniApp]);

  useEffect(() => {
    if (!me || successShownRef.current) return;
    try {
      const provider = sessionStorage.getItem(AUTH_PENDING_KEY);
      const ts = Number(sessionStorage.getItem(AUTH_PENDING_AT_KEY) || "0");
      if (!provider) return;
      if (ts && Date.now() - ts > 10_000) {
        clearAuthPending();
        return;
      }
      successShownRef.current = true;
      toast.success(t("auth.toast.welcome_title"), {
        description: t("auth.toast.welcome_desc"),
      });
      clearAuthPending();
    } catch {
      // ignore
    }
  }, [me]);

  useEffect(() => {
    if (!authRequired || notifiedRef.current) return;
    notifiedRef.current = true;
    if (shouldNotifyExpiredSession(loc.pathname, loc.search)) {
      toast.error(t("auth.toast.expired_title"), {
        description: t("auth.toast.expired_desc"),
        durationMs: 3500,
      });
    }
  }, [authRequired, loc.pathname, loc.search]);

  useEffect(() => {
    if (!me || !uid) {
      onboardingCheckedForUidRef.current = 0;
      notifiedRef.current = false;
      successShownRef.current = false;
      setPushPromptOpen(false);
      setPushPromptBusy(false);
      setPushGuideOpen(false);
    }
  }, [me, uid]);

  // Global 401 handler: any API call reporting a dead session immediately drops
  // all authenticated client state (identity, admin flags, unread, toasts) so
  // stale protected screens/callbacks cannot survive the auth transition.
  useEffect(() => {
    const onUnauthorized = () => resetAuthenticatedClientState();
    window.addEventListener("shpun:unauthorized", onUnauthorized);
    return () => window.removeEventListener("shpun:unauthorized", onUnauthorized);
  }, []);

  // ── Push/install онбординг ────────────────────────────────────────────────
  useEffect(() => {
    if (!me || loading) return;
    if (assistantFlow) {
      setPushPromptOpen(false);
      setPushGuideOpen(false);
      return;
    }
    if (needsFirstLoginOnboarding) {
      setPushPromptOpen(false);
      return;
    }
    if (telegramMiniApp) {
      setPushPromptOpen(false);
      return;
    }
    if (!uid || onboardingCheckedForUidRef.current === uid) return;

    onboardingCheckedForUidRef.current = uid;
    let cancelled = false;

    const run = async () => {
      try {
        await ensurePushSubscribed().catch(() => false);
        const s = await getPushState();
        if (cancelled) return;
        setPushState(s);

        // Если пуши уже активны — ничего не показываем
        if (isPushActive(s)) return;

        // Разрешение браузера уже выдано. Повторное окно с запросом permission
        // здесь не поможет: восстановление подписки выше выполняется тихо.
        if (s.permission === "granted" && !s.disabledByUser) return;

        // Если промпт уже показывали в этой сессии — не спамим
        if (isPushPromptShownThisSession()) return;

        if (!s.supported) return;

        await waitForPwaInstallModalToClose();
        if (cancelled) return;
        setPushGuideOpen(s.permission === "denied");
        setPushPromptOpen(true);
        markPushPromptShownThisSession();
      } catch {
        // ignore
      }
    };

    const t = window.setTimeout(() => void run(), 600);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [me, loading, telegramMiniApp, uid, needsFirstLoginOnboarding, assistantFlow]);

  async function onPushPromptAccept() {
    if (!uid || pushPromptBusy) return;
    setPushPromptBusy(true);
    // Close our modal before opening the browser permission surface. Keeping
    // both stacked made the last onboarding window look stuck, especially
    // when subscription sync failed after permission had already been granted.
    setPushPromptOpen(false);
    setPushGuideOpen(false);

    try {
      await enablePushByUserGesture().catch(() => false);
      const s = await getPushState().catch(() => null);
      if (s) setPushState(s);

      if (s?.permission === "granted") {
        toast.success(t("pwa.onboarding.push.enabled.title"), {
          description: s.hasSubscription
            ? t("pwa.onboarding.push.enabled.text")
            : t("pwa.onboarding.push.sync_pending.text"),
        });
      } else {
        toast.info(t("pwa.onboarding.push.guide.title"), {
          description: t("pwa.onboarding.push.guide.text"),
          durationMs: 4500,
        });
      }
    } finally {
      setPushPromptBusy(false);
    }
  }

  function onSkipOnboarding() {
    if (!uid || !currentAuthSessionId) return;
    writeDismissed(uid, currentAuthSessionId, true);
    setOnboardingDismissed(true);
  }

  // ── Лоадер ────────────────────────────────────────────────────────────────

  const shouldShowBlockingLoader = (!me && loading) || authInProgress;

  if (shouldShowBlockingLoader) {
    return (
      <div
        className="app-loader"
        style={{ opacity: 1, transition: "opacity 180ms ease", pointerEvents: "auto" }}
      >
        <div className="app-loader__card">
          <div className="app-loader__shine" />
          <div className="app-loader__brandRow">
            <div className="app-loader__mark" />
            <div className="app-loader__title">Shpun App</div>
          </div>
          <div className="app-loader__text">
            {authInProgress ? t("auth.loader.finishing") : t("auth.loader.checking")}
          </div>
        </div>
      </div>
    );
  }

  // ── Не авторизован ─────────────────────────────────────────────────────────

  if (authRequired || !me) {
    return (
      <Navigate
        to={{ pathname: "/login", search: loc.search, hash: loc.hash }}
        replace
        state={{ from: loc.pathname + (loc.search || "") + (loc.hash || "") }}
      />
    );
  }

  // ── Основной рендер ────────────────────────────────────────────────────────

  return (
    <>
      {children}

      <FirstLoginOnboardingModal
        open={profilePromptGranted}
        me={me}
        onSkip={onSkipOnboarding}
      />

      <BonusOpportunityModal
        open={bonusPromptGranted}
        offer={activeBonusOpportunity}
        onActivate={async (code) => {
          await apiFetch("/promo/apply", { method: "POST", body: { code } });
          if (activeBonusOpportunity && uid) writeBonusOfferDismissed(uid, serverAuthSessionId, activeBonusOpportunity.id);
          setBonusPromptClosed(true);
          await refetchMe();
          navigate(activeBonusOpportunity?.mechanic === "paid_extension" ? "/assistant" : "/home");
        }}
        onOpenPayments={() => {
          if (activeBonusOpportunity && uid) writeBonusOfferDismissed(uid, serverAuthSessionId, activeBonusOpportunity.id);
          setBonusPromptClosed(true);
          navigate(activeBonusOpportunity?.mechanic === "paid_extension" ? "/assistant" : "/payments");
        }}
        onOpenReviews={() => {
          if (activeBonusOpportunity && uid) writeBonusOfferDismissed(uid, serverAuthSessionId, activeBonusOpportunity.id);
          setBonusPromptClosed(true);
          navigate("/reviews");
        }}
        onClose={() => {
          if (activeBonusOpportunity && uid) writeBonusOfferDismissed(uid, serverAuthSessionId, activeBonusOpportunity.id);
          setBonusPromptClosed(true);
        }}
      />

      <PushOnboardingModal
        open={pushPromptGranted}
        busy={pushPromptBusy}
        permission={String(pushState.permission)}
        guide={pushGuideOpen}
        t={t}
        onAccept={onPushPromptAccept}
        onDismiss={() => { setPushPromptOpen(false); setPushGuideOpen(false); }}
      />

    </>
  );
}

async function waitForPwaInstallModalToClose(timeoutMs = 12_000): Promise<void> {
  const started = Date.now();
  while (document.querySelector(".pwa-install-modal") && Date.now() - started < timeoutMs) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
  }
}
