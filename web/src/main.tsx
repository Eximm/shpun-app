// FILE: web/src/main.tsx
import "./easy-account.css";
import React from "react";
import ReactDOM from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  Outlet,
} from "react-router-dom";
import "./index.css";
import "./app/appearance/appearance.css";
import { AppearanceProvider, useAppearance } from "./app/appearance/AppearanceProvider";
import { SeasonalBackdrop } from "./app/appearance/SeasonalBackdrop";
import { WinterGarland } from "./app/appearance/WinterGarland";
import { SeasonalLauncher } from "./app/appearance/SeasonalLauncher";

import { Login }            from "./pages/Login";
import { Home }             from "./pages/Home";
import { isConnectionAssistantSnoozed, shouldAutoStartAssistant } from "./shared/connectionAssistant";
import { Feed }             from "./pages/Feed";
import { Services }         from "./pages/Services";
import { ServicesOrder }    from "./pages/ServicesOrder";
import { ConnectionAssistant } from "./pages/ConnectionAssistant";
import { Payments }         from "./pages/Payments";
import { Profile }          from "./pages/Profile";
import { Reviews }          from "./pages/Reviews";
import { Support }          from "./pages/Support";
import { Partnership }      from "./pages/Partnership";
import { ServerStatus }     from "./pages/ServerStatus";
import { Referrals }        from "./pages/Referrals";
import { PaymentsHistory }  from "./pages/PaymentsHistory";
import { PaymentsReceipts } from "./pages/PaymentsReceipts";
import { ServicesRouter }   from "./pages/help/ServicesRouter";
import { AdminPage }        from "./pages/AdminPage";
import { LegalDocs }        from "./pages/LegalDocs";
import { HelpHome, HelpSearchView, HelpCategoryView, HelpArticleView } from "./pages/Help";

import { useMe } from "./app/auth/useMe";
import { AuthGate }                from "./app/auth/AuthGate";
import { BottomNav }               from "./app/layout/BottomNav";
import { SupportBell }              from "./app/layout/SupportBell";
import { SystemHealthBadge }        from "./app/layout/SystemHealthBadge";
import { FloatingSupport }          from "./app/layout/FloatingSupport";
import { PwaInstallPrompt }        from "./app/pwa/PwaInstallPrompt";
import { ReferralNudge }           from "./app/referrals/ReferralNudge";
import { I18nProvider, useI18n }   from "./shared/i18n";
import { ToastProvider }           from "./shared/ui/toast/ToastProvider";
import { useBillingNotifications } from "./app/notifications/useBillingNotifications";
import { apiFetch }                from "./shared/api/client";
import { captureReferralFromLocation } from "./shared/referrals/capture";

/* ─── Referral attribution ──────────────────────────────────────────────── */

// Capture ?partner_id / ?ref= / bare ?alias before React Router can redirect
// `/` -> `/login` and before any resolve request runs. Persisted in localStorage;
// never blocks rendering.
captureReferralFromLocation();

/* ─── PWA install prompt ─────────────────────────────────────────────────── */

declare global {
  interface Window { __pwaInstallPrompt: BeforeInstallPromptEvent | null; }
}
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

window.__pwaInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); window.__pwaInstallPrompt = e as BeforeInstallPromptEvent; });
window.addEventListener("appinstalled", () => { window.__pwaInstallPrompt = null; });

/* ─── PWA service worker ─────────────────────────────────────────────────── */

if (import.meta.env.PROD && location.pathname !== "/login/easy") {
  import("virtual:pwa-register")
    .then(({ registerSW }) => {
      const RELOAD_KEY      = "pwa:sw-reloaded";
      const alreadyReloaded = sessionStorage.getItem(RELOAD_KEY) === "1";
      const updateSW        = registerSW({
        immediate: true,
        onNeedRefresh() {
          if (!alreadyReloaded) { sessionStorage.setItem(RELOAD_KEY, "1"); updateSW(true); window.location.reload(); }
        },
        onOfflineReady() {},
      });
    })
    .catch(() => {});
}

/* ─── Types ──────────────────────────────────────────────────────────────── */

type ServicesSummaryResp = { ok: true; items: Array<{ status: string }>; summary?: { active?: number; pending?: number; notPaid?: number; blocked?: number } };

const ROUTE_ORDER = ["/", "/home", "/feed", "/services", "/payments", "/profile"];

function routeTone(pathname: string) {
  if (pathname === "/" || pathname === "/home") return "home";
  if (pathname.startsWith("/feed")) return "feed";
  if (pathname.startsWith("/services") || pathname.startsWith("/help") || pathname.startsWith("/assistant")) return "services";
  if (pathname.startsWith("/payments")) return "payments";
  if (pathname.startsWith("/profile")) return "profile";
  if (pathname.startsWith("/admin")) return "admin";
  if (pathname.startsWith("/legal")) return "profile";
  if (pathname.startsWith("/login")) return "login";
  return "default";
}

function routeRank(pathname: string) {
  if (pathname.startsWith("/services")) return ROUTE_ORDER.indexOf("/services");
  if (pathname.startsWith("/payments")) return ROUTE_ORDER.indexOf("/payments");
  const exact = ROUTE_ORDER.indexOf(pathname);
  return exact >= 0 ? exact : -1;
}

/* ─── AppShell ───────────────────────────────────────────────────────────── */

function AppShell({ children }: { children: React.ReactNode }) {
  const loc   = useLocation();
  const { theme, garlandEnabled } = useAppearance();
  if (loc.pathname === "/login/easy" || (loc.pathname === "/services/order" && new URLSearchParams(loc.search).get("source") === "easy")) {
    return <main className="app app--login easy-flow"><div className="container safe">{children}</div></main>;
  }
  const assistantFlow = loc.pathname === "/assistant" || new URLSearchParams(loc.search).get("assistant") === "1";
  const hideNav = loc.pathname === "/login" || loc.pathname.startsWith("/legal") || assistantFlow;
  const tone = routeTone(loc.pathname);
  const seasonalTheme = !hideNav && tone !== "admin" && theme !== "classic" ? theme : undefined;

  return (
    <div className={`app app--${tone}`} data-seasonal={seasonalTheme}>
      {seasonalTheme && <SeasonalBackdrop />}
      <div className="app-ambient" aria-hidden="true" />
      <header className="topbar">
        <div className="topbar__inner safe">
          <div className="brand">
            <span className="brand__dot" />
            <div>
              <div className="brand__title">Shpun App</div>
              <div className="brand__subtitle">SDN System</div>
            </div>
          </div>
          <div className="topbar__end">
            {!hideNav && tone !== "admin" && <SeasonalLauncher />}
            <SupportBell />
            <SystemHealthBadge />
          </div>
        </div>
      </header>
      {seasonalTheme === "winter" && garlandEnabled && <WinterGarland />}
      <main className="main">
        <div className="container safe">{children}</div>
      </main>
      <PwaInstallPrompt enabled={!hideNav} />
      <ReferralNudge enabled={!hideNav} />
      {!hideNav && <BottomNav />}
      {!hideNav && <FloatingSupport />}
    </div>
  );
}

/* ─── AuthedLayout ───────────────────────────────────────────────────────── */

function AuthedLayout() {
  const loc  = useLocation();
  const hide = loc.pathname === "/login";
  useBillingNotifications(!hide);
  return <AuthGate><Outlet /></AuthGate>;
}

/* ─── LandingRoute ───────────────────────────────────────────────────────── */

function LandingRoute() {
  const { me } = useMe();
  const { t } = useI18n();
  const loc   = useLocation();
  const snoozed = isConnectionAssistantSnoozed();
  const cachedDestination = snoozed ? "home" : null;
  // "services" used to be cached for clients who postponed the assistant.
  // It made the Home tab render the Services page, so intentionally ignore
  // that legacy value and calculate a real landing destination again.
  const alreadyChecked = cachedDestination === "home" || cachedDestination === "assistant";
  const [state, setState] = React.useState<"loading" | "home" | "services" | "assistant">(
    alreadyChecked ? cachedDestination : "loading"
  );

  React.useEffect(() => {
    if (alreadyChecked) return;
    let cancelled = false;
    void (async () => {
      try {
        const [resp, offers] = await Promise.all([
          apiFetch<ServicesSummaryResp>("/services", { method: "GET" }),
          apiFetch<{ items: unknown[] }>("/promo/opportunities", { method: "GET" }),
        ]);
        if (cancelled) return;
        const destination = !isConnectionAssistantSnoozed() && shouldAutoStartAssistant(resp.items ?? [], offers.items ?? [], Boolean(me?.returnBonus?.pending), me?.profile.created ?? null) ? "assistant" : "home";
        sessionStorage.setItem("landing_destination", destination);
        setState(destination);
      } catch { if (!cancelled) setState("home"); }
    })();
    return () => { cancelled = true; };
  }, [loc.search]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state === "loading") {
    return (
      <div className="app-loader" style={{ opacity: 1, transition: "opacity 180ms ease", pointerEvents: "auto" }}>
        <div className="app-loader__card">
          <div className="app-loader__shine" />
          <div className="app-loader__brandRow"><div className="app-loader__mark" /><div className="app-loader__title">Shpun App</div></div>
          <div className="app-loader__text">{t("home.loading.text")}</div>
        </div>
      </div>
    );
  }
  if (state === "home") return <Home />;
  if (state === "assistant") return <Navigate to="/assistant" replace />;
  return <Services />;
}

/* ─── Helpers ────────────────────────────────────────────────────────────── */

function AppPathRedirect() {
  const loc = useLocation();
  return <Navigate to={{ pathname: "/", search: loc.search, hash: loc.hash }} replace />;
}

// Корневой маршрут.
// SHM 3 includes both login and token in recovery links. Preserve the whole
// query string so Login can verify the token against that exact account.
function RootRoute() {
  const loc   = useLocation();
  const token = new URLSearchParams(loc.search).get("token");
  if (token) {
    return <Navigate to={{ pathname: "/login", search: loc.search }} replace />;
  }
  return <AuthGateRoot />;
}

function AuthGateRoot() {
  useBillingNotifications(true);
  return <AuthGate><LandingRoute /></AuthGate>;
}

function PageContainer({ children }: { children: React.ReactNode }) {
  const loc = useLocation();
  const [showProgress, setShowProgress] = React.useState(false);
  const prevPathRef = React.useRef(loc.pathname);
  const [motion, setMotion] = React.useState<"forward" | "back" | "soft">("soft");

  React.useEffect(() => {
    const prevRank = routeRank(prevPathRef.current);
    const nextRank = routeRank(loc.pathname);
    if (prevRank >= 0 && nextRank >= 0 && prevRank !== nextRank) {
      setMotion(nextRank > prevRank ? "forward" : "back");
    } else {
      setMotion("soft");
    }
    prevPathRef.current = loc.pathname;

    setShowProgress(true);
    const id = window.setTimeout(() => setShowProgress(false), 700);
    return () => clearTimeout(id);
  }, [loc.pathname]);

  return (
    <>
      {showProgress && <div className="top-progress"><div className="top-progress__bar" /></div>}
      {showProgress && <div className="page-frost" aria-hidden="true" />}
      {showProgress && <div className={`page-vibe page-vibe--${motion}`} aria-hidden="true"><span /></div>}
      <div key={loc.pathname} className={`page page--${motion}`}>{children}</div>
    </>
  );
}

function readHappImportTarget(): string {
  if (window.location.pathname !== "/happ-import") return "";
  const target = new URLSearchParams(window.location.hash.slice(1)).get("url")?.trim() || "";
  try {
    const parsed = new URL(target);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? target : "";
  } catch {
    return "";
  }
}

function HappImportBridge({ target }: { target: string }) {
  const isRussian = !String(navigator.language || "ru").toLowerCase().startsWith("en");
  const safeTarget = target.replace(/#/g, "%23");
  const happDeepLink = `happ://add/${safeTarget}`;
  const playStoreUrl = "https://play.google.com/store/apps/details?id=com.happproxy";
  const launchLink = /Android/i.test(navigator.userAgent)
    ? `intent://add/${safeTarget}#Intent;scheme=happ;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url=${encodeURIComponent(playStoreUrl)};end`
    : happDeepLink;

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      try { window.location.href = launchLink; } catch { /* fallback button remains available */ }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [launchLink]);

  return (
    <main className="happ-import-bridge">
      <div className="happ-import-bridge__card">
        <div className="happ-import-bridge__icon" aria-hidden="true">🔑</div>
        <h1>{isRussian ? "Открываем Happ" : "Opening Happ"}</h1>
        <p>{isRussian ? "Если Happ не открылся, нажмите кнопку." : "If Happ did not open, tap the button."}</p>
        <a className="btn btn--primary" href={launchLink}>
          {isRussian ? "Открыть Happ" : "Open Happ"}
        </a>
      </div>
    </main>
  );
}

/* ─── Root ───────────────────────────────────────────────────────────────── */

const root = ReactDOM.createRoot(document.getElementById("root")!);
const happImportTarget = readHappImportTarget();

if (happImportTarget) {
  root.render(<HappImportBridge target={happImportTarget} />);
} else root.render(
  <React.StrictMode>
    <I18nProvider>
      <AppearanceProvider>
      <ToastProvider>
        <BrowserRouter>
          <AppShell>
            <PageContainer>
              <Routes>
                {/* Публичные маршруты */}
                <Route path="/login"    element={<Login />} />
                <Route path="/login/easy" element={<Login key="easy" easy />} />
                <Route path="/app"      element={<AppPathRedirect />} />
                <Route path="/legal"    element={<LegalDocs />} />
                <Route path="/legal/:docKey" element={<LegalDocs />} />

                {/* Корень: перехватывает ?token= и редиректит на /login */}
                <Route path="/" element={<RootRoute />} />

                <Route element={<AuthedLayout />}>
                  <Route path="/home"              element={<Home />} />
                  <Route path="/referrals"         element={<Referrals />} />
                  <Route path="/feed"              element={<Feed />} />
                  <Route path="/services"          element={<Services />} />
                  <Route path="/services/order"    element={<ServicesOrder />} />
                  <Route path="/assistant"         element={<ConnectionAssistant />} />
                  <Route path="/help/router"       element={<ServicesRouter />} />
                  <Route path="/payments"          element={<Payments />} />
                  <Route path="/payments/history"  element={<PaymentsHistory />} />
                  <Route path="/payments/receipts" element={<PaymentsReceipts />} />
                  <Route path="/profile"           element={<Profile />} />
                  <Route path="/help"              element={<HelpHome />} />
                  <Route path="/help/search"       element={<HelpSearchView />} />
                  <Route path="/help/c/:categorySlug" element={<HelpCategoryView />} />
                  <Route path="/help/a/:articleSlug"  element={<HelpArticleView />} />
                  <Route path="/reviews"           element={<Reviews />} />
                  <Route path="/support"           element={<Support />} />
                  <Route path="/partnership"       element={<Partnership />} />
                  <Route path="/server-status"     element={<ServerStatus />} />
                  <Route path="/admin"             element={<AdminPage />} />
                </Route>

                <Route path="*" element={<Navigate to={{ pathname: "/", search: window.location.search, hash: window.location.hash }} replace />} />
              </Routes>
            </PageContainer>
          </AppShell>
        </BrowserRouter>
      </ToastProvider>
      </AppearanceProvider>
    </I18nProvider>
  </React.StrictMode>
);
