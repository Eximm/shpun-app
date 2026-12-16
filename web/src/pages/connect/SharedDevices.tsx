// Shared device list for paired keys (Easy, Flex + Flex Plus). Messages stay framed in the list, no toasts.
import { useRef, useState, type ReactNode } from "react";
import { apiFetch } from "../../shared/api/client";
import "../easyTest.css";

type T = (key: string) => string;
type Tone = "ok" | "info" | "warn" | "error";
const ICON: Record<Tone, string> = { ok: "✅", info: "ℹ️", warn: "⚠️", error: "⚠️" };

function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div className={"easy-status easy-status--" + tone} role={tone === "error" ? "alert" : "status"} aria-live="polite">
      <span className="easy-status__icon" aria-hidden="true">{ICON[tone]}</span>
      <span>{children}</span>
    </div>
  );
}

type Device = { id: string; platform: string | null; osVersion: string | null; deviceModel: string | null; updatedAt: string };
type DeviceRow = Device & { keys: number[] };

function deviceName(d: Device, fallback: string) {
  return d.deviceModel?.trim() || d.platform?.trim() || fallback;
}
function deviceMeta(d: Device) {
  const p = d.platform?.trim() || "", v = d.osVersion?.trim() || "";
  if (!p || !v) return p || v;
  return v.toLowerCase().startsWith(p.toLowerCase()) ? v : p + " " + v;
}
function deviceDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit", year: "numeric" }) : "";
}

/** One device list for keys that belong together (Easy pair, Flex + Flex Plus): a device is removed from every key it is on. */
export function SharedDevices({ keys: pair, subtitle, t }: { keys: { usi: number; label: string }[]; subtitle: string; t: T }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "error" | "ready">("idle");
  const [rows, setRows] = useState<DeviceRow[]>([]);
  const [limit, setLimit] = useState<number | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: Tone; key: string } | null>(null);
  const request = useRef(0);
  const keys = pair.map(k => k.usi);

  async function load() {
    const id = ++request.current;
    setState("loading");
    const results = await Promise.allSettled(keys.map(k =>
      apiFetch<{ devices?: Device[]; limit?: number | null }>(`/services/${encodeURIComponent(String(k))}/devices`)));
    if (id !== request.current) return;
    if (results.every(r => r.status === "rejected")) return setState("error");
    const merged = new Map<string, DeviceRow>();
    results.forEach((r, i) => {
      if (r.status !== "fulfilled") return;
      for (const d of Array.isArray(r.value?.devices) ? r.value.devices : []) {
        const row = merged.get(d.id);
        if (row) { row.keys.push(keys[i]); if (d.updatedAt > row.updatedAt) row.updatedAt = d.updatedAt; }
        else merged.set(d.id, { ...d, keys: [keys[i]] });
      }
    });
    const main = results[0];
    setLimit(main.status === "fulfilled" && typeof main.value?.limit === "number" ? main.value.limit : null);
    setRows([...merged.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    if (results.some(r => r.status === "rejected")) setMessage({ tone: "warn", key: "services.devices.partial_list" });
    setState("ready");
  }

  async function remove(row: DeviceRow) {
    setRemoving(row.id);
    setMessage(null);
    const results = await Promise.allSettled(row.keys.map(k =>
      apiFetch(`/services/${encodeURIComponent(String(k))}/devices`, { method: "DELETE", body: { hwid: row.id } })));
    const failed = results.filter(r => r.status === "rejected").length;
    setRemoving(null);
    setAsking(null);
    setMessage(failed === 0 ? { tone: "ok", key: "services.devices.removed" }
      : { tone: "error", key: failed === results.length ? "services.devices.remove_failed" : "services.devices.partial" });
    await load();
  }

  function toggle() {
    if (!open && state !== "loading") { setMessage(null); void load(); }
    setOpen(!open);
  }

  return (
    <div className={"shared-devices" + (open ? " is-open" : "")}>
      <button type="button" className="shared-devices__head" aria-expanded={open} onClick={toggle}>
        <span className="shared-devices__icon" aria-hidden="true">📱</span>
        <span className="shared-devices__copy">
          <strong>{t("services.devices.title")}</strong>
          <small>{subtitle}</small>
        </span>
        {state === "ready" && <span className="shared-devices__count">{limit ? `${rows.length} / ${limit}` : rows.length}</span>}
        <span className="shared-devices__chev" aria-hidden="true">›</span>
      </button>
      {open && (
        <div className="shared-devices__body">
          {state === "loading" && <Status tone="info"><span className="easy-building">{t("services.devices.loading")}</span></Status>}
          {state === "error" && (
            <>
              <Status tone="error">{t("services.devices.error")}</Status>
              <button type="button" className="btn" onClick={() => void load()}>↻ {t("services.devices.retry")}</button>
            </>
          )}
          {state === "ready" && rows.length === 0 && <Status tone="info">{t("services.devices.empty")}</Status>}
          {state === "ready" && rows.map(row => {
            const name = deviceName(row, t("services.devices.unknown"));
            const meta = [deviceMeta(row), deviceDate(row.updatedAt)].filter(Boolean).join(" · ");
            const busy = removing === row.id;
            return (
              <div key={row.id} className={"shared-device" + (asking === row.id ? " is-asking" : "")}>
                <div className="shared-device__main">
                  <span className="shared-device__icon" aria-hidden="true">{/ios|iphone|ipad|mac/i.test(row.platform || "") ? "🍏" : /windows/i.test(row.platform || "") ? "💻" : "🤖"}</span>
                  <span className="shared-device__copy">
                    <strong>{name}</strong>
                    {meta && <small>{meta}</small>}
                    <span className={"shared-device__keys" + (row.keys.length > 1 ? " is-both" : "")}>{row.keys.length > 1 ? t("services.devices.both") : pair.find(k => k.usi === row.keys[0])?.label}</span>
                  </span>
                  {asking !== row.id && (
                    <button type="button" className="btn shared-device__remove" disabled={!!removing}
                      aria-label={t("services.devices.remove") + " " + name} onClick={() => { setMessage(null); setAsking(row.id); }}>
                      🗑️
                    </button>
                  )}
                </div>
                {asking === row.id && (
                  <div className="shared-device__confirm">
                    <Status tone="warn">{t(row.keys.length > 1 ? "services.devices.confirm_both" : "services.devices.confirm_one").replace("{device}", name)}</Status>
                    <div className="shared-device__actions">
                      <button type="button" className="btn" disabled={busy} onClick={() => setAsking(null)}>{t("services.devices.cancel")}</button>
                      <button type="button" className="btn btn--danger" disabled={busy} aria-busy={busy} onClick={() => void remove(row)}>
                        {t(busy ? "services.devices.removing" : "services.devices.remove")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {message && <Status tone={message.tone}>{t(message.key)}</Status>}
        </div>
      )}
    </div>
  );
}

