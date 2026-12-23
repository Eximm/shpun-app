// web/src/pages/admin/gateway/TrafficTab.tsx
//
// Per-route (HAProxy backend) traffic: speed now, volume for an hour / 24h,
// peak, connections, and a 24h / 7d graph for the opened route. Data comes from
// our own collector, so it stays readable while the gateway is unreachable.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../../shared/i18n";
import { MonitoringGraph, type GraphMetricDef, type GraphPoint } from "../MonitoringGraph";
import { formatTimestamp } from "../monitoringFormat";
import { ErrorLine, Field, FormDialog } from "./EditDialogs";
import {
  fetchTraffic,
  fetchTrafficHistory,
  saveTrafficSettings,
  type TrafficBackend,
  type TrafficRange,
  type TrafficResp,
  type TrafficSettings,
} from "./gatewayApi";
import { BACKEND_LABEL_KEYS, CP_BACKEND, estimateCp, formatSpeed, splitVolume } from "./trafficFormat";

const RANGES: TrafficRange[] = ["24h", "7d"];
const DAY = 86400;

const toMbps = (v: number | null) => (v == null ? null : (v * 8) / 1_000_000);
const DOWN: GraphMetricDef = {
  key: "tx", labelKey: "admin.gateways.traffic.down", unit: "bitrate",
  pickAvg: (p) => toMbps(p.txAvg), pickMax: (p) => toMbps(p.txMax),
};
const UP: GraphMetricDef = {
  key: "rx", labelKey: "admin.gateways.traffic.up", unit: "bitrate",
  pickAvg: (p) => toMbps(p.rxAvg), pickMax: (p) => toMbps(p.rxMax),
};

function useVolume() {
  const { t } = useI18n();
  return (bytes: number) => {
    const { value, unit } = splitVolume(bytes);
    return `${value} ${t(`admin.gateways.traffic.unit.${unit}`)}`;
  };
}

export function TrafficTab({ gatewayId }: { gatewayId: number }) {
  const { t } = useI18n();
  const [data, setData] = useState<TrafficResp | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(CP_BACKEND);
  const [editing, setEditing] = useState(false);
  const intervalSec = data?.settings.intervalSec ?? 60;

  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      fetchTraffic(gatewayId)
        .then((r) => { if (alive) { setData(r); setFailed(false); } })
        .catch(() => { if (alive) setFailed(true); });
    };
    load();
    const timer = window.setInterval(load, Math.max(30, intervalSec) * 1000);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [gatewayId, intervalSec]);

  // The CP-limited route first, the rest as sent by the API (by daily volume).
  const rows = useMemo(() => {
    const all = data?.backends ?? [];
    return [...all.filter((b) => b.backend === CP_BACKEND), ...all.filter((b) => b.backend !== CP_BACKEND)];
  }, [data]);

  if (!data) {
    return failed
      ? <ErrorLine error={{ key: "admin.gateways.traffic.loadError" }} />
      : <p className="admin-section__hint">{t("admin.gateways.loading")}</p>;
  }

  const relay = rows.find((b) => b.backend === CP_BACKEND);
  const lastOk = data.lastOkAt != null ? formatTimestamp(data.lastOkAt, "7d") : "—";
  const partial = data.collectedSince != null && data.now - data.collectedSince < DAY - 300;

  return (
    <div className="gw-stack">
      <div className="gw-toolbar">
        <span className="gw-toolbar__hint gw-muted">
          {t("admin.gateways.traffic.updated", { time: lastOk, sec: data.settings.intervalSec })}
        </span>
        <button type="button" className="btn btn--soft gw-btn-sm" onClick={() => setEditing(true)}>
          {t("admin.gateways.traffic.settings")}
        </button>
      </div>

      {failed && <div className="gw-banner"><ErrorLine error={{ key: "admin.gateways.traffic.refreshError" }} /></div>}
      {data.status === "stale" && (
        <div className="gw-banner" role="status">{t("admin.gateways.traffic.stale", { time: lastOk })}</div>
      )}
      {data.lastError && (
        <p className="admin-section__hint">{t(`admin.gateways.traffic.err.${data.lastError}`)}</p>
      )}
      {data.status === "no_data" && <p className="admin-section__hint">{t("admin.gateways.traffic.noData")}</p>}
      {data.status === "warming" && <p className="admin-section__hint">{t("admin.gateways.traffic.warming")}</p>}

      {relay && <CpCard relay={relay} settings={data.settings} />}
      {rows.length > 0 && partial && (
        <p className="admin-section__hint gw-tabhint">
          {t("admin.gateways.traffic.partial", { time: formatTimestamp(data.collectedSince!, "7d") })}
        </p>
      )}

      {rows.length > 0 && (
        <div className="gw-card">
          <div className="gw-rows">
            <div className="gw-row gw-row--traffic gw-traffic__head" aria-hidden="true">
              <span>{t("admin.gateways.traffic.col.route")}</span>
              <span>{t("admin.gateways.traffic.col.now")}</span>
              <span>{t("admin.gateways.traffic.col.hour")}</span>
              <span>{t("admin.gateways.traffic.col.day")}</span>
              <span>{t("admin.gateways.traffic.col.peak")}</span>
              <span>{t("admin.gateways.traffic.col.sessions")}</span>
            </div>
            {rows.map((b) => (
              <TrafficRow
                key={b.backend}
                gatewayId={gatewayId}
                row={b}
                version={data.lastOkAt ?? 0}
                open={open === b.backend}
                onToggle={() => setOpen((cur) => (cur === b.backend ? null : b.backend))}
              />
            ))}
          </div>
        </div>
      )}
      {rows.length > 0 && <p className="admin-section__hint gw-tabhint">{t("admin.gateways.traffic.accuracy")}</p>}

      {editing && (
        <SettingsDialog
          settings={data.settings}
          onClose={() => setEditing(false)}
          onSaved={(settings) => setData((d) => (d ? { ...d, settings } : d))}
        />
      )}
    </div>
  );
}

function CpCard({ relay, settings }: { relay: TrafficBackend; settings: TrafficSettings }) {
  const { t } = useI18n();
  const volume = useVolume();
  const cp = estimateCp(relay.dayIn + relay.dayOut, settings.mbPerCp);
  const pct = (cp / settings.cpLimit) * 100;
  const tone = pct >= 90 ? "is-bad" : pct >= 70 ? "is-warn" : "";
  return (
    <div className="gw-card gw-cp">
      <div className="gw-cp__head">
        <strong>{t("admin.gateways.traffic.cp.title")}</strong>
        <span>{t("admin.gateways.traffic.cp.value", { cp: cp.toFixed(cp < 10 ? 1 : 0), limit: settings.cpLimit, pct: Math.round(pct) })}</span>
      </div>
      <div className="gw-cp__bar" aria-hidden="true">
        <span className={tone} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <p className="gw-muted gw-cp__note">
        {t("admin.gateways.traffic.cp.note", { volume: volume(relay.dayIn + relay.dayOut), mb: settings.mbPerCp })}
      </p>
    </div>
  );
}

function TrafficRow({ gatewayId, row, version, open, onToggle }: {
  gatewayId: number;
  row: TrafficBackend;
  version: number;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const volume = useVolume();
  const labelKey = BACKEND_LABEL_KEYS[row.backend];
  const cell = (label: string, down: string, up: string) => (
    <span className="gw-traffic__cell">
      <span className="gw-traffic__label">{t(`admin.gateways.traffic.col.${label}`)}</span>
      <span>{`↓ ${down}`}</span>
      <span className="gw-muted">{`↑ ${up}`}</span>
    </span>
  );
  return (
    <div className="gw-traffic__item">
      <button type="button" className="gw-row gw-row--traffic gw-traffic__btn" aria-expanded={open} onClick={onToggle}>
        <span className="gw-traffic__name">
          <span className="gw-traffic__chevron" aria-hidden="true">{open ? "▾" : "▸"}</span>
          <span className="gw-traffic__names">
            {labelKey ? (
              <>
                <strong>{t(labelKey)}</strong>
                <span className="gw-mono gw-muted gw-traffic__raw">{row.backend}</span>
              </>
            ) : <span className="gw-mono">{row.backend}</span>}
          </span>
        </span>
        {cell("now", formatSpeed(row.outBps), formatSpeed(row.inBps))}
        {cell("hour", volume(row.hourOut), volume(row.hourIn))}
        {cell("day", volume(row.dayOut), volume(row.dayIn))}
        {cell("peak", formatSpeed(row.peakOutBps), formatSpeed(row.peakInBps))}
        <span className="gw-traffic__cell">
          <span className="gw-traffic__label">{t("admin.gateways.traffic.col.sessions")}</span>
          <span>{row.sessionsCur ?? "—"}</span>
          <span className="gw-muted">{t("admin.gateways.traffic.sessionsDay", { count: row.sessionsDay })}</span>
        </span>
      </button>
      {open && <TrafficGraphs gatewayId={gatewayId} row={row} version={version} />}
    </div>
  );
}

function TrafficGraphs({ gatewayId, row, version }: { gatewayId: number; row: TrafficBackend; version: number }) {
  const { t } = useI18n();
  const [range, setRange] = useState<TrafficRange>("24h");
  const [series, setSeries] = useState<{ range: TrafficRange; points: GraphPoint[] } | null>(null);
  const [failed, setFailed] = useState(false);

  // `version` changes with every new measurement, which refreshes the graph.
  useEffect(() => {
    let alive = true;
    fetchTrafficHistory(gatewayId, row.backend, range)
      .then((r) => {
        if (!alive) return;
        setFailed(false);
        setSeries({
          range,
          points: r.points.map((p) => ({
            ts: p.ts,
            rxAvg: p.inBps, rxMax: p.inBps, txAvg: p.outBps, txMax: p.outBps,
            cpuAvg: null, cpuMax: null, memAvg: null, memMax: null,
            diskAvg: null, diskMax: null, uplinkAvg: null, uplinkMax: null,
          })),
        });
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [gatewayId, row.backend, range, version]);

  const pick = useCallback((r: TrafficRange) => { setFailed(false); setRange(r); }, []);
  const ready = series?.range === range ? series : null;
  const note = t(`admin.gateways.traffic.point.${range}`);

  return (
    <div className="gw-traffic__graphs">
      <div className="gw-chips">
        {RANGES.map((r) => (
          <button key={r} type="button" aria-pressed={r === range}
            className={`chip gw-chip${r === range ? " is-active" : ""}`} onClick={() => pick(r)}>
            {t(`admin.gateways.traffic.range.${r}`)}
          </button>
        ))}
      </div>
      {failed && <ErrorLine error={{ key: "admin.gateways.traffic.historyError" }} />}
      {!ready && !failed && <p className="admin-section__hint">{t("admin.gateways.loading")}</p>}
      {ready && (
        <div className="mon-graphs">
          <MonitoringGraph metric={DOWN} points={ready.points} current={toMbps(row.outBps)} incidents={[]} range={range} note={note} />
          <MonitoringGraph metric={UP} points={ready.points} current={toMbps(row.inBps)} incidents={[]} range={range} note={note} />
        </div>
      )}
    </div>
  );
}

function SettingsDialog({ settings, onClose, onSaved }: {
  settings: TrafficSettings;
  onClose: () => void;
  onSaved: (s: TrafficSettings) => void;
}) {
  const { t } = useI18n();
  const [interval, setIntervalSec] = useState(String(settings.intervalSec));
  const [limit, setLimit] = useState(String(settings.cpLimit));
  const [mb, setMb] = useState(String(settings.mbPerCp));
  const num = (s: string) => (s.trim() ? Number(s.replace(",", ".")) : NaN);
  const next: TrafficSettings = { intervalSec: num(interval), cpLimit: num(limit), mbPerCp: num(mb) };
  const valid = Number.isInteger(next.intervalSec) && next.intervalSec >= 15 && next.intervalSec <= 3600
    && next.cpLimit >= 1 && next.cpLimit <= 1_000_000 && next.mbPerCp >= 1 && next.mbPerCp <= 1_000_000;

  return (
    <FormDialog
      title={t("admin.gateways.traffic.settings")}
      submitLabel={t("admin.gateways.traffic.save")}
      canSubmit={valid}
      onClose={onClose}
      onSubmit={async () => {
        onSaved((await saveTrafficSettings(next)).settings);
        onClose();
      }}
    >
      <Field label={t("admin.gateways.traffic.set.interval")} hint={t("admin.gateways.traffic.set.intervalHint")}>
        <input className="input" inputMode="numeric" value={interval} onChange={(e) => setIntervalSec(e.target.value)} />
      </Field>
      <Field label={t("admin.gateways.traffic.set.limit")} hint={t("admin.gateways.traffic.set.limitHint")}>
        <input className="input" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
      </Field>
      <Field label={t("admin.gateways.traffic.set.mb")} hint={t("admin.gateways.traffic.set.mbHint")}>
        <input className="input" inputMode="decimal" value={mb} onChange={(e) => setMb(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
