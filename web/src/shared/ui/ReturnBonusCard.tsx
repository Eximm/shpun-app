import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMe } from "../../app/auth/useMe";
import { apiFetch } from "../api/client";
import { useI18n } from "../i18n";
import { useAccountMoney } from "../money/useAccountMoney";
import { returnBonusService, renewalCoverage, type ReturnBonusService } from "../returnBonus";

export function ReturnBonusCard({ returnTo = "/home" }: { returnTo?: string }) {
  const { me } = useMe();
  const { t, locale } = useI18n();
  const money = useAccountMoney();
  const navigate = useNavigate();
  const bonus = me?.returnBonus;
  const [items, setItems] = useState<ReturnBonusService[]>([]);
  const [tariffs, setTariffs] = useState<Array<{ serviceId: number; title: string; price: number; noDiscount?: boolean; bonusLimitPercent?: number }>>([]);
  useEffect(() => {
    if (!bonus?.tariffActivated && bonus?.mechanic !== "paid_extension") return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const [services, catalog] = await Promise.all([
          apiFetch<{ items: ReturnBonusService[] }>("/services"),
          apiFetch<{ items: typeof tariffs }>("/services/order").catch(() => ({ items: [] })),
        ]);
        if (!cancelled) { setItems(services.items); setTariffs(catalog.items); }
      } catch { /* Never claim activation from stale or missing data. */ }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [bonus?.tariffActivated, bonus?.userServiceId, bonus?.mechanic, bonus?.daysApplied, me?.balance.amount]);
  if (!bonus) return null;
  const service = returnBonusService(items, bonus);
  if (bonus.mechanic === "paid_extension") {
    const extended = items.find((item) => item.userServiceId === bonus.extensionUserServiceId && item.status !== "removed");
    if (bonus.daysApplied && !extended) return null;
    const date = bonus.extensionExpire && Number.isFinite(Date.parse(bonus.extensionExpire))
      ? new Date(bonus.extensionExpire).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) : null;
    const synced = extended?.status === "active";
    return <section className="card return-bonus-card" aria-live="polite"><div className="card__body">
      <h2 className="h1">{t(bonus.daysApplied ? synced ? "returnExtension.done_title" : "returnExtension.sync_title" : "returnExtension.pending_title")}</h2>
      <p className="p">{t(bonus.daysApplied ? synced ? "returnExtension.done_text" : "returnExtension.sync_text" : "returnExtension.pending_text", { days: bonus.days, date: date ?? t("returnPlan.date_unknown"), percent: bonus.percent })}</p>
      <p className="p">{bonus.applied ? t("returnExtension.bonus_done", { amount: money(bonus.bonusAmount ?? 0) }) : t("returnExtension.bonus_pending", { percent: bonus.percent })}</p>
      {returnTo !== "/assistant" && (!bonus.daysApplied || synced) && <button className="btn btn--primary" type="button" onClick={() => navigate(bonus.daysApplied && extended ? `/services?usi=${extended.userServiceId}&connect=1&assistant=1` : "/assistant")}>{t(bonus.daysApplied ? "returnPlan.setup" : "returnExtension.continue")}</button>}
    </div></section>;
  }
  if (!bonus.pending && !service) return null;
  const active = service?.status === "active";
  const next = tariffs.find((item) => item.serviceId === service?.nextServiceId);
  const coverage = renewalCoverage(Number(me?.balance.amount), next?.price ?? null, next?.noDiscount ? 0 : me?.discount, me?.bonus ?? 0, next?.bonusLimitPercent ?? 0);
  const auto = active && service?.autoBill && service.nextServiceId && service.expireAt;
  const date = service?.expireAt && Number.isFinite(Date.parse(service.expireAt)) ? new Date(service.expireAt).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) : null;
  return <section className="card return-bonus-card" aria-live="polite">
    <div className="card__body">
      <h2 className="h1">{t(bonus.pending ? "returnPlan.pending.title" : active ? "returnPlan.active.title" : "returnPlan.inactive.title", { title: service?.title ?? "" })}</h2>
      {bonus.pending ? <p className="p">{t("returnPlan.pending.text", { percent: bonus.percent, days: bonus.days })}</p> : <>
        {active && <p className="p">{t("returnPlan.active.text", { date: date ?? t("returnPlan.date_unknown"), days: bonus.days })}</p>}
        {auto && date && <p className="p">{t("returnPlan.transition", { date, title: next?.title ?? "Flex" })}</p>}
        {auto && coverage && <p className="p">{t(coverage.sufficient ? "returnPlan.covered" : "returnPlan.shortage", { balance: money(me?.balance.amount ?? 0), amount: money(coverage.sufficient ? coverage.amount : coverage.shortage) })}</p>}
        {active && (!auto || !date || !coverage) && <p className="p">{t("returnPlan.renewal_check")}</p>}
        {!active && <p className="p">{t("returnPlan.inactive.text")}</p>}
      </>}
      <button type="button" className="btn btn--primary" onClick={() => navigate(bonus.pending ? `/payments?return=${encodeURIComponent(returnTo)}` : active ? `/services?usi=${service!.userServiceId}&connect=1&assistant=1` : `/services?usi=${service!.userServiceId}`)}>
        {t(bonus.pending ? "returnPlan.topup" : active ? "returnPlan.setup" : "returnPlan.open")}
      </button>
      {active && <button type="button" className="btn btn--soft" onClick={() => navigate(`/payments?return=${encodeURIComponent(returnTo)}`)}>{t("returnPlan.topup_balance")}</button>}
    </div>
  </section>;
}
