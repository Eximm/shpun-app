// api/src/modules/gateway/trafficCollector.ts
//
// Polls `show stat` once per cycle on every HAProxy routing gateway and stores
// per-backend traffic deltas. Read-only for the gateway. Cycles never overlap,
// each gateway is isolated and bounded by a timeout, and only the instance that
// holds the shared collector lease polls.

import { gatewayShowStat } from "../../shared/haproxy/bridgeClient.js";
import { parseShowStat } from "../../shared/haproxy/statParser.js";
import { acquireCollectorLease } from "../serverStatus/collectorLock.js";
import { createRestartableTimer, type RestartableTimer } from "../serverStatus/restartableTimer.js";
import { getGlobalThresholds } from "../serverStatus/settingsRepo.js";
import { computeDeltas, snapshotFromBackends, type CounterSnapshot } from "./trafficDelta.js";
import { getTrafficSettings, recordTrafficAttempt, runTrafficRetention, saveTrafficCycle } from "./trafficRepo.js";

export type TrafficGateway = { id: number; host: string };
type Log = { warn: (obj: unknown, msg?: string) => void };

/** Hard cap per gateway, above the bridge's own SSH timeout (15s by default). */
const GATEWAY_TIMEOUT_MS = 20_000;
const RETENTION_EVERY_MS = 3600_000;
const MIN_ELAPSED_MS = 1000;

// In memory on purpose: the first poll after a start only sets the baseline.
const baselines = new Map<number, { host: string; snapshot: CounterSnapshot }>();
let inFlight: Promise<boolean> | null = null;
let timer: RestartableTimer | null = null;
let lastRetentionAt = 0;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("gateway_traffic_timeout")), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });
}

/** Short code safe to show in the UI (never raw ssh output). */
function errorCode(err: unknown): string {
  const s = String(err);
  if (/not_configured/.test(s)) return "bridge_not_configured";
  if (/timeout/.test(s)) return "timeout";
  if (/traffic_no_counters/.test(s)) return "bad_response";
  return "gateway_unreachable";
}

async function pollGateway(gw: TrafficGateway, timeoutMs: number, clock: () => number, log?: Log): Promise<void> {
  try {
    const csv = await withTimeout(gatewayShowStat(gw.host), timeoutMs);
    const atMs = clock();
    const next = snapshotFromBackends(parseShowStat(csv).backends, atMs);
    if (next.backends.size === 0) throw new Error("traffic_no_counters");

    const base = baselines.get(gw.id);
    const prev = base && base.host === gw.host ? base.snapshot : null;
    const elapsedMs = prev ? atMs - prev.atMs : 0;
    const ts = Math.floor(atMs / 1000);
    if (prev && elapsedMs >= MIN_ELAPSED_MS) {
      saveTrafficCycle(gw.id, ts, elapsedMs / 1000, computeDeltas(prev, next));
    }
    // Keep the older baseline on a too-early poll so its bytes are not lost.
    if (!prev || elapsedMs < 0 || elapsedMs >= MIN_ELAPSED_MS) {
      baselines.set(gw.id, { host: gw.host, snapshot: next });
    }
    recordTrafficAttempt(gw.id, ts, null);
  } catch (err) {
    log?.warn({ err: String(err), gateway: gw.host }, "gateway_traffic_poll_failed");
    recordTrafficAttempt(gw.id, Math.floor(clock() / 1000), errorCode(err));
  }
}

async function runCycle(gateways: TrafficGateway[], timeoutMs: number, clock: () => number, log?: Log): Promise<boolean> {
  // One lease row is shared with the server-status collector (same owner per
  // process), so never shorten its window.
  const leaseSec = 2 * Math.max(getTrafficSettings().intervalSec, getGlobalThresholds().collectionIntervalSec);
  if (!acquireCollectorLease(leaseSec)) {
    // Another instance is measuring this period: our baseline would double count it.
    baselines.clear();
    return false;
  }
  const ids = new Set(gateways.map((g) => g.id));
  for (const id of baselines.keys()) if (!ids.has(id)) baselines.delete(id);

  await Promise.allSettled(gateways.map((gw) => pollGateway(gw, timeoutMs, clock, log)));

  if (Math.abs(clock() - lastRetentionAt) >= RETENTION_EVERY_MS) {
    runTrafficRetention(Math.floor(clock() / 1000));
    lastRetentionAt = clock();
  }
  return true;
}

/** Runs one cycle; returns false when skipped (still running / lease held elsewhere). */
export function collectTrafficOnce(
  gateways: TrafficGateway[],
  opts: { timeoutMs?: number; clock?: () => number; log?: Log } = {},
): Promise<boolean> {
  if (inFlight) return Promise.resolve(false);
  inFlight = runCycle(gateways, opts.timeoutMs ?? GATEWAY_TIMEOUT_MS, opts.clock ?? Date.now, opts.log)
    .finally(() => { inFlight = null; });
  return inFlight;
}

export function startTrafficCollector(loadGateways: () => TrafficGateway[], log?: Log): void {
  if (timer) return;
  const tick = () => {
    try {
      collectTrafficOnce(loadGateways(), { log })
        .catch((err) => log?.warn({ err: String(err) }, "gateway_traffic_cycle_failed"));
    } catch (err) {
      log?.warn({ err: String(err) }, "gateway_traffic_cycle_failed");
    }
  };
  timer = createRestartableTimer(tick);
  timer.set(getTrafficSettings().intervalSec * 1000);
  tick();
}

/** Applies a changed interval without a restart. */
export function applyTrafficInterval(intervalSec: number): void {
  if (timer && timer.intervalMs() !== intervalSec * 1000) timer.set(intervalSec * 1000);
}

export function stopTrafficCollector(): void {
  timer?.stop();
  timer = null;
}

/** Test helper: forget baselines, as after a process restart. */
export function resetTrafficBaselines(): void {
  baselines.clear();
}
