import { useEffect, useState } from "react";
import { ApiError, apiFetch } from "../../shared/api/client";
import { useI18n } from "../../shared/i18n";
import { ConnectorTip, type Tip } from "../../shared/connectors";
import { AdminSectionHeader, ADMIN_SECTION_ICON } from "./shared";
import "./connectors.css";

type Settings = { version: number; flex: Tip; easy: Tip; flexEasy: boolean };
type Response = { settings: Settings; icons: string[]; ready: boolean };

export function ConnectorsSection() {
  const { t } = useI18n();
  const [data, setData] = useState<Response>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = "/admin/connectors";
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<Response>(endpoint, { signal: controller.signal }).then(setData)
      .catch(() => { if (!controller.signal.aborted) setMessage("connector.error"); });
    return () => controller.abort();
  }, []);
  const draft = data?.settings;
  function change(patch: Partial<Settings>) {
    if (data) setData({ ...data, settings: { ...data.settings, ...patch } });
    setMessage("");
  }
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      setData(await apiFetch<Response>(endpoint, { method: "PUT", body: draft }));
      window.dispatchEvent(new Event("connectors-updated"));
      setMessage("connector.saved");
    } catch (e) {
      setMessage(e instanceof ApiError && e.status === 409 ? "connector.stale" : "connector.error");
    } finally { setBusy(false); }
  }
  return <div className="card"><div className="card__body">
    <AdminSectionHeader icon={ADMIN_SECTION_ICON.connectors} title={t("connector.title")} subtitle={t("connector.sub")} />
    {draft && data && <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="connector-grid">
        {(["flex", "easy"] as const).map(key => {
          const tip = draft[key];
          const update = (patch: Partial<Tip>) => change({ [key]: { ...tip, ...patch } });
          return <fieldset key={key} disabled={busy}>
            <legend>{t(key === "flex" ? "connector.flex" : "connector.easy")}</legend>
            <label><input type="checkbox" checked={tip.enabled} onChange={e => update({ enabled: e.target.checked })} /> {t("connector.show")}</label>
            <div role="group" aria-label={t("connector.icon")} className="connector-icons">
              {data.icons.map(icon => <button key={icon} type="button" aria-pressed={icon === tip.icon}
                onClick={() => update({ icon })}>{icon}</button>)}
            </div>
            {(["ru", "en"] as const).map(lang => <label key={lang}>
              {t(lang === "ru" ? "connector.ru" : "connector.en")} <small>{tip[lang].length}/160</small>
              <input className="input" maxLength={160} required={tip.enabled && lang === "ru"}
                value={tip[lang]} onChange={e => update({ [lang]: e.target.value })} />
            </label>)}
            <small>{t("connector.preview")}</small>
            <ConnectorTip tip={{ ...tip, enabled: true }} />
          </fieldset>;
        })}
      </div>
      <label><input type="checkbox" checked={draft.flexEasy} disabled={!data.ready || busy}
        onChange={e => change({ flexEasy: e.target.checked })} /> {t("connector.enable")}</label>
      <p className="p">{t(data.ready ? "connector.scope" : "connector.off")}</p>
      <button className="btn btn--primary" type="submit" disabled={busy}>{t("connector.save")}</button>
    </form>}
    {message && <p role="status">{t(message)}</p>}
  </div></div>;
}
