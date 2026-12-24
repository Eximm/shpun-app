import crypto from "crypto";
import { clientIpFromRequest } from "../../shared/http/clientIpContext.js";
import {
  createDevice,
  getDeviceByToken,
  getIpPrefix,
  getRecentTrialUsageByIpAndGroup,
  getTrialUsageByDeviceAndGroup,
  getTrialUsageByUserAndGroup,
  insertTrialProtectionEvent,
  markDeviceTrialUsed,
  resetDeviceTrialUsage,
  resetExpiredDeviceTrialUsage,
  touchDevice,
  upsertTrialUsage,
  deleteExpiredTrialUsage,
  countRecentTrialAttemptsByIpPrefix,
  countRecentTrialAttemptsByIpPrefixAndUserAgent,
  countRecentTrialUsageByIpPrefix,
  countRecentDistinctDevicesByIpPrefix,
  countDistinctUsersByIpPrefix,
  getTrialProtectionSetting,
  setTrialProtectionSetting,
} from "./deviceRepo.js";

export type TrialDeviceMode = "off" | "observe" | "enforce";

export type TrialIpPrefixThresholds = {
  ipPrefixUsageThreshold: number;
  ipPrefixAttemptThreshold: number;
  ipPrefixDistinctDevicesThreshold: number;
  ipPrefixUserAgentAttemptThreshold: number;
  ipPrefixDistinctUsersThreshold: number;
};

const DEFAULT_THRESHOLDS: TrialIpPrefixThresholds = {
  ipPrefixUsageThreshold: 2,
  ipPrefixAttemptThreshold: 3,
  ipPrefixDistinctDevicesThreshold: 3,
  ipPrefixUserAgentAttemptThreshold: 2,
  ipPrefixDistinctUsersThreshold: 3,
};
const THRESHOLD_NAMES = Object.keys(DEFAULT_THRESHOLDS) as Array<keyof TrialIpPrefixThresholds>;

let lastCleanupTs = 0;

const TRIAL_DEVICE_MODE_KEY = "device_mode";
const TRIAL_DEVICE_TTL_HOURS_KEY = "device_ttl_hours";

const TRIAL_REQUIRE_VERIFIED_EMAIL_KEY = "require_verified_email";

function nowTs(): number {
  return Math.floor(Date.now() / 1000);
}

function isTrialDeviceMode(v: unknown): v is TrialDeviceMode {
  return v === "off" || v === "observe" || v === "enforce";
}

/**
 * Keeps a local copy of the admin settings. SHM returns them to admins only, so
 * the order route (running with the client's session) and a restarted API must
 * read them from here. Missing or invalid fields leave the stored value as is.
 */
export function saveTrialProtectionSettings(input: {
  mode?: unknown;
  ttlHours?: unknown;
} & { [K in keyof TrialIpPrefixThresholds]?: unknown }) {
  if (isTrialDeviceMode(input.mode)) setTrialProtectionSetting(TRIAL_DEVICE_MODE_KEY, input.mode);

  const ttlHours = Number(input.ttlHours);
  if (Number.isFinite(ttlHours) && ttlHours > 0) {
    setTrialProtectionSetting(TRIAL_DEVICE_TTL_HOURS_KEY, String(ttlHours));
  }

  for (const name of THRESHOLD_NAMES) {
    const value = Number(input[name]);
    if (Number.isFinite(value) && value >= 1) setTrialProtectionSetting(name, String(Math.floor(value)));
  }
}

export function getTrialDeviceMode(): TrialDeviceMode {
  const saved = getTrialProtectionSetting(TRIAL_DEVICE_MODE_KEY);
  if (isTrialDeviceMode(saved)) return saved;

  const raw = String(process.env.TRIAL_DEVICE_MODE ?? "observe").trim().toLowerCase();
  return isTrialDeviceMode(raw) ? raw : "observe";
}

export function getTrialDeviceTtlHours(): number {
  const saved = Number(getTrialProtectionSetting(TRIAL_DEVICE_TTL_HOURS_KEY));
  if (Number.isFinite(saved) && saved > 0) return saved;

  const raw = Number(process.env.TRIAL_DEVICE_TTL_HOURS ?? 72);
  if (!Number.isFinite(raw) || raw <= 0) return 72;
  return raw;
}

export function getTrialIpPrefixThresholds(): TrialIpPrefixThresholds {
  const out = { ...DEFAULT_THRESHOLDS };
  for (const name of THRESHOLD_NAMES) {
    const saved = Number(getTrialProtectionSetting(name));
    if (Number.isFinite(saved) && saved >= 1) out[name] = saved;
  }
  return out;
}

export function getTrialDeviceTtlSeconds(): number {
  return getTrialDeviceTtlHours() * 60 * 60;
}

export function normalizeDeviceToken(v: unknown): string {
  return String(v ?? "").trim().slice(0, 200);
}

function buildFallbackDeviceToken(ip?: string | null, userAgent?: string | null): string {
  const raw = `${ip || ""}|${userAgent || ""}`;
  return "fp_" + crypto.createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

export function getRequestDeviceToken(req: any): string {
  const raw = normalizeDeviceToken(req?.headers?.["x-device-token"]);
  if (raw) return raw;

  const ip = getRequestIp(req);
  const userAgent = getRequestUserAgent(req);

  return buildFallbackDeviceToken(ip, userAgent);
}

export function getRequestIp(req: any): string {
  return clientIpFromRequest(req);
}

export function getRequestUserAgent(req: any): string {
  return String(req?.headers?.["user-agent"] ?? "").trim().slice(0, 500);
}

function cleanupExpiredTrialUsage() {
  const now = nowTs();
  if (now - lastCleanupTs < 60) return;
  lastCleanupTs = now;

  const ttlSeconds = getTrialDeviceTtlSeconds();
  const cutoffTs = now - ttlSeconds;

  resetExpiredDeviceTrialUsage(cutoffTs);
  deleteExpiredTrialUsage(cutoffTs);
}

function isTrialExpired(trialUsedAt: number | null | undefined): boolean {
  if (!trialUsedAt) return false;
  const ttlSeconds = getTrialDeviceTtlSeconds();
  return trialUsedAt < nowTs() - ttlSeconds;
}

export function registerDeviceSeen(input: {
  deviceToken: string;
  ip?: string | null;
  userAgent?: string | null;
}) {
  if (!input.deviceToken) return null;

  cleanupExpiredTrialUsage();

  const now = nowTs();
  const existing = getDeviceByToken(input.deviceToken);

  if (!existing) {
    createDevice({
      deviceToken: input.deviceToken,
      now,
      ip: input.ip,
      userAgent: input.userAgent,
    });
    return getDeviceByToken(input.deviceToken);
  }

  if (isTrialExpired(existing.trial_used_at)) {
    resetDeviceTrialUsage(input.deviceToken);
  }

  touchDevice({
    deviceToken: input.deviceToken,
    now,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  return getDeviceByToken(input.deviceToken);
}

export function hasDeviceUsedTrialInGroup(deviceToken: string, trialGroup: string): boolean {
  if (!deviceToken || !trialGroup) return false;

  cleanupExpiredTrialUsage();

  const row = getTrialUsageByDeviceAndGroup(deviceToken, trialGroup);
  return !!row;
}

export function hasUserUsedTrialInGroup(userId: number | null | undefined, trialGroup: string): boolean {
  if (!userId || !trialGroup) return false;

  cleanupExpiredTrialUsage();

  const row = getTrialUsageByUserAndGroup(userId, trialGroup);
  return !!row;
}

export function hasIpUsedTrialInGroup(input: {
  ip?: string | null;
  deviceToken?: string | null;
  trialGroup: string;
}) {
  const ip = String(input.ip ?? "").trim();
  const deviceToken = String(input.deviceToken ?? "").trim();

  if (!ip || !input.trialGroup) return null;

  cleanupExpiredTrialUsage();

  const sinceTs = nowTs() - getTrialDeviceTtlSeconds();

  return getRecentTrialUsageByIpAndGroup({
    ip,
    trialGroup: input.trialGroup,
    sinceTs,
    excludeDeviceToken: deviceToken || null,
  });
}

export function getTrialRiskProfile(input: {
  ip?: string | null;
  userAgent?: string | null;
  deviceToken?: string | null;
  trialGroup: string;
  ipPrefixUsageThreshold?: number;
  ipPrefixAttemptThreshold?: number;
  ipPrefixDistinctDevicesThreshold?: number;
  ipPrefixUserAgentAttemptThreshold?: number;
  ipPrefixDistinctUsersThreshold?: number;
}) {
  const ip = String(input.ip ?? "").trim();
  const userAgent = String(input.userAgent ?? "").trim();
  const deviceToken = String(input.deviceToken ?? "").trim();
  const trialGroup = String(input.trialGroup ?? "").trim();

  const ttlSeconds = getTrialDeviceTtlSeconds();
  const sinceTs = nowTs() - ttlSeconds;
  const ipPrefix = getIpPrefix(ip);

  const usageThreshold = Math.max(2, Number(input.ipPrefixUsageThreshold ?? 2) || 2);
  const attemptThreshold = Math.max(3, Number(input.ipPrefixAttemptThreshold ?? 3) || 3);
  const distinctDevicesThreshold = Math.max(3, Number(input.ipPrefixDistinctDevicesThreshold ?? 3) || 3);
  const uaAttemptThreshold = Math.max(2, Number(input.ipPrefixUserAgentAttemptThreshold ?? 2) || 2);
  const distinctUsersThreshold = Math.max(3, Number(input.ipPrefixDistinctUsersThreshold ?? 3) || 3);

  const exactIpReuseRow =
    ip && trialGroup ? hasIpUsedTrialInGroup({ ip, deviceToken, trialGroup }) : null;

  const ipPrefixUsageCount =
    ipPrefix && trialGroup
      ? countRecentTrialUsageByIpPrefix({
          ipPrefix,
          trialGroup,
          sinceTs,
          excludeDeviceToken: deviceToken || null,
        })
      : 0;

  const ipPrefixAttemptCount = ipPrefix
    ? countRecentTrialAttemptsByIpPrefix({
        ipPrefix,
        sinceTs,
        trialGroup: trialGroup || null,
      })
    : 0;

  const ipPrefixDistinctDevices = ipPrefix
    ? countRecentDistinctDevicesByIpPrefix({
        ipPrefix,
        sinceTs,
      })
    : 0;

  const ipPrefixUserAgentAttemptCount =
    ipPrefix && userAgent
      ? countRecentTrialAttemptsByIpPrefixAndUserAgent({
          ipPrefix,
          userAgent,
          sinceTs,
          trialGroup: trialGroup || null,
        })
      : 0;

  const ipPrefixDistinctUsers = ipPrefix
    ? countDistinctUsersByIpPrefix({
        ipPrefix,
        sinceTs,
        trialGroup: trialGroup || null,
      })
    : 0;

  const ipPrefixUsageMatched = ipPrefixUsageCount >= usageThreshold;
  const ipPrefixAttemptMatched = ipPrefixAttemptCount >= attemptThreshold;
  const ipPrefixDistinctDevicesMatched = ipPrefixDistinctDevices >= distinctDevicesThreshold;
  const ipPrefixUserAgentMatched = ipPrefixUserAgentAttemptCount >= uaAttemptThreshold;
  const ipPrefixDistinctUsersMatched = ipPrefixDistinctUsers >= distinctUsersThreshold;

  const mediumSignals = [
    ipPrefixUsageMatched,
    ipPrefixAttemptMatched,
    ipPrefixDistinctDevicesMatched,
    ipPrefixUserAgentMatched,
    ipPrefixDistinctUsersMatched,
  ].filter(Boolean).length;

  const highRisk =
    !!exactIpReuseRow ||
    ipPrefixDistinctUsersMatched ||
    mediumSignals >= 2 ||
    (ipPrefixUsageMatched && ipPrefixUserAgentMatched);

  return {
    exactIpReuseRow,
    ipPrefix,
    mediumSignals,
    highRisk,
    ipPrefixUsageCount,
    ipPrefixUsageThreshold: usageThreshold,
    ipPrefixUsageMatched,
    ipPrefixAttemptCount,
    ipPrefixAttemptThreshold: attemptThreshold,
    ipPrefixAttemptMatched,
    ipPrefixDistinctDevices,
    ipPrefixDistinctDevicesThreshold: distinctDevicesThreshold,
    ipPrefixDistinctDevicesMatched,
    ipPrefixUserAgentAttemptCount,
    ipPrefixUserAgentAttemptThreshold: uaAttemptThreshold,
    ipPrefixUserAgentMatched,
    ipPrefixDistinctUsers,
    ipPrefixDistinctUsersThreshold: distinctUsersThreshold,
    ipPrefixDistinctUsersMatched,
  };
}

export function rememberTrialUsedInGroup(input: {
  deviceToken: string;
  trialGroup: string;
  userId?: number | null;
  serviceId?: number | null;
}) {
  if (!input.deviceToken || !input.trialGroup) return;

  upsertTrialUsage({
    deviceToken: input.deviceToken,
    trialGroup: input.trialGroup,
    usedAt: nowTs(),
    userId: input.userId ?? null,
    serviceId: input.serviceId ?? null,
  });
}

export function hasDeviceUsedTrial(deviceToken: string): boolean {
  if (!deviceToken) return false;

  cleanupExpiredTrialUsage();

  const row = getDeviceByToken(deviceToken);
  if (!row?.trial_used_at) return false;

  if (isTrialExpired(row.trial_used_at)) {
    resetDeviceTrialUsage(deviceToken);
    return false;
  }

  return true;
}

export function rememberTrialUsed(input: {
  deviceToken: string;
  userId?: number | null;
}) {
  if (!input.deviceToken) return;

  const now = nowTs();
  markDeviceTrialUsed({
    deviceToken: input.deviceToken,
    now,
    userId: input.userId ?? null,
  });
}

export function isDeviceManuallyBlocked(deviceToken: string): boolean {
  if (!deviceToken) return false;
  const row = getDeviceByToken(deviceToken);
  return Number(row?.is_blocked ?? 0) === 1;
}

export function logTrialEvent(input: {
  deviceToken?: string | null;
  userId?: number | null;
  ip?: string | null;
  userAgent?: string | null;
  eventType: string;
  decision: "allow" | "observe" | "block";
  reason?: string | null;
  meta?: unknown;
}) {
  insertTrialProtectionEvent({
    createdAt: nowTs(),
    deviceToken: input.deviceToken ?? null,
    userId: input.userId ?? null,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    eventType: input.eventType,
    decision: input.decision,
    reason: input.reason ?? null,
    metaJson: input.meta == null ? null : JSON.stringify(input.meta),
  });
}

export function getTrialRequireVerifiedEmail(): boolean {
  const raw = getTrialProtectionSetting(TRIAL_REQUIRE_VERIFIED_EMAIL_KEY);
  return raw === "1" || raw === "true";
}

export function setTrialRequireVerifiedEmail(enabled: boolean) {
  setTrialProtectionSetting(TRIAL_REQUIRE_VERIFIED_EMAIL_KEY, enabled ? "1" : "0");
}
