// web/src/pages/admin/gateway/trafficFormat.ts
//
// Names and numbers for the gateway traffic tab.

import { formatBitrate } from "../monitoringFormat";

/**
 * Human names of known routes (i18n keys). Only names confirmed by the owner go
 * here; everything else is shown by its HAProxy backend name.
 */
export const BACKEND_LABEL_KEYS: Record<string, string> = {
  lte_relay_pl: "admin.gateways.traffic.name.lte_relay_pl",
};

/** The route that runs through the CP-limited hosting (Jino). */
export const CP_BACKEND = "lte_relay_pl";

/** API speeds are bytes per second. */
export const formatSpeed = (bytesPerSec: number | null) =>
  formatBitrate(bytesPerSec == null ? null : (bytesPerSec * 8) / 1_000_000);

/** Decimal units, like hosting plans: value + i18n unit suffix. */
export function splitVolume(bytes: number): { value: string; unit: "kb" | "mb" | "gb" | "tb" } {
  const [unit, div] = bytes >= 1e12 ? ["tb", 1e12] as const
    : bytes >= 1e9 ? ["gb", 1e9] as const
    : bytes >= 1e6 ? ["mb", 1e6] as const
    : ["kb", 1e3] as const;
  const v = Math.max(0, bytes) / div;
  return { value: v.toFixed(v === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 2), unit };
}

/** Rough CP estimate; both directions are counted. */
export const estimateCp = (bytes: number, mbPerCp: number) => bytes / 1e6 / mbPerCp;
