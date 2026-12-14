// FILE: api/src/modules/services/routes.ts
import { flexName, isFlexParent, renameFlex } from "./flexNames.js";
import { registerEasy } from "./easy.js";
import { publicReturnBonus } from "../user/returnBonus.js";
import type { FastifyInstance } from "fastify";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { parseShmPeriod } from "../../shared/shm/period.js";
import {
  shmCreateServiceOrder,
  shmShpunAppReturnBonus,
  shmShpunAppPromoOpportunities,
  shmDeleteUserService,
  shmGetServiceOrder,
  shmGetUserServices,
  shmShpunAppConnectGet,
  shmShpunAppOrderRulesGet,
  shmShpunAppRouterBind,
  shmShpunAppRouterList,
  shmShpunAppRouterUnbind,
  shmShpunAppTemplate,
  shmStopUserService,
  shmStorageManageGetText,
  shmShpunAppAdminSettingsGet,
} from "../../shared/shm/shmClient.js";

import {
  getRequestDeviceToken,
  getRequestIp,
  getRequestUserAgent,
  getTrialDeviceMode,
  getTrialRequireVerifiedEmail,
  setTrialRequireVerifiedEmail,
  hasDeviceUsedTrialInGroup,
  hasUserUsedTrialInGroup,
  getTrialRiskProfile,
  rememberTrialUsedInGroup,
  logTrialEvent,
  registerDeviceSeen,
  isDeviceManuallyBlocked,
} from "../device/deviceService.js";

import { listServiceCategories } from "../../shared/linkdb/serviceCategoriesRepo.js";
import { validateRegistrationEmailBasic } from "../../shared/utils/email.js";
import { readCurrentEmail as readTrialEmailState } from "../../shared/shm/userEmail.js";
import {
  remnawaveDeleteUserHwidDevice,
  remnawaveGetUserHwidDevices,
} from "../../shared/remnawave/remnawaveClient.js";

function mapStatus(raw?: string) {
  const s = String(raw || "").toUpperCase();
  if (s === "ACTIVE") return "active";
  if (s === "BLOCK") return "blocked";
  if (s === "PROGRESS") return "pending";
  if (s === "NOT PAID") return "not_paid";
  if (s === "REMOVED") return "removed";
  if (s === "ERROR") return "error";
  return "init";
}

function toIso(d: any): string | null {
  if (!d) return null;
  const t = Date.parse(String(d));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function calcDaysLeft(iso: string | null) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const diff = t - Date.now();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

function pickPrice(x: any) {
  const cost = Number(x?.cost ?? 0);
  return Number.isFinite(cost) && cost >= 0 ? cost : 0;
}

function pickPeriodRaw(p: any) {
  const raw = p === null || p === undefined ? "" : String(p);
  return raw.trim();
}

function isRouterSubscriptionCategory(category: string) {
  const c = String(category || "").trim().toLowerCase();
  return c === "marzban-r" || c === "remnawave-r";
}

function remnawaveUsernameForService(category: string, usi: number) {
  const normalized = String(category || "").trim().toLowerCase();
  if (isRouterSubscriptionCategory(normalized)) return null;
  return `${normalized.includes("wl") ? "uswl" : "us"}_${usi}`;
}

function isRemnawaveUsername(value: unknown) {
  return /^(us|uswl)_[0-9]+$/.test(String(value ?? "").trim());
}

function remnawaveUsernameFromSubscriptionUrl(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";

  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").map((x) => x.trim()).filter(Boolean);
    const token = segments[segments.length - 1] || "";
    return cleanSubscriptionToken(token);
  } catch {
    return cleanSubscriptionToken(raw.split("/").filter(Boolean).pop() || raw);
  }
}

async function resolveRemnawaveUsernameFromBilling(shmSessionId: string, usi: number) {
  const r = await shmShpunAppConnectGet(shmSessionId, usi, "marzban");
  const j: any = r.json ?? {};
  if (!r.ok || (j?.ok ?? 0) !== 1) return "";

  return remnawaveUsernameFromSubscriptionUrl(
    j?.username
      ?? j?.remnawave_username
      ?? j?.remnawaveUser
      ?? j?.subscription_username
      ?? j?.subscription_url
      ?? j?.subscriptionUrl,
  );
}

async function resolveOwnedRemnawaveUser(shmSessionId: string, usi: number) {
  const service = await loadUserServiceByUsi(shmSessionId, usi);
  if (!service.ok) return { ok: false as const, status: service.status, error: "service_lookup_failed" };
  if (!service.item) return { ok: false as const, status: 404, error: "service_not_found" };

  const category = String(service.item?.service?.category ?? service.item?.category ?? "");
  const title = service.item?.service?.name ?? service.item?.name ?? "";
  const candidates = [
    await resolveRemnawaveUsernameFromBilling(shmSessionId, usi),
    remnawaveUsernameForService(category, usi),
  ].map((x) => String(x ?? "").trim()).filter(isRemnawaveUsername);
  const usernames = Array.from(new Set(candidates));
  const username = usernames[0];
  if (!username) return { ok: false as const, status: 400, error: "hwid_not_available" };

  return {
    ok: true as const,
    username,
    usernames,
    debug: {
      user_service_id: usi,
      category,
      title: String(title || ""),
      parent: service.item?.parent ?? null,
    },
  };
}

async function readDeviceCandidates(ownedUser: {username:string; usernames:string[]}) {
  let result = await remnawaveGetUserHwidDevices(ownedUser.username);
  for (const username of ownedUser.usernames.slice(1)) {
    const currentDevices = Array.isArray(result.devices) ? result.devices : [];
    if (result.ok && currentDevices.length > 0) break;
    const next = await remnawaveGetUserHwidDevices(username);
    const nextDevices = Array.isArray(next.devices) ? next.devices : [];
    if (!result.ok || nextDevices.length > currentDevices.length) {
      result = next;
    }
  }
  return result;
}

// Internal reader. Only the caller's own service may supply a panel username.
export async function readOwnedServiceDevices(shmSessionId: string, usi: number) {
  const user = await resolveOwnedRemnawaveUser(shmSessionId, usi);
  if (!user.ok) throw Error("Service unavailable");
  return readDeviceCandidates(user);
}

const MARZBAN_DIRECT_BASE = "https://sub.netget.online/";
const MARZBAN_MIRROR_BASE = "https://cdn.netget.online/";

function safeDecodeUriPart(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function cleanSubscriptionToken(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  return safeDecodeUriPart(raw)
    .split("#")[0]
    .split("?")[0]
    .replace(/^\/+|\/+$/g, "")
    .trim();
}

function mirrorUrlFromSubscription(subscriptionUrl: string, base = MARZBAN_MIRROR_BASE) {
  const raw = String(subscriptionUrl || "").trim();
  if (!raw) return null;

  let token = "";

  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const subIdx = segments.findIndex((part) => part.toLowerCase() === "sub");

    if (subIdx >= 0) token = segments[subIdx + 1] ?? "";
    if (!token) {
      token = url.searchParams.get("token")
        ?? url.searchParams.get("key")
        ?? url.searchParams.get("id")
        ?? "";
    }
    if (!token && segments.length === 1 && ["mirepo.space", "netget.online", "sub.netget.online", "cdn.netget.online"].includes(url.hostname)) {
      token = segments[0];
    }
    if (!token && /sub|subscribe|subscription/i.test(url.pathname)) {
      token = segments[segments.length - 1] ?? "";
    }
  } catch {
    const m = raw.match(/\/sub\/([^?#/]+)/i);
    token = m?.[1] ?? "";
  }

  const cleanToken = cleanSubscriptionToken(token);
  if (!cleanToken) return null;

  const mirror = new URL(base);
  mirror.pathname = `/${encodeURIComponent(cleanToken)}`;
  return mirror.toString();
}

function unwrapUsObject(json: any): any | null {
  const data = json?.data ?? json;
  if (Array.isArray(data)) return data[0] ?? null;
  if (data && typeof data === "object") return data;
  return null;
}

function ensureAuthed(req: any, reply: any): string | null {
  const session = getSessionFromRequest(req as any);
  const shmSessionId = session?.shmSessionId || null;
  if (!shmSessionId) {
    reply.code(401).send({ ok: false, error: "not_authenticated" });
    return null;
  }
  return shmSessionId;
}

function getSessionUserId(req: any): number | null {
  const session = getSessionFromRequest(req as any);
  const raw = session?.userId ?? null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function loadUserServiceByUsi(shmSessionId: string, usi: number) {
  const r = await shmGetUserServices(shmSessionId, { limit: 50, offset: 0, filter: {} });
  if (!r.ok) {
    return { ok: false as const, status: r.status, json: r.json, text: r.text };
  }
  const raw = (r.json as any)?.data ?? [];
  const list = Array.isArray(raw) ? raw : [];
  const found = list.find((x: any) => Number(x?.user_service_id ?? 0) === usi) ?? null;
  return { ok: true as const, item: found };
}

function isDebug(req: any) {
  const q = (req.query ?? {}) as any;
  const v = String(q?.debug ?? "").trim();
  return v === "1" || v.toLowerCase() === "true" || v.toLowerCase() === "yes";
}

function normalizeProfileText(text: string) {
  if (!text) return "";
  let t = text;
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  t = t.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  return t;
}

function parseHoursFromHumanPeriod(human: string): number | null {
  const s = String(human || "").trim().toLowerCase();
  if (!s) return null;

  const m = s.match(/(\d+(?:[.,]\d+)?)/);
  if (!m) return null;

  const value = Number(String(m[1]).replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;

  if (s.includes("ч")) return value;
  if (s.includes("hour")) return value;
  if (s.includes("day") || s.includes("д")) return value * 24;
  if (s.includes("week") || s.includes("нед")) return value * 24 * 7;
  if (s.includes("month") || s.includes("мес")) return value * 24 * 30;
  if (s.includes("year") || s.includes("год") || s.includes("лет")) return value * 24 * 365;

  return null;
}

function boolFromAny(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  const s = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on", "enabled"].includes(s)) return true;
  if (["0", "false", "no", "off", "disabled"].includes(s)) return false;
  return fallback;
}

function parseConfigObject(value: unknown): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, any>;
  }
  if (typeof value !== "string") return {};
  const s = value.trim();
  if (!s || !s.startsWith("{")) return {};
  try {
    const parsed = JSON.parse(s);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function containsTrialMarker(value: unknown): boolean {
  const s = String(value ?? "").trim().toLowerCase();
  if (!s) return false;
  return /\b(test|trial|demo)\b/i.test(s)
    || s.includes("тест")
    || s.includes("пробн")
    || s.includes("триал")
    || s.includes("демо");
}

function isTrialServiceCandidate(x: any) {
  const title = String(x?.name ?? "");
  const descr = String(x?.descr ?? "");
  const category = String(x?.category ?? "").trim();
  const config = parseConfigObject(x?.config);
  const periodRaw = pickPeriodRaw(x?.period);
  const parsed = parseShmPeriod(periodRaw);
  const periodHuman = String(parsed?.human ?? "").trim();
  const periodHours = parsed.months > 0
    ? parsed.months * 30 * 24 + parsed.days * 24 + parsed.hours
    : parsed.days * 24 + parsed.hours;
  const periodHoursFallback = periodHours > 0 ? periodHours : parseHoursFromHumanPeriod(periodHuman);
  const price = pickPrice(x);

  const hasTrialMarker = containsTrialMarker(title)
    || containsTrialMarker(descr)
    || containsTrialMarker(category)
    || containsTrialMarker((config as any)?.kind)
    || containsTrialMarker((config as any)?.type)
    || containsTrialMarker((config as any)?.tag);
  const hasExplicitTrialFlag = boolFromAny((config as any)?.trial, false)
    || boolFromAny((config as any)?.is_trial, false)
    || boolFromAny((config as any)?.isTrial, false)
    || boolFromAny((config as any)?.test, false)
    || boolFromAny((config as any)?.is_test, false)
    || boolFromAny((config as any)?.isTest, false);
  const isShortPeriod = periodHoursFallback != null ? periodHoursFallback <= 24 : false;
  const explicitTrialGroup = String(
    (config as any)?.trial_group ?? (config as any)?.trialGroup ?? ""
  ).trim();
  const trialGroup = category || explicitTrialGroup || "trial";

  return {
    isTrialService: hasExplicitTrialFlag || hasTrialMarker,
    trialGroup,
    trialMeta: {
      title,
      descr,
      category: category || null,
      trialGroup,
      periodRaw,
      periodHuman,
      periodHours: periodHoursFallback,
      price,
      hasTrialMarker,
      hasExplicitTrialFlag,
      isShortPeriod,
    },
  };
}

function candidateFromUserService(x: any) {
  const service = x?.service && typeof x.service === "object" ? x.service : {};
  return {
    ...service,
    name: service?.name ?? x?.name ?? x?.title,
    descr: service?.descr ?? service?.description ?? x?.descr ?? x?.description,
    category: service?.category ?? x?.category,
    config: service?.config ?? x?.config,
    period: service?.period ?? x?.period,
    cost: service?.cost ?? x?.cost,
  };
}

function isRemovedUserService(x: any) {
  const status = String(x?.status ?? "").trim().toUpperCase();
  return status === "REMOVED" || status === "DELETE" || status === "DELETED";
}

function findExistingTrialUserService(userServices: any[], trialGroup: string | null) {
  for (const item of userServices) {
    if (!item || isRemovedUserService(item)) continue;

    const trialInfo = isTrialServiceCandidate(candidateFromUserService(item));
    if (!trialInfo.isTrialService) continue;

    if (!trialGroup || !trialInfo.trialGroup || trialInfo.trialGroup === trialGroup) {
      return item;
    }
  }

  return null;
}

function serviceConflictPayload(x: any) {
  if (!x || typeof x !== "object") return null;
  const service = x?.service && typeof x.service === "object" ? x.service : {};
  const userServiceId = Number(x?.user_service_id ?? x?.userServiceId ?? 0) || 0;
  const serviceId = Number(x?.service_id ?? service?.service_id ?? 0) || 0;
  const title = String(service?.name ?? x?.name ?? x?.title ?? "").trim();
  const category = String(service?.category ?? x?.category ?? "").trim();
  const statusRaw = String(x?.status ?? "").trim();
  const status = mapStatus(statusRaw);
  const price = pickPrice(service?.cost != null ? service : x);

  return {
    userServiceId,
    serviceId,
    title: title || (userServiceId ? `#${userServiceId}` : ""),
    category,
    status,
    statusRaw,
    price,
  };
}

/* ============================================================
   Clean error helpers (no tech codes in UX)
============================================================ */

function sendNotAuthenticated(reply: any) {
  return reply.code(401).send({ ok: false, error: "not_authenticated" });
}

function sendShmError(
  reply: any,
  opts: {
    httpCode?: number;
    status?: number;
    details?: any;
    debug?: boolean;
    message?: string;
  }
) {
  return reply.code(opts.httpCode ?? 502).send({
    ok: false,
    error: "shm_error",
    message: opts.message ?? "Не удалось обновить данные. Попробуйте ещё раз чуть позже.",
    status: opts.status,
    details: opts.debug ? opts.details : undefined,
  });
}

function sendTemplateError(
  reply: any,
  opts: {
    httpCode?: number;
    status?: number;
    details?: any;
    debug?: boolean;
    message?: string;
  }
) {
  return reply.code(opts.httpCode ?? 502).send({
    ok: false,
    error: "shm_template_failed",
    message: opts.message ?? "Не удалось выполнить операцию. Попробуйте ещё раз чуть позже.",
    status: opts.status,
    details: opts.debug ? opts.details : undefined,
  });
}

function sendStorageError(
  reply: any,
  opts: {
    httpCode?: number;
    status?: number;
    details?: any;
    debug?: boolean;
    message?: string;
  }
) {
  return reply.code(opts.httpCode ?? 502).send({
    ok: false,
    error: "shm_storage_failed",
    message: opts.message ?? "Не удалось получить данные для подключения. Попробуйте ещё раз.",
    status: opts.status,
    details: opts.debug ? opts.details : undefined,
  });
}

/* ============================================================
   Routes
============================================================ */

function subscriptionLinks(raw: string) {
  const subscriptionUrl = mirrorUrlFromSubscription(raw, MARZBAN_DIRECT_BASE) ?? raw;
  return { subscriptionUrl, subscriptionUrlMirror: mirrorUrlFromSubscription(subscriptionUrl) };
}

export async function servicesRoutes(app: FastifyInstance) {
  const easy = await registerEasy(app, subscriptionLinks,
    [MARZBAN_DIRECT_BASE, MARZBAN_MIRROR_BASE].map(base=>new URL(base).hostname));
  app.put("/services/:usi/name", {bodyLimit:1024}, async (req,reply)=>{
    reply.header("Cache-Control","private, no-store");
    const origins=(process.env.APP_ORIGIN || "").split(",").map(v=>v.trim()).filter(Boolean);
    if (!req.headers.origin || !origins.includes(req.headers.origin) ||
        req.headers["x-flex-name"]!=="1" || req.headers["content-type"]?.split(";")[0].trim()!=="application/json") {
      return reply.code(403).send({ok:false,error:"forbidden"});
    }
    const session=getSessionFromRequest(req);
    const owner=Number(session?.shmUserId);
    if (!session?.shmSessionId || !Number.isSafeInteger(owner) || owner<=0) return sendNotAuthenticated(reply);
    const valid=()=>{
      const current=getSessionFromRequest(req);
      return current?.shmUserId===owner && current.shmSessionId===session.shmSessionId;
    };
    const {usi}=req.params as {usi:string};
    if (!/^[1-9][0-9]*$/.test(usi)) return reply.code(400).send({ok:false,error:"bad_request"});
    const result=await renameFlex({owner,billing:session.shmSessionId,valid},Number(usi),req.body);
    if (result.status===200) return reply.send({ok:true,...result.name});
    if (result.status===401) return sendNotAuthenticated(reply);
    return reply.code(result.status).send({ok:false,error:result.status===409 ? "name_changed" : "name_unavailable"});
  });

  app.get("/services", async (req, reply) => {
    reply.header("Cache-Control","private, no-store");
    const session = getSessionFromRequest(req);
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const r = await shmGetUserServices(shmSessionId, {
      limit: 50,
      offset: 0,
      filter: {},
    });

    if (!r.ok) {
      if (r.status === 401 || r.status === 403) return sendNotAuthenticated(reply);
      return sendShmError(reply, {
        status: r.status,
        details: r.json ?? r.text,
        debug,
        message: "Не удалось загрузить список услуг. Попробуйте ещё раз.",
      });
    }

    const raw = (r.json as any)?.data ?? [];
    const list = Array.isArray(raw) ? raw : [];

    const items = list.map((us: any) => {
      const svc = us?.service ?? {};
      const expireAt = toIso(us?.expire);
      const createdAt = toIso(us?.created);

      return {
        userServiceId: Number(us?.user_service_id ?? 0) || 0,
        serviceId: Number(us?.service_id ?? 0) || 0,
        title: String(svc?.name ?? "Service"),
        descr: String(svc?.descr ?? ""),
        category: String(svc?.category ?? ""),
        status: mapStatus(us?.status),
        statusRaw: String(us?.status ?? ""),
        createdAt,
        expireAt,
        daysLeft: calcDaysLeft(expireAt),
        nextServiceId: us?.next != null ? Number(us.next) || null : null,
        autoBill: us?.auto_bill === 1 || us?.auto_bill === "1",
        price: Number(svc?.cost ?? 0) || 0,
        periodMonths: Number(svc?.period ?? 1) || 1,
        currency: "RUB",
        parent: us?.parent != null ? Number(us.parent) || null : null,
      };
    });

    const owner=Number(session?.shmUserId);
    const current=getSessionFromRequest(req);
    if (current?.shmSessionId!==shmSessionId || current?.shmUserId!==session?.shmUserId) return sendNotAuthenticated(reply);
    if (Number.isSafeInteger(owner) && owner>0) {
      for (const item of items) {
        if (isFlexParent(item)) Object.assign(item,flexName(owner,item.userServiceId));
      }
    }
    if (easy.enabled(Number(session?.shmUserId ?? session?.userId))) {
      for (const item of items) {
        if (item.category !== "remnawave" || item.parent || item.status !== "active") continue;
        const children = items.filter((c: any) => c.parent === item.userServiceId && c.category === "remnawave-wl");
        if (children.length === 1 && children[0].status === "active") Object.assign(item, { easyApk: true, ...(easy.binding && { easyBinding: true }) });
      }
    }

    const summary = {
      total: items.length,
      active: items.filter((x) => x.status === "active").length,
      blocked: items.filter((x) => x.status === "blocked").length,
      pending: items.filter((x) => x.status === "pending").length,
      notPaid: items.filter((x) => x.status === "not_paid").length,
      expiringSoon: items.filter((x) => (x.daysLeft ?? 999) >= 0 && (x.daysLeft ?? 999) <= 7).length,
      monthlyCost: items
        .filter((x) => x.status === "active" || x.status === "pending" || x.status === "not_paid")
        .reduce((s, x) => s + (x.price || 0), 0),
      currency: "RUB",
    };

    return reply.send({ ok: true, items, summary });
  });

  app.post("/services/:usi/stop", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) {
      return sendShmError(reply, {
        status: svc.status,
        details: svc.json ?? svc.text,
        debug,
        message: "Не удалось обновить статус услуги. Попробуйте ещё раз.",
      });
    }
    if (!svc.item) {
      return reply.code(404).send({ ok: false, error: "service_not_found" });
    }

    const statusRaw = String(svc.item?.status ?? "");
    const statusUi = mapStatus(statusRaw);

    if (statusUi === "pending" || statusUi === "init") {
      return reply.code(409).send({
        ok: false,
        error: "service_not_ready",
        status: statusRaw,
        message: "Услуга ещё не готова. Попробуйте позже.",
      });
    }

    if (statusUi === "removed") return reply.send({ ok: true, stopped: false, already: "removed", usi });
    if (statusUi === "blocked" || statusUi === "not_paid" || statusUi === "error") {
      return reply.send({ ok: true, stopped: false, already: statusUi, usi });
    }

    const r = await shmStopUserService(shmSessionId, usi);

    if (!r.ok) {
      if (r.status === 401 || r.status === 403) return sendNotAuthenticated(reply);
      return sendShmError(reply, {
        status: r.status,
        details: r.json ?? r.text,
        debug,
        message: "Не удалось остановить услугу. Попробуйте ещё раз.",
      });
    }

    return reply.send({ ok: true, stopped: true, usi });
  });

  app.delete("/services/:usi", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) {
      return sendShmError(reply, {
        status: svc.status,
        details: svc.json ?? svc.text,
        debug,
        message: "Не удалось обновить данные услуги. Попробуйте ещё раз.",
      });
    }
    if (!svc.item) {
      return reply.code(404).send({ ok: false, error: "service_not_found" });
    }

    const r = await shmDeleteUserService(shmSessionId, usi);

    if (!r.ok) {
      if (r.status === 401 || r.status === 403) return sendNotAuthenticated(reply);
      return sendShmError(reply, {
        status: r.status,
        details: r.json ?? r.text,
        debug,
        message: "Не удалось удалить услугу. Попробуйте ещё раз.",
      });
    }

    return reply.send({ ok: true, removed: true, usi });
  });

  app.get("/services/:usi/connect/:kind", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    const kind = String((req.params as any)?.kind ?? "").trim().toLowerCase();

    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }
    if (!kind) return reply.code(400).send({ ok: false, error: "bad_request", details: "kind_required" });

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) {
      return sendShmError(reply, {
        status: svc.status,
        details: svc.json ?? svc.text,
        debug,
        message: "Не удалось получить данные услуги. Попробуйте ещё раз.",
      });
    }
    if (!svc.item) return reply.code(404).send({ ok: false, error: "service_not_found" });

    const statusRaw = String(svc.item?.status ?? "");
    const category = String(svc.item?.service?.category ?? svc.item?.category ?? "");

    if (String(statusRaw).toUpperCase() !== "ACTIVE") {
      return reply.code(409).send({ ok: false, error: "service_not_ready", status: statusRaw, message: "Услуга ещё не готова." });
    }

    if (kind === "marzban") {
      const r = await shmShpunAppConnectGet(shmSessionId, usi, "marzban");
      const j: any = r.json ?? {};

      if (!r.ok) {
        return sendTemplateError(reply, {
          status: r.status,
          debug,
          details: { text: r.text, json: r.json },
          message: "Не удалось получить данные подключения. Попробуйте ещё раз.",
        });
      }
      if ((j?.ok ?? 0) !== 1) {
        return reply.code(400).send({
          ok: false,
          error: j?.error || "connect_get_failed",
          message: "Не удалось получить данные подключения. Попробуйте ещё раз.",
          details: debug ? j : undefined,
        });
      }

      const originalSubscriptionUrl = String(j?.subscription_url ?? "").trim();
      const { subscriptionUrl, subscriptionUrlMirror } = subscriptionLinks(originalSubscriptionUrl);
      if (!subscriptionUrl) {
        return reply.code(502).send({
          ok: false,
          error: "connect_payload_empty",
          message: "Не удалось получить данные подключения. Попробуйте ещё раз.",
          details: debug ? { kind, category, template_response: j } : undefined,
        });
      }

      if (debug) {
        return reply.send({
          ok: true,
          kind,
          usi,
          category,
          subscriptionUrl,
          subscriptionUrlMirror,
          debug: { template_response: j },
        });
      }

      return reply.send({ ok: true, kind, subscriptionUrl, subscriptionUrlMirror });
    }

    if (kind === "amneziawg") {
      const storageName = `vpn${usi}`;
      const r = await shmStorageManageGetText(shmSessionId, storageName);

      if (!r.ok) {
        if (r.status === 401 || r.status === 403) return sendNotAuthenticated(reply);
        return sendStorageError(reply, {
          status: r.status,
          debug,
          details: { text: r.text, json: r.json },
          message: "Не удалось получить конфигурацию. Попробуйте ещё раз.",
        });
      }

      const configText = normalizeProfileText(String(r.text ?? ""));
      if (!configText) {
        return reply.code(502).send({
          ok: false,
          error: "config_empty",
          message: "Конфигурация пуста. Попробуйте ещё раз.",
          details: debug ? { storageName } : undefined,
        });
      }

      if (debug) {
        return reply.send({
          ok: true,
          kind,
          usi,
          category,
          storageName,
          configName: `${storageName}.conf`,
          configText,
        });
      }

      return reply.send({
        ok: true,
        kind,
        configName: `${storageName}.conf`,
        configText,
      });
    }

    return reply.code(400).send({ ok: false, error: "unknown_kind", details: kind, message: "Неизвестный тип подключения." });
  });

  app.get("/services/:usi/devices", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);
    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request" });
    }

    try {
      const ownedUser = await resolveOwnedRemnawaveUser(shmSessionId, usi);
      if (!ownedUser.ok) {
        return reply.code(ownedUser.status).send({
          ok: false,
          error: ownedUser.error,
          message: ownedUser.error === "hwid_not_available"
            ? "Управление устройствами для этой услуги не требуется."
            : "Не удалось получить список устройств. Попробуйте ещё раз.",
        });
      }

      const result = await readDeviceCandidates(ownedUser);
      if (!result.ok) {
        return reply.code(result.error === "user_not_found" ? 404 : 502).send({
          ok: false,
          error: result.error || "devices_load_failed",
          message: "Не удалось получить список устройств. Попробуйте ещё раз.",
        });
      }

      const devices = Array.isArray(result.devices) ? result.devices : [];
      req.log.info({
        usi,
        usernames: ownedUser.usernames,
        devices: devices.length,
        limit: typeof result.limit === "number" ? result.limit : null,
      }, "Loaded Remnawave devices");
      return reply.send({
        ok: true,
        limit: typeof result.limit === "number" ? result.limit : null,
        total: devices.length,
        devices,
        debug: debug ? { username: ownedUser.username, usernames: ownedUser.usernames, service: ownedUser.debug } : undefined,
      });
    } catch (error: any) {
      req.log.error({ err: error, usi }, "Failed to load Remnawave devices");
      return reply.code(502).send({
        ok: false,
        error: String(error?.message || "") === "remnawave_hwid_ssh_not_configured"
          ? "remnawave_hwid_ssh_not_configured"
          : "devices_load_failed",
        message: "Не удалось получить список устройств. Попробуйте ещё раз.",
      });
    }
  });

  app.delete("/services/:usi/devices", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const usi = Number((req.params as any)?.usi ?? 0);
    const hwid = String((req.body as any)?.hwid ?? "").trim();
    if (!usi || !Number.isFinite(usi) || !hwid || hwid.length > 512) {
      return reply.code(400).send({ ok: false, error: "bad_request" });
    }

    try {
      const ownedUser = await resolveOwnedRemnawaveUser(shmSessionId, usi);
      if (!ownedUser.ok) {
        return reply.code(ownedUser.status).send({
          ok: false,
          error: ownedUser.error,
          message: "Не удалось удалить устройство. Попробуйте ещё раз.",
        });
      }

      let result = await remnawaveDeleteUserHwidDevice(ownedUser.username, hwid);
      if (!result.ok || !result.removed) {
        for (const username of ownedUser.usernames.slice(1)) {
          const next = await remnawaveDeleteUserHwidDevice(username, hwid);
          if (next.ok && next.removed) {
            result = next;
            break;
          }
          if (result.error === "user_not_found" && next.error !== "user_not_found") {
            result = next;
          }
        }
      }
      if (!result.ok || !result.removed) {
        return reply.code(result.error === "device_not_found" ? 404 : 502).send({
          ok: false,
          error: result.error || "device_delete_failed",
          message: result.error === "device_not_found"
            ? "Устройство уже удалено или не найдено."
            : "Не удалось удалить устройство. Попробуйте ещё раз.",
        });
      }

      return reply.send({ ok: true, removed: true });
    } catch (error: any) {
      req.log.error({ err: error, usi }, "Failed to delete Remnawave device");
      return reply.code(502).send({
        ok: false,
        error: "device_delete_failed",
        message: "Не удалось удалить устройство. Попробуйте ещё раз.",
      });
    }
  });

  app.get("/services/:usi/router", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) {
      return sendShmError(reply, { status: svc.status, details: svc.json ?? svc.text, debug, message: "Не удалось обновить данные. Попробуйте ещё раз." });
    }
    if (!svc.item) return reply.code(404).send({ ok: false, error: "service_not_found" });

    const statusRaw = String(svc.item?.status ?? "");
    const category = String(svc.item?.service?.category ?? svc.item?.category ?? "");

    if (!isRouterSubscriptionCategory(category)) {
      return reply.code(400).send({
        ok: false,
        error: "not_router_service",
        message: "Эта услуга не поддерживает роутер-привязку.",
        details: debug ? { category, usi } : undefined,
      });
    }
    if (String(statusRaw).toUpperCase() !== "ACTIVE") {
      return reply.code(409).send({ ok: false, error: "service_not_ready", status: statusRaw, message: "Услуга ещё не готова." });
    }

    const r = await shmShpunAppRouterList(shmSessionId, usi);
    const j: any = r.json ?? {};

    if (!r.ok) {
      return sendTemplateError(reply, {
        status: r.status,
        debug,
        details: { text: r.text, json: r.json },
        message: "Не удалось загрузить список роутеров. Попробуйте ещё раз.",
      });
    }
    if ((j?.ok ?? 0) !== 1) {
      return reply.code(400).send({
        ok: false,
        error: j?.error || "router_list_failed",
        message: "Не удалось загрузить список роутеров. Попробуйте ещё раз.",
        details: debug ? j : undefined,
      });
    }

    const routers = Array.isArray(j?.routers) ? j.routers : [];

    if (debug) {
      return reply.send({
        ok: true,
        routers,
        debug: { usi, category, statusRaw, template_response: j },
      });
    }

    return reply.send({ ok: true, routers });
  });

  app.post("/services/:usi/router/bind", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    const code = String((req.body as any)?.code ?? "").trim();
    if (!code) return reply.code(400).send({ ok: false, error: "code_required", message: "Введите код роутера." });

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) return sendShmError(reply, { status: svc.status, details: svc.json ?? svc.text, debug, message: "Не удалось обновить данные. Попробуйте ещё раз." });
    if (!svc.item) return reply.code(404).send({ ok: false, error: "service_not_found" });

    const statusRaw = String(svc.item?.status ?? "");
    const category = String(svc.item?.service?.category ?? svc.item?.category ?? "");

    if (!isRouterSubscriptionCategory(category)) return reply.code(400).send({ ok: false, error: "not_router_service", message: "Эта услуга не поддерживает привязку роутера." });
    if (String(statusRaw).toUpperCase() !== "ACTIVE") return reply.code(409).send({ ok: false, error: "service_not_ready", status: statusRaw, message: "Услуга ещё не готова." });

    const r = await shmShpunAppRouterBind(shmSessionId, usi, code);
    const j: any = r.json ?? {};

    if (!r.ok) {
      return sendTemplateError(reply, { status: r.status, debug, details: { text: r.text, json: r.json }, message: "Не удалось привязать роутер. Попробуйте ещё раз." });
    }
    if ((j?.ok ?? 0) !== 1) {
      return reply.code(400).send({
        ok: false,
        error: j?.error || "router_bind_failed",
        message: "Не удалось привязать роутер. Проверьте код и попробуйте ещё раз.",
        details: debug ? j : undefined,
      });
    }

    if (debug) return reply.send({ ok: true, clean_code: j?.clean_code ?? "", debug: { template_response: j } });
    return reply.send({ ok: true, clean_code: j?.clean_code ?? "" });
  });

  app.post("/services/:usi/router/unbind", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    const code = String((req.body as any)?.code ?? "").trim();
    if (!code) return reply.code(400).send({ ok: false, error: "code_required", message: "Введите код роутера." });

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) return sendShmError(reply, { status: svc.status, details: svc.json ?? svc.text, debug, message: "Не удалось обновить данные. Попробуйте ещё раз." });
    if (!svc.item) return reply.code(404).send({ ok: false, error: "service_not_found" });

    const statusRaw = String(svc.item?.status ?? "");
    const category = String(svc.item?.service?.category ?? svc.item?.category ?? "");

    if (!isRouterSubscriptionCategory(category)) return reply.code(400).send({ ok: false, error: "not_router_service", message: "Эта услуга не поддерживает отвязку роутера." });
    if (String(statusRaw).toUpperCase() !== "ACTIVE") return reply.code(409).send({ ok: false, error: "service_not_ready", status: statusRaw, message: "Услуга ещё не готова." });

    const r = await shmShpunAppRouterUnbind(shmSessionId, usi, code);
    const j: any = r.json ?? {};

    if (!r.ok) {
      return sendTemplateError(reply, { status: r.status, debug, details: { text: r.text, json: r.json }, message: "Не удалось отвязать роутер. Попробуйте ещё раз." });
    }
    if ((j?.ok ?? 0) !== 1) {
      return reply.code(400).send({
        ok: false,
        error: j?.error || "router_unbind_failed",
        message: "Не удалось отвязать роутер. Попробуйте ещё раз.",
        details: debug ? j : undefined,
      });
    }

    if (debug) {
      return reply.send({
        ok: true,
        unbound: j?.unbound ?? 0,
        clean_code: j?.clean_code ?? "",
        debug: { template_response: j },
      });
    }

    return reply.send({ ok: true, unbound: j?.unbound ?? 0, clean_code: j?.clean_code ?? "" });
  });

  app.get("/services/:usi/router/config", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) {
      return sendShmError(reply, {
        status: svc.status,
        details: svc.json ?? svc.text,
        debug,
        message: "Не удалось получить данные услуги. Попробуйте ещё раз.",
      });
    }
    if (!svc.item) {
      return reply.code(404).send({ ok: false, error: "service_not_found" });
    }

    const statusRaw = String(svc.item?.status ?? "");
    const category = String(svc.item?.service?.category ?? svc.item?.category ?? "");

    if (!isRouterSubscriptionCategory(category)) {
      return reply.code(400).send({
        ok: false,
        error: "not_router_service",
        message: "Эта услуга не поддерживает настройки роутера.",
      });
    }

    if (String(statusRaw).toUpperCase() !== "ACTIVE") {
      return reply.code(409).send({
        ok: false,
        error: "service_not_ready",
        status: statusRaw,
        message: "Услуга ещё не готова.",
      });
    }

    const r = await shmShpunAppTemplate(shmSessionId, "router.config.get", { usi });
    const j: any = r.json ?? {};

    if (!r.ok) {
      return sendTemplateError(reply, {
        message: "Не удалось получить конфигурацию",
        details: r.json ?? r.text,
        debug,
        status: r.status,
      });
    }

    if ((j?.ok ?? 0) !== 1) {
      return reply.code(400).send({
        ok: false,
        error: j?.error || "config_get_failed",
        details: debug ? j : undefined,
      });
    }

    return reply.send({
      ok: true,
      links: Array.isArray(j?.links) ? j.links : [],
    });
  });

  app.post("/services/:usi/router/config", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const usi = Number((req.params as any)?.usi ?? 0);
    const { link } = (req.body ?? {}) as any;

    if (!usi || !Number.isFinite(usi)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "usi_required" });
    }

    if (!link || !String(link).trim()) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "link_required" });
    }

    const svc = await loadUserServiceByUsi(shmSessionId, usi);
    if (!svc.ok) {
      return sendShmError(reply, {
        status: svc.status,
        details: svc.json ?? svc.text,
        debug,
        message: "Не удалось получить данные услуги. Попробуйте ещё раз.",
      });
    }
    if (!svc.item) {
      return reply.code(404).send({ ok: false, error: "service_not_found" });
    }

    const statusRaw = String(svc.item?.status ?? "");
    const category = String(svc.item?.service?.category ?? svc.item?.category ?? "");

    if (!isRouterSubscriptionCategory(category)) {
      return reply.code(400).send({
        ok: false,
        error: "not_router_service",
        message: "Эта услуга не поддерживает настройки роутера.",
      });
    }

    if (String(statusRaw).toUpperCase() !== "ACTIVE") {
      return reply.code(409).send({
        ok: false,
        error: "service_not_ready",
        status: statusRaw,
        message: "Услуга ещё не готова.",
      });
    }

    const r = await shmShpunAppTemplate(shmSessionId, "router.config.set", {
      usi,
      link: String(link).trim(),
    });

    const j: any = r.json ?? {};

    if (!r.ok) {
      return sendTemplateError(reply, {
        message: "Не удалось сохранить настройки",
        details: r.json ?? r.text,
        debug,
        status: r.status,
      });
    }

    if ((j?.ok ?? 0) !== 1) {
      return reply.code(400).send({
        ok: false,
        error: j?.error || "config_set_failed",
        details: debug ? j : undefined,
      });
    }

    return reply.send({ ok: true });
  });

  app.get("/services/order", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);

    const r = await shmGetServiceOrder(shmSessionId);

    if (!r.ok) {
      if (r.status === 401 || r.status === 403) return sendNotAuthenticated(reply);
      return sendShmError(reply, {
        status: r.status,
        details: r.json ?? r.text,
        debug,
        message: "Не удалось загрузить тарифы. Попробуйте ещё раз.",
      });
    }

    const raw = (r.json as any)?.data ?? [];
    const list = Array.isArray(raw) ? raw : [];

    const items = list
      .filter((x: any) => Number(x?.deleted ?? 0) === 0)
      .filter((x: any) => Number(x?.allow_to_order ?? 1) === 1)
      .map((x: any) => {
        const periodRaw = pickPeriodRaw(x?.period);
        const p = parseShmPeriod(periodRaw);

        return {
          serviceId: Number(x?.service_id ?? 0) || 0,
          category: String(x?.category ?? ""),
          title: String(x?.name ?? "Service"),
          descr: x?.descr == null ? "" : String(x?.descr),
          price: pickPrice(x),
          currency: "RUB",
          periodRaw,
          periodHuman: p.human,
          flags: { orderOnlyOnce: !!x?.config?.order_only_once },
          noDiscount: Number(x?.no_discount ?? 0) === 1,
          bonusLimitPercent: parseConfigObject(x?.config).limit_bonus_percent == null || parseConfigObject(x?.config).limit_bonus_percent === ""
            ? 100 : Math.max(0, Math.min(100, Number(parseConfigObject(x?.config).limit_bonus_percent) || 0)),
        };
      });

    return reply.send({ ok: true, items });
  });

  app.put("/services/order", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const debug = isDebug(req);
    const userId = getSessionUserId(req);

    const body = (req.body ?? {}) as any;
    const serviceId = Number(body?.service_id ?? body?.serviceId ?? 0);

    if (!serviceId || !Number.isFinite(serviceId)) {
      return reply.code(400).send({ ok: false, error: "bad_request", details: "service_id_required" });
    }

    const deviceToken = getRequestDeviceToken(req);
    const ip = getRequestIp(req);
    const userAgent = getRequestUserAgent(req);
    const trialDeviceMode = getTrialDeviceMode();

    if (deviceToken) {
      registerDeviceSeen({ deviceToken, ip, userAgent });
    } else {
      logTrialEvent({
        userId,
        eventType: "device_token_missing",
        decision: "observe",
        reason: "missing_device_token",
        ip,
        userAgent,
        meta: { serviceId },
      });
    }

    let isTrialService = false;
    let trialGroup: string | null = null;
    let trialMeta: Record<string, any> | null = null;
    let userServicesForOrder: any[] | null = null;

    async function loadUserServicesForOrderCheck(): Promise<
      | { ok: true; items: any[] }
      | { ok: false; status: number; json?: any; text?: string }
    > {
      if (userServicesForOrder) return { ok: true as const, items: userServicesForOrder };

      const servicesRes = await shmGetUserServices(shmSessionId as string, { limit: 200, offset: 0, filter: {} });

      if (!servicesRes.ok) {
        return {
          ok: false as const,
          status: servicesRes.status,
          json: servicesRes.json,
          text: servicesRes.text,
        };
      }

      const rawServices = (servicesRes.json as any)?.data ?? [];
      userServicesForOrder = Array.isArray(rawServices) ? rawServices : [];
      return { ok: true as const, items: userServicesForOrder };
    }

    try {
      const orderListRes = await shmGetServiceOrder(shmSessionId);

      if (orderListRes.ok) {
        const raw = (orderListRes.json as any)?.data ?? [];
        const list = Array.isArray(raw) ? raw : [];

        const svc = list.find((x: any) => Number(x?.service_id ?? 0) === serviceId) ?? null;

        if (svc) {
          const trialInfo = isTrialServiceCandidate(svc);
          isTrialService = trialInfo.isTrialService;
          trialGroup = trialInfo.trialGroup;
          trialMeta = trialInfo.trialMeta;
        }
      }
    } catch {
      // fail-open
    }

    let orderBlockMode: "off" | "same_type" | "any" = "off";

    let trialIpPrefixUsageThreshold = 2;
    let trialIpPrefixAttemptThreshold = 3;
    let trialIpPrefixDistinctDevicesThreshold = 3;
    let trialIpPrefixUserAgentAttemptThreshold = 2;
    let trialIpPrefixDistinctUsersThreshold = 3;
    let trialRequireVerifiedEmail = getTrialRequireVerifiedEmail();

    try {
      const [orderRulesRes, adminSettingsRes] = await Promise.all([
        shmShpunAppOrderRulesGet(shmSessionId),
        shmShpunAppAdminSettingsGet(shmSessionId),
      ]);

      if (orderRulesRes.ok) {
        const modeRaw = String((orderRulesRes.json as any)?.orderBlockMode ?? "off").trim();
        if (modeRaw === "off" || modeRaw === "same_type" || modeRaw === "any") {
          orderBlockMode = modeRaw;
        }
      }

      if (adminSettingsRes.ok) {
        const settings = (adminSettingsRes.json as any)?.settings ?? adminSettingsRes.json ?? {};

        const usageThreshold = Number(settings?.trialIpPrefixUsageThreshold);
        if (Number.isFinite(usageThreshold) && usageThreshold >= 1) {
          trialIpPrefixUsageThreshold = Math.floor(usageThreshold);
        }

        const attemptThreshold = Number(settings?.trialIpPrefixAttemptThreshold);
        if (Number.isFinite(attemptThreshold) && attemptThreshold >= 1) {
          trialIpPrefixAttemptThreshold = Math.floor(attemptThreshold);
        }

        const distinctDevicesThreshold = Number(settings?.trialIpPrefixDistinctDevicesThreshold);
        if (Number.isFinite(distinctDevicesThreshold) && distinctDevicesThreshold >= 1) {
          trialIpPrefixDistinctDevicesThreshold = Math.floor(distinctDevicesThreshold);
        }

        const userAgentAttemptThreshold = Number(settings?.trialIpPrefixUserAgentAttemptThreshold);
        if (Number.isFinite(userAgentAttemptThreshold) && userAgentAttemptThreshold >= 1) {
          trialIpPrefixUserAgentAttemptThreshold = Math.floor(userAgentAttemptThreshold);
        }

        const distinctUsersThreshold = Number(settings?.trialIpPrefixDistinctUsersThreshold);
        if (Number.isFinite(distinctUsersThreshold) && distinctUsersThreshold >= 1) {
          trialIpPrefixDistinctUsersThreshold = Math.floor(distinctUsersThreshold);
        }

        trialRequireVerifiedEmail = boolFromAny(
          settings?.trialRequireVerifiedEmail ?? settings?.requireVerifiedEmail,
          trialRequireVerifiedEmail
        );
        setTrialRequireVerifiedEmail(trialRequireVerifiedEmail);
      }
    } catch {
      // use cached/env/default values
    }

    if (isTrialService && trialRequireVerifiedEmail) {
      let emailState: { email: string | null; emailVerified: boolean | null } = {
        email: null,
        emailVerified: null,
      };

      try {
        emailState = await readTrialEmailState(shmSessionId);
      } catch {
        emailState = { email: null, emailVerified: null };
      }

      const emailCheck = emailState.email
        ? validateRegistrationEmailBasic(emailState.email)
        : null;

      if (emailCheck && !emailCheck.ok) {
        if (deviceToken) {
          logTrialEvent({
            deviceToken,
            userId,
            ip,
            userAgent,
            eventType: "trial_group_block",
            decision: "block",
            reason: emailCheck.code === "email_domain_not_allowed"
              ? "trial_email_domain_not_allowed"
              : "trial_email_invalid",
            meta: {
              serviceId,
              trialGroup,
              isTrialService,
              emailValidationCode: emailCheck.code,
              ...trialMeta,
            },
          });
        }

        return reply.code(403).send({
          ok: false,
          error: "trial_email_unacceptable",
          message: "Используйте почту популярного сервиса: Gmail, Mail.ru, Яндекс или Outlook.",
        });
      }

      if (emailState.emailVerified !== true) {
        if (deviceToken) {
          logTrialEvent({
            deviceToken,
            userId,
            ip,
            userAgent,
            eventType: "trial_group_block",
            decision: "block",
            reason: "trial_email_not_verified",
            meta: {
              serviceId,
              trialGroup,
              isTrialService,
              hasEmail: Boolean(emailState.email),
              emailVerified: emailState.emailVerified,
              ...trialMeta,
            },
          });
        }

        return reply.code(403).send({
          ok: false,
          error: "trial_email_verification_required",
          message: "Для тестового доступа сначала подтвердите почту в профиле.",
        });
      }
    }

    if (isTrialService && trialGroup && userId && hasUserUsedTrialInGroup(userId, trialGroup)) {
      logTrialEvent({
        deviceToken,
        userId,
        ip,
        userAgent,
        eventType: "trial_group_block",
        decision: "block",
        reason: "trial_already_used_in_group_on_user",
        meta: { serviceId, trialGroup, isTrialService, ...trialMeta },
      });

      return reply.code(409).send({
        ok: false,
        error: "trial_already_used",
        message: "Тестовый ключ для этого аккаунта уже выдавался.",
      });
    }

    if (isTrialService) {
      const servicesCheck = await loadUserServicesForOrderCheck();

      if (!servicesCheck.ok) {
        if (servicesCheck.status === 401 || servicesCheck.status === 403) return sendNotAuthenticated(reply);
        return sendShmError(reply, {
          status: servicesCheck.status,
          details: servicesCheck.json ?? servicesCheck.text,
          debug,
          message: "Не удалось проверить существующие ключи. Попробуйте ещё раз чуть позже.",
        });
      }

      const existingTrial = findExistingTrialUserService(servicesCheck.items, trialGroup);

      if (existingTrial) {
        const conflict = serviceConflictPayload(existingTrial);
        logTrialEvent({
          deviceToken,
          userId,
          ip,
          userAgent,
          eventType: "trial_group_block",
          decision: "block",
          reason: "trial_existing_user_service",
          meta: { serviceId, trialGroup, isTrialService, conflict, ...trialMeta },
        });

        return reply.code(409).send({
          ok: false,
          error: "trial_already_used",
          message: "У этого аккаунта уже есть тестовый ключ.",
          conflict,
        });
      }
    }

    if (deviceToken && isTrialService && isDeviceManuallyBlocked(deviceToken)) {
      logTrialEvent({
        deviceToken,
        userId,
        ip,
        userAgent,
        eventType: "trial_group_block",
        decision: "block",
        reason: "device_manually_blocked",
        meta: { serviceId, isTrialService, trialGroup, ...trialMeta },
      });

      return reply.code(409).send({
        ok: false,
        error: "trial_already_used",
        message: "Пробный доступ для этого устройства временно недоступен.",
      });
    }

    if (orderBlockMode !== "off") {
      const servicesRes = await loadUserServicesForOrderCheck();

      if (!servicesRes.ok) {
        if (servicesRes.status === 401 || servicesRes.status === 403) return sendNotAuthenticated(reply);
        return sendShmError(reply, {
          status: servicesRes.status,
          details: servicesRes.json ?? servicesRes.text,
          debug,
          message: "Не удалось проверить существующие услуги. Попробуйте ещё раз.",
        });
      }

      const userServices = servicesRes.items;

      const unpaidServices = userServices.filter((x: any) => {
        const status = String(x?.status ?? "").trim().toUpperCase();
        return status === "NOT PAID" || status === "BLOCK";
      });

      if (unpaidServices.length > 0) {
        if (orderBlockMode === "any") {
          const conflict = serviceConflictPayload(unpaidServices[0]);
          return reply.code(409).send({
            ok: false,
            error: "unpaid_order_exists",
            message: "У вас уже есть неоплаченная услуга. Оплатите её или удалите, чтобы создать новую.",
            conflict,
          });
        }

        if (orderBlockMode === "same_type") {
          const orderListRes = await shmGetServiceOrder(shmSessionId);

          if (!orderListRes.ok) {
            if (orderListRes.status === 401 || orderListRes.status === 403) return sendNotAuthenticated(reply);
            return sendShmError(reply, {
              status: orderListRes.status,
              details: orderListRes.json ?? orderListRes.text,
              debug,
              message: "Не удалось проверить тип услуги. Попробуйте ещё раз.",
            });
          }

          const orderItems = (orderListRes.json as any)?.data ?? [];
          const availableServices = Array.isArray(orderItems) ? orderItems : [];
          const requestedService = availableServices.find((x: any) => Number(x?.service_id ?? 0) === serviceId) ?? null;
          const requestedCategory = String(requestedService?.category ?? "").trim();

          if (requestedCategory) {
            const sameTypeConflict = unpaidServices.find((x: any) => {
              const existingCategory = String(x?.service?.category ?? x?.category ?? "").trim();
              return existingCategory === requestedCategory;
            }) ?? null;

            if (sameTypeConflict) {
              const conflict = serviceConflictPayload(sameTypeConflict);
              return reply.code(409).send({
                ok: false,
                error: "unpaid_same_service_exists",
                message: "У вас уже есть неоплаченная услуга этого типа. Оплатите её или удалите, чтобы создать новую.",
                conflict,
              });
            }
          }
        }
      }
    }

    if (trialDeviceMode !== "off" && deviceToken && isTrialService && trialGroup) {
      const alreadyUsed = hasDeviceUsedTrialInGroup(deviceToken, trialGroup);

      const risk = getTrialRiskProfile({
        ip,
        userAgent,
        deviceToken,
        trialGroup,
        ipPrefixUsageThreshold: trialIpPrefixUsageThreshold,
        ipPrefixAttemptThreshold: trialIpPrefixAttemptThreshold,
        ipPrefixDistinctDevicesThreshold: trialIpPrefixDistinctDevicesThreshold,
        ipPrefixUserAgentAttemptThreshold: trialIpPrefixUserAgentAttemptThreshold,
        ipPrefixDistinctUsersThreshold: trialIpPrefixDistinctUsersThreshold,
      });

      const ipReuseRow = risk.exactIpReuseRow;
      const shouldFlag = alreadyUsed || risk.highRisk;

      logTrialEvent({
        deviceToken,
        userId,
        ip,
        userAgent,
        eventType: "trial_group_check",
        decision: shouldFlag ? (trialDeviceMode === "enforce" ? "block" : "observe") : "allow",
        reason: alreadyUsed
          ? "trial_group_already_used_on_device"
          : ipReuseRow
            ? "trial_group_already_used_on_ip"
            : risk.highRisk
              ? "trial_group_abuse_on_ip_prefix"
              : "trial_group_not_used_yet",
        meta: {
          serviceId,
          trialGroup,
          isTrialService,
          ipReuse: !!ipReuseRow,
          ipReuseUsage: ipReuseRow
            ? { usedAt: ipReuseRow.used_at, userId: ipReuseRow.user_id, serviceId: ipReuseRow.service_id, deviceToken: ipReuseRow.device_token }
            : null,
          thresholds: {
            ipPrefixUsageThreshold: trialIpPrefixUsageThreshold,
            ipPrefixAttemptThreshold: trialIpPrefixAttemptThreshold,
            ipPrefixDistinctDevicesThreshold: trialIpPrefixDistinctDevicesThreshold,
            ipPrefixUserAgentAttemptThreshold: trialIpPrefixUserAgentAttemptThreshold,
            ipPrefixDistinctUsersThreshold: trialIpPrefixDistinctUsersThreshold,
          },
          risk,
          ...trialMeta,
        },
      });

      if (alreadyUsed && trialDeviceMode === "enforce") {
        logTrialEvent({
          deviceToken, userId, ip, userAgent,
          eventType: "trial_group_block",
          decision: "block",
          reason: "trial_already_used_in_group_on_device",
          meta: { serviceId, trialGroup, isTrialService, ...trialMeta },
        });
        return reply.code(409).send({
          ok: false,
          error: "trial_already_used",
          message: "Пробный доступ для этой группы услуг уже был использован на этом устройстве.",
        });
      }

      if (ipReuseRow && trialDeviceMode === "enforce") {
        logTrialEvent({
          deviceToken, userId, ip, userAgent,
          eventType: "trial_group_block",
          decision: "block",
          reason: "trial_already_used_in_group_on_ip",
          meta: {
            serviceId, trialGroup, isTrialService,
            reusedFromDeviceToken: ipReuseRow.device_token,
            reusedFromUserId: ipReuseRow.user_id,
            reusedFromServiceId: ipReuseRow.service_id,
            reusedFromUsedAt: ipReuseRow.used_at,
            ...trialMeta,
          },
        });
        return reply.code(409).send({
          ok: false,
          error: "trial_already_used",
          message: "Пробный доступ для этой группы услуг уже был использован ранее.",
        });
      }

      if (risk.highRisk && trialDeviceMode === "enforce") {
        logTrialEvent({
          deviceToken, userId, ip, userAgent,
          eventType: "trial_group_block",
          decision: "block",
          reason: "trial_abuse_detected_on_ip_prefix",
          meta: {
            serviceId, trialGroup, isTrialService,
            thresholds: {
              ipPrefixUsageThreshold: trialIpPrefixUsageThreshold,
              ipPrefixAttemptThreshold: trialIpPrefixAttemptThreshold,
              ipPrefixDistinctDevicesThreshold: trialIpPrefixDistinctDevicesThreshold,
              ipPrefixUserAgentAttemptThreshold: trialIpPrefixUserAgentAttemptThreshold,
              ipPrefixDistinctUsersThreshold: trialIpPrefixDistinctUsersThreshold,
            },
            risk,
            ...trialMeta,
          },
        });
        return reply.code(409).send({
          ok: false,
          error: "trial_already_used",
          message: "Пробный доступ для этой группы услуг уже был использован ранее.",
        });
      }
    }

    // The assistant may have been open while a payment activated a promotion.
    // Recheck at the mutation boundary, including old browser tabs.
    {
      userServicesForOrder = null; // Never reuse the earlier preflight at the mutation boundary.
      const [account, services, promotions] = await Promise.all([
        shmShpunAppReturnBonus(shmSessionId), loadUserServicesForOrderCheck(), shmShpunAppPromoOpportunities(shmSessionId),
      ]);
      if (!account.ok || !(account.json as any)?.return_bonus || !services.ok || !promotions.ok || ![1, "1", true].includes((promotions.json as any)?.ok)) {
        return reply.code(503).send({ ok: false, error: "assistant_state_unavailable" });
      }
      const returnBonus = publicReturnBonus(account.json);
      const paidExtension = returnBonus?.mechanic === "paid_extension";
      const current = services.items.find((x: any) => !x.parent && String(x.status).toUpperCase() !== "REMOVED");
      const promoService = services.items.find((x: any) => Number(x.user_service_id) === returnBonus?.userServiceId && Number(x.service_id) === returnBonus?.tariffId && String(x.status).toUpperCase() !== "REMOVED");
      const offer = (promotions.json as any)?.return_offer;
      const firstPay = (promotions.json as any)?.first_pay;
      const flag = (v: unknown) => v === true || v === 1 || v === "1";
      const activeReturnPlan = promoService && Number(promoService.next) === serviceId && mapStatus(promoService.status) === "active"
        ? promoService : null;
      const existingActive = activeReturnPlan ?? services.items.find((item: any) =>
        !Number(item.parent) && Number(item.service_id) === serviceId && mapStatus(item.status) === "active"
      );
      const additionalConfirmed = existingActive && !activeReturnPlan && body.assistant !== true &&
        body.additional_for_user_service_id === Number(existingActive.user_service_id);
      if (body.assistant === true && flag(offer?.active) && flag(offer?.eligible)) {
        return reply.code(409).send({ ok: false, error: "assistant_existing_access", reason: "return_offer_available" });
      }
      if (existingActive && !additionalConfirmed) {
        return reply.code(409).send({
          ok: false,
          error: "assistant_existing_access",
          reason: activeReturnPlan ? "return_plan_active" : "active_plan",
          message: "У вас уже есть активная услуга. Откройте её в разделе «Услуги». Если с ней есть проблемы, обратитесь в поддержку.",
          userServiceId: Number(existingActive.user_service_id),
          serviceTitle: String(existingActive.service?.name ?? "").trim(),
          expireAt: toIso(existingActive.expire),
          autoBill: flag(existingActive.auto_bill),
        });
      }
      if ((body.assistant === true && (current || flag(firstPay?.pending) || (flag(offer?.active) && flag(offer?.eligible)))) || (!paidExtension && (flag(offer?.pending) || returnBonus?.pending)) || (promoService && !activeReturnPlan && serviceId === Number(promoService.next))) {
        return reply.code(409).send({
          ok: false,
          error: "assistant_existing_access",
          message: "У вас уже есть услуга или бонус на подключение. Проверьте их на главной странице.",
          userServiceId: current?.user_service_id ?? null,
        });
      }
    }

    const r = await shmCreateServiceOrder(shmSessionId, serviceId);

    if (!r.ok) {
      if (r.status === 401 || r.status === 403) return sendNotAuthenticated(reply);
      return sendShmError(reply, {
        status: r.status,
        details: r.json ?? r.text,
        debug,
        message: "Не удалось создать заказ. Попробуйте ещё раз.",
      });
    }

    const us = unwrapUsObject(r.json);
    if (!us) {
      return reply.code(502).send({
        ok: false,
        error: "shm_bad_response",
        message: "Сервер вернул некорректный ответ. Попробуйте ещё раз.",
        details: debug ? (r.json ?? r.text) : undefined,
      });
    }

    if (deviceToken) {
      logTrialEvent({
        deviceToken, userId, ip, userAgent,
        eventType: "service_order_created",
        decision: "allow",
        reason: "order_created",
        meta: {
          serviceId,
          userServiceId: Number(us?.user_service_id ?? 0) || 0,
          status: String(us?.status ?? ""),
          price: us?.service?.cost ?? null,
          category: us?.service?.category ?? trialGroup ?? null,
          isTrialService,
          trialGroup,
          ...trialMeta,
        },
      });
    }

    if (deviceToken && isTrialService && trialGroup) {
      rememberTrialUsedInGroup({ deviceToken, trialGroup, userId, serviceId });

      logTrialEvent({
        deviceToken, userId, ip, userAgent,
        eventType: "trial_group_allowed",
        decision: "allow",
        reason: "trial_registered_on_device_for_group",
        meta: { serviceId, trialGroup, isTrialService, ...trialMeta },
      });
    }

    const statusRaw = String(us?.status ?? "");
    const item = {
      userServiceId: Number(us?.user_service_id ?? 0) || 0,
      serviceId: Number(us?.service_id ?? serviceId) || serviceId,
      status: mapStatus(statusRaw),
      statusRaw,
    };

    return reply.send({ ok: true, item, raw: us });
  });

  // ── Service Categories ──────────────────────────────────────────────────────

  app.get("/services/categories", async (req, reply) => {
    const shmSessionId = ensureAuthed(req, reply);
    if (!shmSessionId) return;

    const categories = listServiceCategories({ includeHidden: false });
    return reply.send({ ok: true, items: categories });
  });
}
