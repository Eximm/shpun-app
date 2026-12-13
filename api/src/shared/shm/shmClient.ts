// FILE: api/src/shared/shm/shmClient.ts

import { currentRequestClientIp } from '../http/clientIpContext.js'

export type ShmResult<T = unknown> = {
  ok: boolean
  status: number
  json?: T
  text?: string
}

function normalizeBase(raw: string) {
  let s = String(raw || '').trim()
  if (!s) s = 'https://bill.shpyn.online/shm/'
  if (!s.endsWith('/')) s += '/'
  return s
}

export const SHM_BASE = normalizeBase(process.env.SHM_BASE ?? 'https://bill.shpyn.online/shm/')

function envBool(name: string, def = false): boolean {
  const v = String(process.env[name] ?? '').trim().toLowerCase()
  if (!v) return def
  return v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

function envInt(name: string, def: number): number {
  const n = Number(String(process.env[name] ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : def
}

function telegramProfile(): string | undefined {
  const profile = String(
    process.env.SHM_TELEGRAM_PROFILE ||
      process.env.TELEGRAM_PROFILE ||
      process.env.TG_PROFILE ||
      ''
  ).trim()
  return profile || undefined
}

function withTelegramProfile<T extends Record<string, any>>(payload: T): T {
  const profile = telegramProfile()
  return profile ? ({ profile, ...payload } as T) : payload
}

const SHM_DEBUG = envBool('SHM_DEBUG', false) || envBool('AUTH_DEBUG', false)
const SHM_TIMEOUT_MS = envInt('SHM_TIMEOUT_MS', 4500)

function dbg(label: string, data: Record<string, any>) {
  if (!SHM_DEBUG) return
  try {
    console.debug(
      JSON.stringify({
        level: 'debug',
        time: Date.now(),
        shm: { label, ...data },
      })
    )
  } catch {}
}

function clip(s: string, n = 400) {
  const t = String(s ?? '')
  if (t.length <= n) return t
  return t.slice(0, n) + '…'
}

function safeJsonParse(text: string): unknown | null {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function toFormUrlEncoded(obj: Record<string, unknown>) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(obj)) p.set(k, String(v ?? ''))
  return p.toString()
}

type ShmFetchOpts = {
  method?: string
  query?: Record<string, string | number | boolean | null | undefined>
  headers?: Record<string, string>
  body?: string | Record<string, any> | null
  signal?: AbortSignal
}

function sanitizeUrlForLog(u: URL): string {
  const safe = new URL(u.toString())
  for (const [k, v] of safe.searchParams.entries()) {
    if (/^(token|code|password|session_id|secret)$/i.test(k)) {
      safe.searchParams.set(k, '<redacted>')
      continue
    }
    const vv = String(v ?? '')
    safe.searchParams.set(k, vv.length > 32 ? vv.slice(0, 32) + '…' : vv)
  }
  return safe.toString()
}

function isProbablyHtml(text: string, contentType: string) {
  const ct = (contentType || '').toLowerCase()
  if (ct.includes('text/html')) return true
  const t = (text || '').trim().toLowerCase()
  return t.startsWith('<!doctype html') || t.startsWith('<html')
}

export async function shmFetch<T = unknown>(
  sessionId: string | null,
  path: string,
  opts?: ShmFetchOpts
): Promise<ShmResult<T>> {
  const cleanPath = path.startsWith('/') ? path.slice(1) : path
  const url = new URL(cleanPath, SHM_BASE)

  if (opts?.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v === undefined || v === null) continue
      url.searchParams.set(k, String(v))
    }
  }

  const method = String(opts?.method ?? 'GET').toUpperCase()

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(opts?.headers ?? {}),
  }

  const clientIp = currentRequestClientIp()
  if (clientIp) {
    headers['X-Real-IP'] = clientIp
    headers['X-Forwarded-For'] = clientIp
  }

  if (sessionId) {
    headers["Cookie"] = [headers["Cookie"], `session_id=${encodeURIComponent(sessionId)}`]
      .filter(Boolean)
      .join("; ")
  }

  let body: any = opts?.body ?? undefined

  if (body && typeof body === 'object' && !(body instanceof String)) {
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }

  const startedAt = Date.now()
  const controller = new AbortController()
  let externalAbort: (() => void) | null = null
  let timeoutId: ReturnType<typeof setTimeout> | null = null

  if (opts?.signal) {
    if (opts.signal.aborted) controller.abort(opts.signal.reason)
    else {
      externalAbort = () => controller.abort(opts.signal?.reason)
      opts.signal.addEventListener('abort', externalAbort, { once: true })
    }
  }

  timeoutId = setTimeout(() => {
    controller.abort(new Error(`shm_timeout:${SHM_TIMEOUT_MS}`))
  }, SHM_TIMEOUT_MS)

  dbg('request', {
    method,
    url: sanitizeUrlForLog(url),
    hasSessionId: !!sessionId,
    contentType: headers['Content-Type'] || '',
    timeoutMs: SHM_TIMEOUT_MS,
  })

  try {
    const res = await fetch(url.toString(), {
      method,
      headers,
      body,
      signal: controller.signal,
    })

    const contentType = String(res.headers.get('content-type') ?? '')
    const text = await res.text().catch(() => '')
    const ms = Date.now() - startedAt

    const parsed = safeJsonParse(text)
    const json = parsed !== null ? (parsed as T) : undefined

    dbg('response', {
      method,
      url: sanitizeUrlForLog(url),
      status: res.status,
      ok: res.ok,
      ms,
      contentType,
      looksHtml: isProbablyHtml(text, contentType),
      // Connection responses include reusable subscription URLs.
      text: path.includes('template/shpun_app') ? '[redacted]' : clip(text, 400),
      parsedJson: parsed !== null,
    })

    return { ok: res.ok, status: res.status, json, text }
  } catch (e: any) {
    const ms = Date.now() - startedAt
    const msg = String(e?.message ?? e ?? 'unknown_fetch_error')
    const aborted = controller.signal.aborted

    dbg('fetch_error', {
      method,
      url: sanitizeUrlForLog(url),
      ms,
      error: clip(msg, 300),
      aborted,
    })

    return { ok: false, status: aborted ? 504 : 502, text: `fetch_error:${msg}` }
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
    if (opts?.signal && externalAbort) opts.signal.removeEventListener('abort', externalAbort)
  }
}

export function assertOk<T>(r: ShmResult<T>, label = 'shm_request_failed'): T {
  if (r.ok && r.json !== undefined) return r.json
  const detail = String(r.text || '').slice(0, 200)
  throw new Error(`${label}:${r.status}:${detail}`)
}

export function assertOkVoid(r: ShmResult<any>, label = 'shm_request_failed'): void {
  if (r.ok) return
  const detail = String(r.text || '').slice(0, 200)
  throw new Error(`${label}:${r.status}:${detail}`)
}

function ipHeaders(clientIp?: string) {
  if (!clientIp) return undefined
  return {
    'X-Real-IP': clientIp,
    'X-Forwarded-For': clientIp,
  }
}

// =====================
// AUTH
// =====================

export async function shmAuthWithPassword(login: string, password: string, clientIp?: string) {
  const body = toFormUrlEncoded({ login, password })

  return await shmFetch<{
    session_id?: string
    user_id?: number
    status?: number
    msg?: string
  }>(null, 'user/auth.cgi', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(ipHeaders(clientIp) ?? {}),
    },
    body,
  })
}

export async function shmTelegramWebAppAuth(initData: string, clientIp?: string) {
  const clean = String(initData ?? '').trim()

  return await shmFetch<{ session_id?: string }>(null, 'v1/telegram/webapp/auth', {
    method: 'GET',
    headers: ipHeaders(clientIp),
    query: withTelegramProfile({ initData: clean }),
  })
}

export async function shmTelegramWebAppAuthRegister(
  initData: string,
  opts?: { clientIp?: string; partnerId?: number }
) {
  return await shmFetch<{ session_id?: string; registered?: number }>(null, 'v1/telegram/webapp/auth', {
    method: 'GET',
    headers: ipHeaders(opts?.clientIp),
    query: withTelegramProfile({
      initData: String(initData ?? '').trim(),
      register_if_not_exists: 1,
      ...(opts?.partnerId ? { partner_id: opts.partnerId } : {}),
    }),
  })
}

export async function shmTelegramWebAuth(widgetPayload: Record<string, any>, clientIp?: string) {
  return await shmFetch<{ session_id?: string }>(null, 'v1/telegram/web/auth', {
    method: 'POST',
    headers: ipHeaders(clientIp),
    body: withTelegramProfile({ ...(widgetPayload ?? {}) }),
  })
}

export async function shmTelegramWebAuthBind(
  sessionId: string,
  widgetPayload: Record<string, any>,
  clientIp?: string
) {
  return await shmFetch<any>(sessionId, 'v1/telegram/web/auth', {
    method: 'POST',
    headers: ipHeaders(clientIp),
    body: withTelegramProfile({
      ...(widgetPayload ?? {}),
      // SHM 3.x binds to the owner of this session; its v1 schema drops uid.
      session_id: sessionId,
      bind_to_profile: 1,
      bind_only_if_new: 1,
    }),
  })
}

export async function shmTelegramWebAuthRegister(
  widgetPayload: Record<string, any>,
  opts?: { clientIp?: string; partnerId?: number }
) {
  return await shmFetch<{ session_id?: string }>(null, 'v1/telegram/web/auth', {
    method: 'POST',
    headers: ipHeaders(opts?.clientIp),
    body: withTelegramProfile({
      ...(widgetPayload ?? {}),
      register_if_not_exists: 1,
      ...(opts?.partnerId ? { partner_id: opts.partnerId } : {}),
    }),
  })
}

// =====================
// USER
// =====================

export async function shmGetMe(sessionId: string) {
  return await shmFetch<any>(sessionId, 'v1/user', {
    method: 'GET',
    query: { limit: 1, offset: 0 },
  })
}

export async function shmGetUserEmail(sessionId: string) {
  return await shmFetch<any>(sessionId, 'v1/user/email', {
    method: 'GET',
    query: { limit: 100, offset: 0 },
  })
}

export async function shmSetUserEmail(sessionId: string, email: string) {
  return await shmFetch<any>(sessionId, 'v1/user/email', {
    method: 'PUT',
    body: { email },
  })
}

export async function shmDeleteUserEmail(sessionId: string, email: string) {
  return await shmFetch<any>(sessionId, 'v1/user/email', {
    method: 'DELETE',
    query: { email },
  })
}

export async function shmRequestUserEmailVerify(sessionId: string, payload?: Record<string, any>) {
  return await shmFetch<any>(sessionId, 'v1/user/email', {
    method: 'POST',
    body: payload ?? {},
  })
}

export async function shmGetUserServices(
  sessionId: string,
  opts?: { limit?: number; offset?: number; filter?: unknown }
) {
  const limit = opts?.limit ?? 25
  const offset = opts?.offset ?? 0
  const filterObj = (opts?.filter ?? {}) as any
  const filter = JSON.stringify(filterObj)

  return await shmFetch<any>(sessionId, 'v1/user/service', {
    method: 'GET',
    query: { limit, offset, filter },
  })
}

export async function shmStopUserService(sessionId: string, user_service_id: number) {
  const usi = Number(user_service_id ?? 0)
  return await shmFetch<any>(sessionId, 'v1/user/service/stop', {
    method: 'POST',
    body: { user_service_id: usi },
  })
}

export async function shmDeleteUserService(sessionId: string, user_service_id: number) {
  const usi = Number(user_service_id ?? 0)
  return await shmFetch<any>(sessionId, 'v1/user/service', {
    method: 'DELETE',
    query: { user_service_id: usi },
  })
}

// =====================
// SERVICE ORDER
// =====================

export type ShmServiceOrderItem = {
  service_id: number
  category: string
  name: string
  descr: string | null
  cost: number
  real_cost?: number
  period: number | string
  allow_to_order?: 0 | 1
  deleted?: 0 | 1
  config?: Record<string, any>
  [k: string]: any
}

export type ShmGetServiceOrderResp = {
  status?: number
  data?: ShmServiceOrderItem[]
  error?: string
  [k: string]: any
}

export async function shmGetServiceOrder(sessionId: string) {
  return await shmFetch<ShmGetServiceOrderResp>(sessionId, 'v1/service/order', {
    method: 'GET',
  })
}

export type ShmCreateServiceOrderResp = {
  status?: number | string
  data?: any
  error?: string
  message?: string
  [k: string]: any
}

export async function shmCreateServiceOrder(sessionId: string, service_id: number) {
  return await shmFetch<ShmCreateServiceOrderResp>(sessionId, 'v1/service/order', {
    method: 'PUT',
    body: { service_id },
  })
}

// =====================
// PAYMENTS
// =====================

export async function shmGetPaySystems(sessionId: string, opts?: { limit?: number; offset?: number }) {
  const limit = opts?.limit ?? 50
  const offset = opts?.offset ?? 0
  return await shmFetch<any>(sessionId, 'v1/user/pay/paysystems', {
    method: 'GET',
    query: { limit, offset },
  })
}

export async function shmGetPayForecast(sessionId: string, opts?: { limit?: number; offset?: number }) {
  const limit = opts?.limit ?? 25
  const offset = opts?.offset ?? 0
  return await shmFetch<any>(sessionId, 'v1/user/pay/forecast', {
    method: 'GET',
    query: { limit, offset },
  })
}

export async function shmGetPays(sessionId: string, opts?: { limit?: number; offset?: number }) {
  const limit = opts?.limit ?? 25
  const offset = opts?.offset ?? 0
  return await shmFetch<any>(sessionId, 'v1/user/pay', {
    method: 'GET',
    query: { limit, offset },
  })
}

export async function shmGetWithdraws(sessionId: string, opts?: { limit?: number; offset?: number }) {
  const limit = opts?.limit ?? 25
  const offset = opts?.offset ?? 0
  return await shmFetch<any>(sessionId, 'v1/user/withdraw', {
    method: 'GET',
    query: { limit, offset },
  })
}

export async function shmDeleteAutopayment(sessionId: string) {
  return await shmFetch<any>(sessionId, 'v1/user/autopayment', {
    method: 'DELETE',
  })
}

// =====================
// STORAGE (text/plain)
// =====================

export async function shmStorageManageGetText(sessionId: string, name: string) {
  const n = String(name ?? '').trim()
  return await shmFetch<any>(sessionId, `v1/storage/manage/${encodeURIComponent(n)}`, {
    method: 'GET',
    headers: { Accept: 'text/plain' },
  })
}

// =====================
// TEMPLATE: ShpunApp
// =====================

export async function shmShpunAppTemplate<T = any>(
  shmSessionId: string,
  action: string,
  extraParams?: Record<string, any>
) {
  const flat: Record<string, any> = {
    session_id: shmSessionId,
    action,
    ...(extraParams ?? {}),
  }

  // SHM 3.x authenticates protected templates with the session cookie.
  // Keep session_id in the form body for the template's existing contract.
  const result = await shmFetch<T>(shmSessionId, 'v1/template/shpun_app', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: toFormUrlEncoded(flat),
  })
  const payload = result.json as any
  if (result.ok && payload && typeof payload === 'object' && (payload.ok === 0 || payload.ok === false)) {
    return { ...result, ok: false, status: 422 }
  }
  return result
}

// =====================
// BASIC
// =====================

export async function shmShpunAppStatus(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'status')
}

export async function shmShpunAppAdminStatus(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'admin.status')
}

// =====================
// ADMIN SETTINGS
// =====================

export async function shmShpunAppAdminSettingsGet(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'admin.settings.get')
}

export async function shmShpunAppAdminSettingsSet(
  shmSessionId: string,
  payload: {
    orderBlockMode?: 'off' | 'same_type' | 'any'
    trialDeviceMode?: 'off' | 'observe' | 'enforce'
    trialDeviceTtlHours?: number
    trialIpPrefixUsageThreshold?: number
    trialIpPrefixAttemptThreshold?: number
    trialIpPrefixDistinctDevicesThreshold?: number
    trialIpPrefixUserAgentAttemptThreshold?: number
    trialIpPrefixDistinctUsersThreshold?: number
    trialRequireVerifiedEmail?: boolean
    requireVerifiedEmail?: boolean
    reviewRewardAmount?: number
    reviewRewardEnabled?: boolean
  }
) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'admin.settings.set', payload)
}

export async function shmShpunAppAdminPartnerPercentSet(
  shmSessionId: string,
  partnerId: number,
  incomePercent: number
) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'admin.partner.percent.set', {
    partner_id: partnerId,
    income_percent: incomePercent,
  })
}

export async function shmShpunAppAdminPartnerStats(
  shmSessionId: string,
  partnerId: number
) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'admin.partner.stats', {
    partner_id: partnerId,
  })
}

export async function shmShpunAppAdminCampaignStats(
  shmSessionId: string,
  campaignComment: string
) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'admin.campaign.stats', {
    campaign_comment: campaignComment,
  })
}

export type ShpunAppFinanceFeedKind = "pays" | "withdraws" | "bonuses";

export async function shmShpunAppAdminFinanceFeed(
  shmSessionId: string,
  payload: {
    kind: ShpunAppFinanceFeedKind;
    userIds: number[];
    limit?: number;
    offset?: number;
  }
) {
  return await shmShpunAppTemplate<any>(shmSessionId, "admin.finance.feed", {
    kind: payload.kind,
    user_ids: JSON.stringify(payload.userIds),
    limit: payload.limit ?? 1000,
    offset: payload.offset ?? 0,
  })
}

export type ShmReviewRewardResp = {
  ok?: number | boolean
  error?: string
  message?: string
  review_id?: number
  target_user_id?: number
  amount?: number
  bonus_added?: number
  bonus_after?: number
  already_rewarded?: number | boolean
  [k: string]: any
}

export async function shmShpunAppAdminReviewReward(
  shmSessionId: string,
  payload: { reviewId: number; userId: number; amount?: number }
) {
  return await shmShpunAppTemplate<ShmReviewRewardResp>(shmSessionId, 'admin.review.reward', {
    review_id: payload.reviewId,
    target_user_id: payload.userId,
    ...(payload.amount == null ? {} : { amount: payload.amount }),
  })
}

// =====================
// PUBLIC ORDER RULES
// =====================

export async function shmShpunAppOrderRulesGet(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'order.rules.get')
}

// =====================
// REFERRALS
// =====================

export async function shmShpunAppReferralsStatus(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'referrals.status')
}

export async function shmShpunAppReferralsList(
  shmSessionId: string,
  opts?: { limit?: number; offset?: number }
) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'referrals.list', {
    limit: opts?.limit ?? 7,
    offset: opts?.offset ?? 0,
  })
}

export async function shmShpunAppReferralsLink(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'referrals.link')
}

export async function shmShpunAppReferralBonusStatus(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'referrals.bonus.status')
}

export async function shmShpunAppReferralBonusDismiss(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'referrals.bonus.dismiss')
}

export async function shmShpunAppPaymentsRequisites(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'payments.requisites')
}

// =====================
// ROUTERS via ShpunApp template
// =====================

export type ShpunAppRouterItem = {
  code?: string
  clean_code?: string
  status?: string
  created_at?: number
  last_seen_at?: number
}

export type ShpunAppRouterListResp = {
  ok?: number
  ver?: string
  action?: string
  routers?: ShpunAppRouterItem[]
  error?: string
  [k: string]: any
}

export type ShpunAppRouterBindResp = {
  ok?: number
  ver?: string
  action?: string
  clean_code?: string
  pair_key?: string
  error?: string
  [k: string]: any
}

export type ShpunAppRouterUnbindResp = {
  ok?: number
  ver?: string
  action?: string
  clean_code?: string
  unbound?: number
  error?: string
  [k: string]: any
}

export async function shmShpunAppRouterList(shmSessionId: string, usi: number) {
  return await shmShpunAppTemplate<ShpunAppRouterListResp>(shmSessionId, 'router.list', {
    usi,
    user_service_id: usi,
    us_id: usi,
  })
}

export async function shmShpunAppRouterBind(
  shmSessionId: string,
  usi: number,
  code: string,
  tg_id?: string | number
) {
  return await shmShpunAppTemplate<ShpunAppRouterBindResp>(shmSessionId, 'router.bind', {
    usi,
    user_service_id: usi,
    us_id: usi,
    code,
    ...(tg_id != null ? { tg_id } : {}),
  })
}

export async function shmShpunAppRouterUnbind(
  shmSessionId: string,
  usi: number,
  code: string,
  tg_id?: string | number
) {
  return await shmShpunAppTemplate<ShpunAppRouterUnbindResp>(shmSessionId, 'router.unbind', {
    usi,
    user_service_id: usi,
    us_id: usi,
    code,
    ...(tg_id != null ? { tg_id } : {}),
  })
}

// =====================
// CONNECT via ShpunApp template
// =====================

export type ShpunAppConnectGetResp = {
  ok?: number
  ver?: string
  action?: string
  kind?: string
  usi?: number
  subscription_url?: string
  config_url?: string
  qr_payload?: string
  error?: string
  [k: string]: any
}

export async function shmShpunAppConnectGet(shmSessionId: string, usi: number, kind: string) {
  return await shmShpunAppTemplate<ShpunAppConnectGetResp>(shmSessionId, 'connect.get', {
    usi,
    user_service_id: usi,
    us_id: usi,
    kind,
  })
}

export function shmShpunAppMarzbanGet(shmSessionId: string, usi: number) {
  return shmShpunAppConnectGet(shmSessionId, usi, 'marzban')
}

export function shmShpunAppAmneziaWGGet(shmSessionId: string, usi: number) {
  return shmShpunAppConnectGet(shmSessionId, usi, 'amneziawg')
}

// =====================
// PROMO — через shpun_app template
// =====================

export type ShmPromoApplyResp = {
  ok?: number | boolean
  ver?: string
  action?: string
  code?: string
  bonus_added?: number
  bonus_after?: number
  balance_after?: number
  error?: string
  message?: string
  [k: string]: any
}

export type ShmPromoProfileResp = {
  ok?: number | boolean
  ver?: string
  action?: string
  balance?: number
  bonus?: number
  error?: string
  [k: string]: any
}

/**
 * Применить промокод через shpun_app template (action = promo.apply).
 * Биллинг сам считает delta бонусов до/после и возвращает bonus_added.
 */
export async function shmShpunAppPromoApply(
  shmSessionId: string,
  code: string
): Promise<ShmResult<ShmPromoApplyResp>> {
  const clean = String(code ?? '').trim().toUpperCase()
  return await shmShpunAppTemplate<ShmPromoApplyResp>(shmSessionId, 'promo.apply', {
    code: clean,
  })
}

/**
 * Получить баланс и бонусы через shpun_app template (action = promo.profile).
 */
export async function shmShpunAppPromoProfile(
  shmSessionId: string
): Promise<ShmResult<ShmPromoProfileResp>> {
  return await shmShpunAppTemplate<ShmPromoProfileResp>(shmSessionId, 'promo.profile')
}

/** Read-only billing-owned eligibility and pending-bonus state. */
export async function shmShpunAppPromoOpportunities(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'promo.opportunities.status')
}

/** Read-only, whitelisted promotion lifecycle; private user settings stay in SHM. */
export async function shmShpunAppReturnBonus(shmSessionId: string) {
  return await shmShpunAppTemplate<any>(shmSessionId, 'promo.return.status');
}
