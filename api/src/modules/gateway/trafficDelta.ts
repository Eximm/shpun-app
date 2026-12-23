// api/src/modules/gateway/trafficDelta.ts
//
// Pure counter → delta math for HAProxy backend traffic.
//
// HAProxy counters are cumulative since the worker process started and restart
// from zero on every reload. Two consecutive snapshots of one gateway give one
// sample per backend, with the real elapsed time as the rate denominator.

import type { GatewayBackend } from "../../shared/haproxy/statParser.js";

export type BackendCounters = {
  bytesIn: number;
  bytesOut: number;
  sessionsTotal: number;
  sessionsCur: number;
};

export type CounterSnapshot = {
  atMs: number;
  backends: Map<string, BackendCounters>;
};

export type TrafficDelta = {
  backend: string;
  /** From the client (upload). */
  bytesIn: number;
  /** To the client (download). */
  bytesOut: number;
  sessionsNew: number;
  sessionsCur: number;
};

export function snapshotFromBackends(backends: GatewayBackend[], atMs: number): CounterSnapshot {
  const map = new Map<string, BackendCounters>();
  for (const b of backends) {
    // No BACKEND row (or no counters in it): nothing to measure.
    if (b.bytesIn == null || b.bytesOut == null) continue;
    map.set(b.name, {
      bytesIn: b.bytesIn,
      bytesOut: b.bytesOut,
      sessionsTotal: b.sessionsTotal ?? 0,
      sessionsCur: b.sessionsCur ?? 0,
    });
  }
  return { atMs, backends: map };
}

/**
 * A reload resets all counters of the process at once, so one decreased
 * counter anywhere means every counter restarted — including those of backends
 * that have already grown past their previous value.
 */
export function countersWereReset(prev: CounterSnapshot, next: CounterSnapshot): boolean {
  for (const [name, now] of next.backends) {
    const was = prev.backends.get(name);
    if (!was) continue;
    if (now.bytesIn < was.bytesIn || now.bytesOut < was.bytesOut || now.sessionsTotal < was.sessionsTotal) return true;
  }
  return false;
}

/**
 * Deltas between two snapshots. A backend that was not in `prev` only sets its
 * baseline and yields nothing. After a reset the new value is the delta.
 */
export function computeDeltas(prev: CounterSnapshot, next: CounterSnapshot): TrafficDelta[] {
  const reset = countersWereReset(prev, next);
  const out: TrafficDelta[] = [];
  for (const [backend, now] of next.backends) {
    const was = prev.backends.get(backend);
    if (!was) continue;
    out.push({
      backend,
      bytesIn: reset ? now.bytesIn : now.bytesIn - was.bytesIn,
      bytesOut: reset ? now.bytesOut : now.bytesOut - was.bytesOut,
      sessionsNew: reset ? now.sessionsTotal : now.sessionsTotal - was.sessionsTotal,
      sessionsCur: now.sessionsCur,
    });
  }
  return out;
}
