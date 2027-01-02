// api/src/modules/gateway/trafficRepo.ts
//
// Storage for per-backend gateway traffic:
//   gateway_traffic_samples — one row per backend and collector cycle, 48h;
//   gateway_traffic_hourly  — 1h aggregates, 90 days.
// Hourly rows are updated in the same transaction as the samples, so they are
// always current and never recomputed from partially expired raw data.

import { linkDb } from "../../shared/linkdb/db.js";
import type { TrafficDelta } from "./trafficDelta.js";

export const RAW_RETENTION_HOURS = 48;
export const HOURLY_RETENTION_DAYS = 90;

linkDb.exec(`
CREATE TABLE IF NOT EXISTS gateway_traffic_samples (
  gateway_id INTEGER NOT NULL,
  backend TEXT NOT NULL,
  ts INTEGER NOT NULL,
  dur_sec REAL NOT NULL,
  bytes_in INTEGER NOT NULL,
  bytes_out INTEGER NOT NULL,
  sessions_cur INTEGER NOT NULL,
  sessions_new INTEGER NOT NULL,
  PRIMARY KEY (gateway_id, backend, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS gateway_traffic_hourly (
  gateway_id INTEGER NOT NULL,
  backend TEXT NOT NULL,
  bucket_ts INTEGER NOT NULL,
  dur_sec REAL NOT NULL,
  bytes_in INTEGER NOT NULL,
  bytes_out INTEGER NOT NULL,
  max_in_bps REAL NOT NULL,
  max_out_bps REAL NOT NULL,
  sessions_max INTEGER NOT NULL,
  sessions_new INTEGER NOT NULL,
  PRIMARY KEY (gateway_id, backend, bucket_ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS gateway_traffic_state (
  gateway_id INTEGER PRIMARY KEY,
  last_attempt_at INTEGER,
  last_ok_at INTEGER,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS gateway_traffic_labels (
  gateway_id INTEGER NOT NULL,
  backend TEXT NOT NULL,
  label TEXT NOT NULL,
  note TEXT NOT NULL,
  pinned INTEGER NOT NULL,
  PRIMARY KEY (gateway_id, backend)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS gateway_traffic_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

/* ── Settings ────────────────────────────────────────────────────────────── */

export type TrafficSettings = {
  intervalSec: number;
};

export const DEFAULT_TRAFFIC_SETTINGS: TrafficSettings = { intervalSec: 60 };

const SETTING_BOUNDS: Record<keyof TrafficSettings, [number, number]> = {
  intervalSec: [15, 3600],
};
const SETTING_KEYS = Object.keys(SETTING_BOUNDS) as (keyof TrafficSettings)[];

function validSetting(key: keyof TrafficSettings, value: unknown): value is number {
  const [min, max] = SETTING_BOUNDS[key];
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

export function getTrafficSettings(): TrafficSettings {
  const out = { ...DEFAULT_TRAFFIC_SETTINGS };
  const row = linkDb.prepare(`SELECT value FROM gateway_traffic_settings WHERE id = 1`).get() as { value: string } | undefined;
  if (!row) return out;
  try {
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    for (const key of SETTING_KEYS) {
      const v = parsed[key];
      if (validSetting(key, v)) out[key] = v;
    }
  } catch {
    /* corrupt value: defaults */
  }
  return out;
}

/** Partial update; returns null (nothing stored) if any given value is invalid. */
export function updateTrafficSettings(input: Record<string, unknown>): TrafficSettings | null {
  const next = getTrafficSettings();
  for (const key of SETTING_KEYS) {
    if (!(key in input)) continue;
    const v = input[key];
    if (!validSetting(key, v)) return null;
    next[key] = v;
  }
  linkDb.prepare(`
    INSERT INTO gateway_traffic_settings (id, value) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(JSON.stringify(next));
  return next;
}

/* ── Route labels ────────────────────────────────────────────────────────── */

/** Admin's own name and comment for a backend; `pinned` routes are listed first. */
export type TrafficLabel = { label: string; note: string; pinned: boolean };

export const EMPTY_TRAFFIC_LABEL: TrafficLabel = { label: "", note: "", pinned: false };
const LABEL_MAX = 80;
const NOTE_MAX = 500;

export function listTrafficLabels(gatewayId: number): Map<string, TrafficLabel> {
  const rows = linkDb.prepare(`
    SELECT backend, label, note, pinned FROM gateway_traffic_labels WHERE gateway_id = ?
  `).all(gatewayId) as { backend: string; label: string; note: string; pinned: number }[];
  return new Map(rows.map((r) => [r.backend, { label: r.label, note: r.note, pinned: r.pinned !== 0 }]));
}

/** Replaces the label; returns null (nothing stored) on invalid input. An empty label removes the row. */
export function saveTrafficLabel(gatewayId: number, backend: string, input: Record<string, unknown>): TrafficLabel | null {
  const { label, note, pinned } = input;
  if (typeof label !== "string" || typeof note !== "string" || typeof pinned !== "boolean") return null;
  const next: TrafficLabel = { label: label.trim(), note: note.trim(), pinned };
  if (next.label.length > LABEL_MAX || next.note.length > NOTE_MAX) return null;
  if (!next.label && !next.note && !next.pinned) {
    linkDb.prepare(`DELETE FROM gateway_traffic_labels WHERE gateway_id = ? AND backend = ?`).run(gatewayId, backend);
  } else {
    linkDb.prepare(`
      INSERT INTO gateway_traffic_labels (gateway_id, backend, label, note, pinned) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(gateway_id, backend) DO UPDATE SET label = excluded.label, note = excluded.note, pinned = excluded.pinned
    `).run(gatewayId, backend, next.label, next.note, next.pinned ? 1 : 0);
  }
  return next;
}

/* ── Collector writes ────────────────────────────────────────────────────── */

const insertSample = linkDb.prepare(`
  INSERT OR IGNORE INTO gateway_traffic_samples
    (gateway_id, backend, ts, dur_sec, bytes_in, bytes_out, sessions_cur, sessions_new)
  VALUES (@gatewayId, @backend, @ts, @durSec, @bytesIn, @bytesOut, @sessionsCur, @sessionsNew)
`);

const upsertHourly = linkDb.prepare(`
  INSERT INTO gateway_traffic_hourly
    (gateway_id, backend, bucket_ts, dur_sec, bytes_in, bytes_out, max_in_bps, max_out_bps, sessions_max, sessions_new)
  VALUES (@gatewayId, @backend, @bucketTs, @durSec, @bytesIn, @bytesOut,
          @bytesIn / @durSec, @bytesOut / @durSec, @sessionsCur, @sessionsNew)
  ON CONFLICT(gateway_id, backend, bucket_ts) DO UPDATE SET
    dur_sec = dur_sec + excluded.dur_sec,
    bytes_in = bytes_in + excluded.bytes_in,
    bytes_out = bytes_out + excluded.bytes_out,
    max_in_bps = MAX(max_in_bps, excluded.max_in_bps),
    max_out_bps = MAX(max_out_bps, excluded.max_out_bps),
    sessions_max = MAX(sessions_max, excluded.sessions_max),
    sessions_new = sessions_new + excluded.sessions_new
`);

/** Stores one cycle. `ts` is the end of the measured interval, unix seconds. */
export const saveTrafficCycle = linkDb.transaction(
  (gatewayId: number, ts: number, durSec: number, deltas: TrafficDelta[]): void => {
    // The interval ends at ts, so a sample at exactly HH:00 belongs to the hour before.
    const bucketTs = Math.floor((ts - 1) / 3600) * 3600;
    for (const d of deltas) {
      const row = { gatewayId, ts, durSec, ...d };
      if (insertSample.run(row).changes > 0) upsertHourly.run({ ...row, bucketTs });
    }
  },
);

export function recordTrafficAttempt(gatewayId: number, ts: number, error: string | null): void {
  linkDb.prepare(`
    INSERT INTO gateway_traffic_state (gateway_id, last_attempt_at, last_ok_at, last_error)
    VALUES (@gatewayId, @ts, @okAt, @error)
    ON CONFLICT(gateway_id) DO UPDATE SET
      last_attempt_at = excluded.last_attempt_at,
      last_ok_at = COALESCE(excluded.last_ok_at, last_ok_at),
      last_error = excluded.last_error
  `).run({ gatewayId, ts, okAt: error ? null : ts, error });
}

export function runTrafficRetention(now = Math.floor(Date.now() / 1000)): { raw: number; hourly: number } {
  const raw = linkDb.prepare(`DELETE FROM gateway_traffic_samples WHERE ts < ?`)
    .run(now - RAW_RETENTION_HOURS * 3600).changes;
  const hourly = linkDb.prepare(`DELETE FROM gateway_traffic_hourly WHERE bucket_ts < ?`)
    .run(now - HOURLY_RETENTION_DAYS * 86400).changes;
  return { raw, hourly };
}

/* ── Reads ───────────────────────────────────────────────────────────────── */

export type TrafficState = { lastAttemptAt: number | null; lastOkAt: number | null; lastError: string | null };

export function getTrafficState(gatewayId: number): TrafficState {
  const row = linkDb.prepare(`
    SELECT last_attempt_at AS lastAttemptAt, last_ok_at AS lastOkAt, last_error AS lastError
    FROM gateway_traffic_state WHERE gateway_id = ?
  `).get(gatewayId) as TrafficState | undefined;
  return row ?? { lastAttemptAt: null, lastOkAt: null, lastError: null };
}

export type BackendTraffic = {
  backend: string;
  lastTs: number;
  /** Bytes per second over the last measured interval. */
  inBps: number;
  outBps: number;
  sessionsCur: number;
  hourIn: number;
  hourOut: number;
  dayIn: number;
  dayOut: number;
  /** Fastest single sample within 24h, bytes per second. */
  peakInBps: number;
  peakOutBps: number;
  sessionsDay: number;
};

/**
 * Per-backend totals for the last hour / 24h. A sample that started before the
 * window (after a collection gap) counts only for its part inside the window.
 */
export function listBackendTraffic(gatewayId: number, now: number): BackendTraffic[] {
  return linkDb.prepare(`
    WITH s AS (
      SELECT *,
             MAX(0.0, MIN(1.0, (ts - @hourFrom) / dur_sec)) AS hour_part,
             MAX(0.0, MIN(1.0, (ts - @dayFrom) / dur_sec)) AS day_part
      FROM gateway_traffic_samples
      WHERE gateway_id = @gatewayId AND ts > @dayFrom
    ), totals AS (
      SELECT backend, MAX(ts) AS last_ts,
             CAST(ROUND(SUM(bytes_in * hour_part)) AS INTEGER) AS hour_in,
             CAST(ROUND(SUM(bytes_out * hour_part)) AS INTEGER) AS hour_out,
             CAST(ROUND(SUM(bytes_in * day_part)) AS INTEGER) AS day_in,
             CAST(ROUND(SUM(bytes_out * day_part)) AS INTEGER) AS day_out,
             MAX(bytes_in / dur_sec) AS peak_in,
             MAX(bytes_out / dur_sec) AS peak_out,
             SUM(sessions_new) AS sessions_day
      FROM s GROUP BY backend
    )
    SELECT t.backend, t.last_ts AS lastTs,
           l.bytes_in / l.dur_sec AS inBps, l.bytes_out / l.dur_sec AS outBps,
           l.sessions_cur AS sessionsCur,
           t.hour_in AS hourIn, t.hour_out AS hourOut, t.day_in AS dayIn, t.day_out AS dayOut,
           t.peak_in AS peakInBps, t.peak_out AS peakOutBps, t.sessions_day AS sessionsDay
    FROM totals t
    JOIN gateway_traffic_samples l
      ON l.gateway_id = @gatewayId AND l.backend = t.backend AND l.ts = t.last_ts
    ORDER BY t.day_in + t.day_out DESC, t.backend
  `).all({ gatewayId, hourFrom: now - 3600, dayFrom: now - 86400 }) as BackendTraffic[];
}

/** Start of the earliest stored interval, i.e. since when volumes are known. */
export function trafficCollectedSince(gatewayId: number): number | null {
  const row = linkDb.prepare(`
    SELECT CAST(MIN(ts - dur_sec) AS INTEGER) AS since FROM gateway_traffic_samples WHERE gateway_id = ?
  `).get(gatewayId) as { since: number | null };
  return row.since;
}

export type TrafficRange = "24h" | "7d";

export type TrafficPoint = {
  ts: number;
  /** Average bytes per second in the bucket; null = nothing was measured. */
  inBps: number | null;
  outBps: number | null;
  bytesIn: number;
  bytesOut: number;
};

/** 24h → 5-minute buckets from raw samples, 7d → 1-hour aggregates. */
export function queryTrafficHistory(
  gatewayId: number,
  backend: string,
  range: TrafficRange,
  now: number,
): { bucketSec: number; points: TrafficPoint[] } {
  const bucketSec = range === "24h" ? 300 : 3600;
  const from = Math.floor((now - (range === "24h" ? 86400 : 7 * 86400)) / bucketSec) * bucketSec;
  const rows = (range === "24h"
    ? linkDb.prepare(`
        SELECT CAST((ts - 1) / 300 AS INTEGER) * 300 AS ts,
               SUM(dur_sec) AS dur, SUM(bytes_in) AS bytesIn, SUM(bytes_out) AS bytesOut
        FROM gateway_traffic_samples
        WHERE gateway_id = ? AND backend = ? AND ts > ?
        GROUP BY 1 ORDER BY 1`)
    : linkDb.prepare(`
        SELECT bucket_ts AS ts, dur_sec AS dur, bytes_in AS bytesIn, bytes_out AS bytesOut
        FROM gateway_traffic_hourly
        WHERE gateway_id = ? AND backend = ? AND bucket_ts >= ?
        ORDER BY bucket_ts`)
  ).all(gatewayId, backend, from) as { ts: number; dur: number; bytesIn: number; bytesOut: number }[];
  if (rows.length === 0) return { bucketSec, points: [] };

  // Fill unmeasured buckets with nulls so gaps are visible on the graph. The
  // current bucket may simply not have a sample yet, so it is not a gap.
  const byTs = new Map(rows.map((r) => [r.ts, r]));
  const end = Math.max(rows[rows.length - 1].ts, Math.floor(now / bucketSec) * bucketSec - bucketSec);
  const points: TrafficPoint[] = [];
  for (let ts = rows[0].ts; ts <= end; ts += bucketSec) {
    const r = byTs.get(ts);
    points.push(r
      ? { ts, inBps: r.bytesIn / r.dur, outBps: r.bytesOut / r.dur, bytesIn: r.bytesIn, bytesOut: r.bytesOut }
      : { ts, inBps: null, outBps: null, bytesIn: 0, bytesOut: 0 });
  }
  return { bucketSec, points };
}
