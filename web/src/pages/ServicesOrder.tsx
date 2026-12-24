// FILE: web/src/pages/ServicesOrder.tsx

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../shared/api/client'
import { useMe } from '../app/auth/useMe'
import { useI18n } from '../shared/i18n'
import { ServiceNote } from '../shared/ui/ServiceNote'
import { toast } from '../shared/ui/toast'
import { getMood } from '../shared/payments-mood'

/* ─── Types ─────────────────────────────────────────────────────────────── */

import easyIcon from '../assets/easy-account.png'
import { easyCatalog, type EasyConnectors } from '../shared/easyCatalog'

type Tariff = {
  serviceId: number
  category: string
  title: string
  descr: string
  price: number
  currency: string
  periodRaw?: string
  periodHuman: string
  flags?: { orderOnlyOnce?: boolean }
}

type ServiceCategory = {
  category_key: string
  title: string
  descr: string
  short_descr: string
  connect_kind: string
  sort_order: number
  badge: string | null
  badge_tone: string
  /** Сторона бейджа: 'left' — верхний ряд слева, 'right' (по умолчанию) — справа. */
  badge_position?: 'left' | 'right'
  recommended: boolean
  hidden: boolean
  emoji: string | null
  accent_from: string | null
  accent_to: string | null
  card_bg: string | null
  button_label: string | null
  billing_category_keys: string[]
  service_ids: number[]
  hint_enabled: boolean
  hint_title: string | null
  hint_text: string | null
  hint_button_label: string | null
  hint_button_url: string | null
}

type PaySystem = {
  name?: string
  shm_url?: string
  recurring?: string | number
  amount?: number
}

type CreateResp = {
  ok: true
  item: { userServiceId: number; serviceId: number; status: string; statusRaw: string }
}

type OrderConflict = {
  userServiceId?: number
  serviceId?: number
  title?: string
  category?: string
  status?: string
  statusRaw?: string
  price?: number
}

type ApiServiceItem = {
  serviceId: number
  parent?: number | null
  userServiceId: number
  status: 'active' | 'blocked' | 'pending' | 'not_paid' | 'removed' | 'error' | 'init'
  statusRaw: string
}

// Only an active, uniquely paired subscription can be imported by Easy.
function easyOrderRows(rows: ApiServiceItem[]) {
  return rows.filter(x => !x.parent && x.userServiceId > 0 &&
    ['active', 'not_paid', 'pending', 'init'].includes(x.status)).map(item => {
    if (item.status !== 'active') return item
    const children = rows.filter(x => x.parent === item.userServiceId &&
      x.serviceId === (item.serviceId === 59 ? 58 : 50))
    return children.length === 1 && children[0].status === 'active'
      ? item : { ...item, status: 'pending' as const }
  })
}

/* ─── Constants ──────────────────────────────────────────────────────────── */

const HIDDEN_PAYSYSTEMS = new Set(['Telegram Stars Rescue', 'Telegram Stars Karlson'])
const HINT_SESSION_PREFIX = 'cat.hint.shown.'

/* ─── Utils ─────────────────────────────────────────────────────────────── */

function nnum(v: any, def = 0) {
  const x = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v)
  return Number.isFinite(x) ? x : def
}

function fmtMoney(n: number, cur: string) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: cur || 'RUB',
      maximumFractionDigits: 0,
    }).format(nnum(n))
  } catch {
    return `${nnum(n)} ${cur || 'RUB'}`
  }
}

function matchesPattern(pattern: string, billingCategory: string): boolean {
  if (pattern.endsWith('*')) return billingCategory.startsWith(pattern.slice(0, -1))
  return pattern === billingCategory
}

function resolveCategoryKey(billingCategory: string, categories: ServiceCategory[], serviceId: number): string | null {
  for (const cat of categories) {
    if (cat.service_ids.includes(serviceId)) return cat.category_key
  }
  for (const cat of categories) {
    for (const pat of cat.billing_category_keys) {
      if (matchesPattern(pat, billingCategory)) return cat.category_key
    }
  }
  return null
}

function normalizeConnectKind(kind: string): string {
  const k = String(kind || '').trim().toLowerCase()
  if (k === 'marzban-wl') return 'marzban'
  if (k === 'marzban-r') return 'marzban_router'
  return k
}

function categoryMatchesRequestedKind(cat: ServiceCategory, requested: string): boolean {
  const target = normalizeConnectKind(requested)
  const ownKind = normalizeConnectKind(cat.connect_kind)
  if (ownKind === target) return true

  const haystack = [cat.category_key, cat.title, ...cat.billing_category_keys].join(' ').toLowerCase()
  if (target === 'flex') {
    return haystack.includes('flex') || haystack.includes('remnawave')
  }
  if (target === 'marzban_router') {
    return haystack.includes('router') || haystack.includes('remnawave-r') || haystack.includes('marzban-r')
  }
  return false
}

function buildPayUrl(base: string, amount: number) {
  const a = Math.max(1, Math.ceil(nnum(amount, 1)))
  return base.includes('{amount}') ? base.replace('{amount}', String(a)) : `${base}${a}`
}

function isStars(ps: PaySystem) {
  const n = String(ps?.name || '').toLowerCase()
  const u = String(ps?.shm_url || '').toLowerCase()
  return n.includes('stars') || u.includes('telegram_stars')
}

function isCard(ps: PaySystem) {
  const n = String(ps?.name || '').toLowerCase()
  const u = String(ps?.shm_url || '').toLowerCase()
  return n.includes('карт') || n.includes('card') || n.includes('перевод') || u.includes('card')
}

function methodAccent(ps: PaySystem, t: (key: string) => string): { stripe: string; amountColor: string; hintColor: string; icon: string; hint: string } {
  const name = String(ps?.name || '').toLowerCase()

  if (name.includes('сбп') || name.includes('sbp') || name.includes('быстр')) {
    return {
      stripe: '#2be38f',
      amountColor: '#2be38f',
      hintColor: 'rgba(43,227,143,0.80)',
      icon: '⚡',
      hint: t('payments.methods.hint.instant'),
    }
  }

  if (isStars(ps)) {
    return {
      stripe: '#f59e0b',
      amountColor: 'rgba(255,255,255,0.80)',
      hintColor: 'rgba(255,255,255,0.38)',
      icon: '⭐',
      hint: 'Telegram Stars',
    }
  }

  if (name.includes('юмани') || name.includes('yoomoney') || name.includes('юмoney') || name.includes('юmon')) {
    return {
      stripe: '#a78bff',
      amountColor: 'rgba(255,255,255,0.80)',
      hintColor: 'rgba(255,255,255,0.38)',
      icon: '💜',
      hint: t('payments.methods.hint.external'),
    }
  }

  if (name.includes('crypto') || name.includes('крипт')) {
    return {
      stripe: '#4dd7ff',
      amountColor: 'rgba(255,255,255,0.80)',
      hintColor: 'rgba(255,255,255,0.38)',
      icon: '🔶',
      hint: t('payments.methods.hint.crypto'),
    }
  }

  if (isCard(ps)) {
    return {
      stripe: 'rgba(255,255,255,0.18)',
      amountColor: 'rgba(255,255,255,0.35)',
      hintColor: 'rgba(255,255,255,0.28)',
      icon: '💳',
      hint: t('payments.methods.hint.card_manual'),
    }
  }

  return {
    stripe: 'rgba(124,92,255,0.60)',
    amountColor: 'rgba(255,255,255,0.80)',
    hintColor: 'rgba(255,255,255,0.38)',
    icon: '💳',
    hint: t('payments.methods.hint.external'),
  }
}

function getTelegramWebApp(): any | null {
  return (window as any)?.Telegram?.WebApp || null
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.top = '-1000px'
      document.body.appendChild(ta)
      ta.focus()
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }
}

function getOrderConflict(e: any): OrderConflict | null {
  const raw = e?.data?.conflict ?? e?.conflict ?? null
  if (!raw || typeof raw !== 'object') return null
  const userServiceId = Number(raw.userServiceId ?? raw.user_service_id ?? 0) || 0
  return {
    userServiceId,
    serviceId: Number(raw.serviceId ?? raw.service_id ?? 0) || 0,
    title: String(raw.title ?? raw.name ?? '').trim(),
    category: String(raw.category ?? '').trim(),
    status: String(raw.status ?? '').trim(),
    statusRaw: String(raw.statusRaw ?? raw.status_raw ?? '').trim(),
    price: Number(raw.price ?? 0) || 0,
  }
}

function conflictLabel(conflict: OrderConflict | null, t: (key: string) => string): string {
  if (!conflict?.userServiceId) return ''
  const title = String(conflict.title || '').trim() || t('services.item')
  return `#${conflict.userServiceId} — ${title}`
}

function getOrderError(e: any, t: (key: string) => string): { title: string; description: string; conflict: OrderConflict | null } {
  const code = String(e?.error || e?.code || '').trim()
  const msg = String(e?.message || '').trim()
  const conflict = getOrderConflict(e)
  const label = conflictLabel(conflict, t)

  if (code === 'unpaid_order_exists') {
    return {
      title: t('servicesOrder.error.unpaid_order.title'),
      description: label
        ? t('servicesOrder.error.unpaid_order.desc_named').replace('{service}', label)
        : t('servicesOrder.error.unpaid_order.desc'),
      conflict,
    }
  }

  if (code === 'unpaid_same_service_exists') {
    return {
      title: t('servicesOrder.error.unpaid_same.title'),
      description: label
        ? t('servicesOrder.error.unpaid_same.desc_named').replace('{service}', label)
        : t('servicesOrder.error.unpaid_same.desc'),
      conflict,
    }
  }

  if (code === 'trial_email_verification_required') {
    return {
      title: t('servicesOrder.error.trial_email.title'),
      description: t('servicesOrder.error.trial_email.desc'),
      conflict,
    }
  }

  if (code === 'trial_email_unacceptable') {
    return {
      title: t('servicesOrder.error.trial_email_unacceptable.title'),
      description: t('servicesOrder.error.trial_email_unacceptable.desc'),
      conflict,
    }
  }

  if (code === 'trial_already_used') {
    return {
      title: t('servicesOrder.error.trial_used.title'),
      description: label
        ? t('servicesOrder.error.trial_used.desc_named').replace('{service}', label)
        : t('servicesOrder.error.trial_used.desc'),
      conflict,
    }
  }

  return {
    title: t('servicesOrder.error.create_failed'),
    description: msg || t('servicesOrder.error.try_again'),
    conflict,
  }
}

function getCategoryTheme(cat?: ServiceCategory | null) {
  const accentFrom = cat?.accent_from || '#7c5cff'
  const accentTo = cat?.accent_to || '#4dd7ff'
  const cardBg = cat?.card_bg || 'rgba(255,255,255,0.04)'

  return {
    accentFrom,
    accentTo,
    cardBg,
    borderColor: `${accentFrom}55`,
    glow: `0 6px 18px ${accentFrom}35`,
    buttonBg: `linear-gradient(135deg, ${accentFrom}, ${accentTo})`,
  }
}

function getCategoryButtonStyle(cat?: ServiceCategory | null): CSSProperties {
  const theme = getCategoryTheme(cat)

  return {
    width: '100%',
    minHeight: 44,
    borderRadius: 12,
    background: theme.buttonBg,
    color: '#fff',
    border: `1px solid ${theme.borderColor}`,
    boxShadow: theme.glow,
    fontWeight: 900,
    letterSpacing: '0.02em',
  }
}

function openCategoryHintUrl(url: string, navigate: ReturnType<typeof useNavigate>) {
  const target = String(url || '').trim()
  if (!target) return

  if (/^https?:\/\//i.test(target)) {
    window.open(target, '_blank', 'noopener,noreferrer')
    return
  }

  navigate(target)
}

/* ─── CategoryCard ───────────────────────────────────────────────────────── */

function CategoryCard({ cat, onClick }: { cat: ServiceCategory; onClick: () => void }) {
  const { t } = useI18n()
  const theme = getCategoryTheme(cat)
  const btnLabel = cat.button_label || t('servicesOrder.step.kind.select')

  return (
    <button
      type="button"
      className={`kv__item so__kindCard${cat.recommended ? ' so__kindCard--recommended' : ''}`}
      onClick={onClick}
      style={{
        border: `1.5px solid ${theme.borderColor}`,
        background: theme.cardBg,
        borderRadius: 16,
        padding: 16,
        width: '100%',
        textAlign: 'left',
        cursor: 'pointer',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: -40,
          left: -40,
          width: 180,
          height: 180,
          background: `radial-gradient(circle, ${theme.accentFrom}18, transparent 65%)`,
          pointerEvents: 'none',
        }}
      />

      {(() => {
        // Бейдж: «right» (по умолчанию) — справа, как у остальных карточек: в верхнем ряду
        // напротив «Рекомендуем», а без него — напротив заголовка. «left» — верхний ряд слева
        // (рядом с «Рекомендуем», если он включён). Сторона задаётся в админке у бейджа.
        const badgeLeft = cat.badge_position === 'left'
        const badgeChip = (extra?: CSSProperties) =>
          cat.badge ? (
            <span className={`chip chip--${cat.badge_tone || 'soft'}`} style={{ flexShrink: 0, ...extra }}>
              {cat.badge}
            </span>
          ) : null
        const showTopRow = cat.recommended || (!!cat.badge && badgeLeft)
        return (
          <>
            {showTopRow && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                {cat.recommended && (
                  <div className="so__badgeRecommended" style={{ marginBottom: 0 }}>⭐ {t('servicesOrder.recommended')}</div>
                )}
                {badgeLeft ? badgeChip() : cat.recommended ? badgeChip({ marginLeft: 'auto' }) : null}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <div style={{ fontWeight: 900, fontSize: 17, display: 'flex', alignItems: 'center', gap: 8 }}>
                {cat.emoji && <span style={{ fontSize: 22 }}>{cat.emoji}</span>}
                {cat.title}
              </div>

              {!showTopRow && badgeChip({ marginLeft: 8 })}
            </div>
          </>
        )
      })()}

      {cat.short_descr?.trim() && <ServiceNote>{cat.short_descr}</ServiceNote>}

      <div
        style={{
          width: '100%',
          minHeight: 44,
          borderRadius: 12,
          background: theme.buttonBg,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontWeight: 900,
          fontSize: 14,
          color: '#fff',
          boxShadow: theme.glow,
          letterSpacing: '0.02em',
        }}
      >
        {btnLabel}
      </div>
    </button>
  )
}

/* ─── ServicesOrder ──────────────────────────────────────────────────────── */

// Only opens the cabinet. Android obtains order state through its own authenticated API.
const easyCabinetLink = 'intent://app.shpun.net/easy/cabinet#Intent;scheme=https;package=online.shpyn.easy;end'

export function ServicesOrder() {
  const navigate = useNavigate()
  const { t, locale } = useI18n()
  const { me, loading: meLoading, error: meError, refetch } = useMe()
  const query = useMemo(() => new URLSearchParams(window.location.search), [])
  const easyMode = query.get('source') === 'easy'
  const assistantMode = !easyMode && query.get('assistant') === '1'
  const requestedKind = easyMode ? '' : String(query.get('kind') || '').trim()

  const balanceAmount = nnum(me?.balance?.amount)
  const currency = String(me?.balance?.currency || 'RUB')
  const bonus = nnum((me as any)?.bonus)
  const discountPercent = Math.max(0, nnum((me as any)?.discount))
  const hasDiscount = discountPercent > 0

  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [tariffs, setTariffs] = useState<Tariff[]>([])
  const [categories, setCategories] = useState<ServiceCategory[]>([])
  const [selectedCat, setSelectedCat] = useState<ServiceCategory | null>(null)
  const [selected, setSelected] = useState<Tariff | null>(null)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<CreateResp['item'] | null>(null)
  const [otherUnpaid, setOtherUnpaid] = useState(false)
  const [openOrders, setOpenOrders] = useState<ApiServiceItem[]>([])
  const [activePlan, setActivePlan] = useState<{
    tariffId: number
    userServiceId: number
    title: string
    promotional: boolean
    date: string | null
    autoBill: boolean
  } | null>(null)
  const duplicateNotice = activePlan?.tariffId === selected?.serviceId ? activePlan : null
  const duplicateDialog = useRef<HTMLDialogElement>(null)
  const paymentSection = useRef<HTMLDivElement>(null)
  const scrollToPayment = useRef(false)
  const [paySystems, setPaySystems] = useState<PaySystem[]>([])
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [detailsCollapsed, setDetailsCollapsed] = useState(false)
  const [waitMsg, setWaitMsg] = useState<string | null>(null)
  const [lastPayUrl, setLastPayUrl] = useState<string | null>(null)
  const returnAfterPayment = useRef<number | null>(null)
  useEffect(() => {
    if (!easyMode || created?.status !== 'active' || !created.userServiceId ||
        created.userServiceId !== returnAfterPayment.current) return
    const open = () => {
      if (document.visibilityState !== 'visible' || returnAfterPayment.current !== created.userServiceId) return
      returnAfterPayment.current = null
      window.location.assign(easyCabinetLink)
    }
    const timer = window.setTimeout(open, 780)
    document.addEventListener('visibilitychange', open)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', open)
    }
  }, [easyMode, created?.status, created?.userServiceId])
  const [openingPay, setOpeningPay] = useState(false)
  const [payOpenError, setPayOpenError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [catHintOpen, setCatHintOpen] = useState(false)
  const [catHintData, setCatHintData] = useState<ServiceCategory | null>(null)

  const groupedByCat = useMemo(() => {
    const map = new Map<string, Tariff[]>()

    for (const t of tariffs) {
      const key = resolveCategoryKey(t.category, categories, t.serviceId) ?? '__other__'
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push({ ...t, price: nnum(t.price) })
    }

    for (const [, arr] of map) {
      arr.sort((a, b) => nnum(a.price) - nnum(b.price))
    }

    return map
  }, [tariffs, categories])

  const visibleCategories = useMemo(() => {
    return categories.filter((c) => !c.hidden && (groupedByCat.get(c.category_key)?.length ?? 0) > 0)
  }, [categories, groupedByCat])

  const tariffsInCat = useMemo(() => {
    if (!selectedCat) return []
    return groupedByCat.get(selectedCat.category_key) ?? []
  }, [selectedCat, groupedByCat])

  const priceCalc = useMemo(() => {
    if (!selected) return { base: 0, discounted: 0, bonusUsed: 0, balanceUsed: 0, needTopup: 0 }

    const base = nnum(selected.price)
    const discounted = Math.round(base * (1 - discountPercent / 100))
    const bonusUsed = Math.min(bonus, Math.floor(discounted * 0.5))
    const afterBonus = Math.max(0, discounted - bonusUsed)
    const balanceUsed = Math.min(balanceAmount, afterBonus)

    return {
      base,
      discounted,
      bonusUsed,
      balanceUsed,
      needTopup: Math.max(0, afterBonus - balanceUsed),
    }
  }, [selected, discountPercent, bonus, balanceAmount])

  const needTopup = priceCalc.needTopup
  const toPay = Math.max(1, needTopup)

  const shouldShowPay = useMemo(() => {
    if (!created) return false
    if (easyMode) return created.status === 'not_paid' && needTopup > 0
    if (needTopup > 0) return true
    return String(created.status || '').toLowerCase() === 'not_paid'
  }, [created, needTopup, easyMode])

  useEffect(() => {
    const dialog = duplicateDialog.current
    if (duplicateNotice && dialog && !dialog.open) dialog.showModal()
  }, [duplicateNotice, loading, meLoading])

  useEffect(() => {
    if (!shouldShowPay || !scrollToPayment.current || !paymentSection.current) return
    scrollToPayment.current = false
    paymentSection.current.scrollIntoView({ block: 'start' })
  }, [shouldShowPay])

  const calcCards = useMemo(() => {
    if (!selected) return []

    const items = [
      {
        key: 'base',
        title: t('servicesOrder.calc.base'),
        value: fmtMoney(priceCalc.base, selected.currency),
      },
    ]

    if (hasDiscount && priceCalc.discounted !== priceCalc.base) {
      items.push({
        key: 'discounted',
        title: t('servicesOrder.calc.discount'),
        value: fmtMoney(priceCalc.discounted, selected.currency),
      })
    }

    items.push({
      key: 'period',
      title: t('servicesOrder.calc.period'),
      value: selected.periodHuman,
    })

    if (priceCalc.bonusUsed > 0) {
      items.push({
        key: 'bonus',
        title: t('servicesOrder.calc.bonus'),
        value: `-${fmtMoney(priceCalc.bonusUsed, currency)}`,
      })
    }

    if (priceCalc.balanceUsed > 0) {
      items.push({
        key: 'balance',
        title: t('servicesOrder.calc.balance'),
        value: fmtMoney(priceCalc.balanceUsed, currency),
      })
    }

    return items
  }, [selected, priceCalc, hasDiscount, currency, t])

  const moodChecking = (seed: string) => getMood('payment_checking', { seed }) ?? t('connect.wait')
  const moodSuccess = (seed: string, amt?: number) => getMood('payment_success', { seed, amount: amt }) ?? t('home.toast.balance_added.title')
  const selectedTheme = getCategoryTheme(selectedCat)

  async function existingOrders() {
    const result = await apiFetch<{ items: ApiServiceItem[] }>('/services')
    const rows = easyOrderRows(result.items)
    setOtherUnpaid(rows.filter(x => x.status === 'not_paid').length > 1)
    return rows
  }

  async function resumeOrder(order: ApiServiceItem) {
    setCreated(order)
    setDetailsCollapsed(true)
    if (order.status === 'not_paid') {
      try { await loadPaysystems() }
      catch { setErr(t('servicesOrder.pay.none')) }
    }
  }

  async function loadAll() {
    setLoading(true)
    setErr(null)

    try {
      const [tariffResp, catResp] = await Promise.all([
        apiFetch<{ ok: true; items: Tariff[] }>('/services/order'),
        apiFetch<{ ok: true; items: ServiceCategory[] }>('/services/categories').catch(() => ({ ok: true as const, items: [] })),
      ])

      const catalog = tariffResp.items || []
      if (easyMode) {
        const [flags, pending] = await Promise.all([apiFetch<EasyConnectors>('/connectors'), existingOrders()])
        const available = easyCatalog(catalog, flags).filter(plan => {
          const key = resolveCategoryKey(plan.category, catResp.items, plan.serviceId)
          return catResp.items.some(cat => cat.category_key === key && !cat.hidden)
        })
        const requested = query.getAll('usi')
        const matching = pending.filter(item => available.some(plan => plan.serviceId === item.serviceId))
        if (requested.length) {
          const match = matching.filter(x => String(x.userServiceId) === requested[0])
          if (requested.length !== 1 || match.length !== 1) {
            setTariffs([])
            setErr(t('easy.order.unavailable'))
            return
          }
          const order = match[0]
          const plan = available.find(x => x.serviceId === order.serviceId)!
          setTariffs([plan])
          setSelected(plan)
          await resumeOrder(order)
        } else {
          const unfinished = matching.filter(x => x.status !== 'active')
          setOpenOrders(unfinished)
          setTariffs(available)
          if (unfinished.length === 1) {
            setSelected(available.find(x => x.serviceId === unfinished[0].serviceId)!)
            await resumeOrder(unfinished[0])
          } else if (!unfinished.length && available.length === 1) setSelected(available[0])
        }
      } else setTariffs(catalog)
      setCategories(catResp.items || [])
    } catch (e: any) {
      setErr(e?.message || 'error')
    } finally {
      setLoading(false)
    }
  }

  async function loadPaysystems() {
    const r = await apiFetch<{ ok: true; items: PaySystem[] }>('/payments/paysystems', { method: 'GET' })
    setPaySystems((r?.items || []).filter((x) => !HIDDEN_PAYSYSTEMS.has(String(x?.name || ''))))
  }

  useEffect(() => {
    void loadAll()
  }, [])

  useEffect(() => {
    if (!requestedKind || selectedCat || categories.length === 0) return
    const found = categories.find((cat) => categoryMatchesRequestedKind(cat, requestedKind))
      ?? (normalizeConnectKind(requestedKind) === 'flex'
        ? categories.find((cat) => cat.recommended && normalizeConnectKind(cat.connect_kind) === 'marzban')
        : undefined)
    if (found) setSelectedCat(found)
  }, [categories, requestedKind, selectedCat])

  useEffect(() => {
    if (!assistantMode || selected || tariffsInCat.length !== 1) return
    setSelected(tariffsInCat[0])
  }, [assistantMode, selected, tariffsInCat])

  useEffect(() => {
    if (!selectedCat) return

    if (selectedCat.hint_enabled && selectedCat.hint_text) {
      const key = HINT_SESSION_PREFIX + selectedCat.category_key

      if (!sessionStorage.getItem(key)) {
        setCatHintData(selectedCat)
        setCatHintOpen(true)
      }
    }
  }, [selectedCat])

  // Keep an order tied to the browser account that opened this page, even on focus refresh.
  const initialOwner = useRef<number | null>(null)
  useEffect(() => {
    if (easyMode && me?.profile?.id && !initialOwner.current) initialOwner.current = me.profile.id
  }, [easyMode, me?.profile?.id])
  const [ownerChanged, setOwnerChanged] = useState(false)
  async function checkOwner() {
    const current = await apiFetch<{ profile?: { id: number } }>('/me')
    if (initialOwner.current && current.profile?.id === initialOwner.current) return true
    setOwnerChanged(true)
    return false
  }

  async function createOrder(additionalFor?: number) {
    if (!selected || creating || (easyMode && created) || additionalFor !== duplicateNotice?.userServiceId) return

    setCreating(true)
    setErr(null)

    try {
      if (easyMode) {
        if (!await checkOwner()) return
        const [catalog, flags, pending, categories] = await Promise.all([
          apiFetch<{items: Tariff[]}>('/services/order'),
          apiFetch<EasyConnectors>('/connectors'),
          existingOrders(),
          apiFetch<{items: ServiceCategory[]}>('/services/categories'),
        ])
        const fresh = easyCatalog(catalog.items, flags).find(plan => {
          const key = resolveCategoryKey(plan.category, categories.items, plan.serviceId)
          return plan.serviceId === selected.serviceId && categories.items.some(cat => cat.category_key === key && !cat.hidden)
        })
        if (!fresh || Number(fresh.price) !== selected.price || fresh.currency !== selected.currency ||
            fresh.periodRaw !== selected.periodRaw || fresh.periodHuman !== selected.periodHuman || fresh.title !== selected.title) {
          resetSelection()
          await loadAll()
          setErr(t('easy.order.changed'))
          return
        }
        const existing = pending.filter(x => x.serviceId === selected.serviceId && x.status !== 'active')
        if (existing.length) {
          if (existing.length === 1) await resumeOrder(existing[0])
          else { resetSelection(); await loadAll() }
          return
        }
      }
      if (assistantMode) {
        const [services, offers] = await Promise.all([
          apiFetch<{ items: Array<{ status: string }> }>('/services'),
          apiFetch<{ items: Array<{ kind: string; mechanic?: string }>  }>('/promo/opportunities'),
        ]);
        if (services.items.some((item) => ['active', 'pending', 'init'].includes(item.status)) || offers.items.some((item) => item.kind !== 'review_bonus' && item.mechanic !== 'paid_extension')) {
          navigate('/assistant', { replace: true });
          return;
        }
      }
      const r = await apiFetch<CreateResp>('/services/order', {
        method: 'PUT',
        body: JSON.stringify({
          service_id: selected.serviceId,
          assistant: assistantMode,
          additional_for_user_service_id: additionalFor,
        }),
      })

      const item = easyMode && r.item.status === 'active' ? { ...r.item, status: 'pending' } : r.item
      const status = String(item?.status || '').toLowerCase()
      scrollToPayment.current = additionalFor !== undefined && (status === 'not_paid' || needTopup > 0)
      setActivePlan(null)
      setCreated(item)
      setDetailsCollapsed(true)

      const seed = String(item?.userServiceId || '')

      if (easyMode && status !== 'active' && !(status === 'not_paid' && needTopup > 0)) {
        setWaitMsg(t('easy.order.wait'))
      } else if (easyMode ? status === 'not_paid' : (status === 'not_paid' || needTopup > 0)) {
        await loadPaysystems()
        setWaitMsg(t('servicesOrder.status.choose_payment'))
        if (!easyMode) toast.info(getMood('service_order_created') ?? t('servicesOrder.toast.created'), { description: moodChecking(seed) })
      } else {
        setWaitMsg(t('servicesOrder.status.activated'))
        toast.success(getMood('service_activated') ?? t('servicesOrder.toast.done'), { description: moodSuccess(seed, nnum(selected.price)) })
        if (assistantMode) {
          const target = status === 'active'
            ? `/services?usi=${encodeURIComponent(String(item.userServiceId))}&connect=1&assistant=1`
            : `/assistant?usi=${encodeURIComponent(String(item.userServiceId))}`
          window.setTimeout(() => navigate(target), 350)
        }
      }
    } catch (e: any) {
      const code = String(e?.error || e?.code || e?.data?.error || '').trim()
      const existingServiceId = Number(e?.data?.userServiceId)
      const reason = e?.data?.reason
      if (!assistantMode && code === 'assistant_existing_access' && (reason === 'return_plan_active' || reason === 'active_plan') && Number.isSafeInteger(existingServiceId) && existingServiceId > 0) {
        const expire = Date.parse(e.data.expireAt ?? '')
        setActivePlan({
          tariffId: selected.serviceId,
          userServiceId: existingServiceId,
          title: String(e.data.serviceTitle ?? '').trim() || selected.title,
          promotional: reason === 'return_plan_active',
          date: Number.isFinite(expire) ? new Date(expire).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }) : null,
          autoBill: e.data.autoBill === true,
        })
        return
      }
      if (assistantMode && code === 'assistant_existing_access') {
        navigate('/assistant', { replace: true }); return;
      }
      setActivePlan(null)
      const info = getOrderError(e, t)
      setErr(info.description)
      if (code === 'trial_email_verification_required' || code === 'trial_email_unacceptable') {
        toast.error(info.title, {
          description: info.description,
          durationMs: 9000,
          actionLabel: t('servicesOrder.error.trial_email.action'),
          onAction: () => navigate(assistantMode ? '/assistant' : '/profile'),
        })
      } else if ((code === 'unpaid_order_exists' || code === 'unpaid_same_service_exists') && info.conflict?.userServiceId) {
        const usi = info.conflict.userServiceId
        toast.error(info.title, {
          description: info.description,
          durationMs: 9000,
          actionLabel: t('servicesOrder.error.open_service'),
          onAction: () => navigate(`/services?usi=${encodeURIComponent(String(usi))}`),
        })
      } else {
        toast.error(info.title, { description: info.description })
      }
    } finally {
      setCreating(false)
    }
  }

  async function tryOpenPayment(url: string): Promise<boolean | null> {
    const tg = getTelegramWebApp()

    if (tg?.openLink) {
      try {
        tg.openLink(url)
        return true
      } catch {
        return false
      }
    }

    try {
      // With noopener, browsers can return null even when payment opened successfully.
      const handle = window.open(url, '_blank', 'noopener,noreferrer')
      return easyMode && handle === null ? null : !!handle
    } catch {
      return false
    }
  }

  async function startPay(ps: PaySystem) {
    if (easyMode) {
      if (openingPay || !created) return
      setOpeningPay(true)
      try {
        if (!await checkOwner()) return
        const rows = await existingOrders()
        const match = rows.find(x => x.userServiceId === created.userServiceId && x.serviceId === created.serviceId)
        if (!match || match.status !== 'not_paid') {
          if (match) await pollOnce()
          else setErr(t('easy.order.unavailable'))
          return
        }
      } catch {
        setErr(t('easy.order.unavailable'))
        return
      } finally { setOpeningPay(false) }
    }
    setCopied(false)
    setPayOpenError(null)

    if (!ps?.shm_url) {
      setPayOpenError(t('servicesOrder.pay.no_url'))
      setOverlayOpen(true)
      toast.error(t('payments.toast.method_unavailable'), { description: t('payments.toast.method_unavailable.desc') })
      return
    }

    const url = buildPayUrl(ps.shm_url, toPay)
    const seed = String(created?.userServiceId || selected?.serviceId || '')

    setLastPayUrl(url)
    setOpeningPay(true)

    if (easyMode && created) returnAfterPayment.current = created.userServiceId
    const opened = await tryOpenPayment(url)

    setOpeningPay(false)
    setOverlayOpen(!easyMode || opened === false)

    if (opened === null) {
      setWaitMsg(t('servicesOrder.status.pay_opened'))
    } else if (opened) {
      setWaitMsg(t('servicesOrder.status.pay_opened'))
      toast.info(t('servicesOrder.pay.opening'), { description: moodChecking(seed) })
    } else {
      setPayOpenError(t('servicesOrder.pay.blocked'))
      setWaitMsg(t('servicesOrder.status.pay_manual'))
      toast.error(t('servicesOrder.pay.browser_blocked'), { description: t('servicesOrder.pay.browser_blocked.desc') })
    }
  }

  async function retryOpenLast() {
    if (!lastPayUrl) return
    if (easyMode) {
      const method = paySystems.find(ps => ps.shm_url && buildPayUrl(ps.shm_url, toPay) === lastPayUrl)
      if (method) await startPay(method)
      else setErr(t('easy.order.changed'))
      return
    }

    setCopied(false)
    setPayOpenError(null)
    setOpeningPay(true)

    const opened = await tryOpenPayment(lastPayUrl)

    setOpeningPay(false)

    if (opened === null) return
    if (!opened) {
      setPayOpenError(t('servicesOrder.pay.blocked'))
      toast.error(t('servicesOrder.pay.browser_blocked'), { description: t('servicesOrder.pay.browser_blocked.desc') })
      return
    }

    toast.info(t('servicesOrder.pay.opened'), { description: t('servicesOrder.pay.opened.desc') })
  }

  async function pollOnce(silent = false) {
    const seed = String(created?.userServiceId || selected?.serviceId || '')

    if (!easyMode && !silent) toast.info(t('servicesOrder.toast.checking'), { description: moodChecking(seed) })

    try {
      await Promise.resolve(refetch?.())
    } catch {
      /* ignore */
    }

    if (!created?.userServiceId) return

    try {
      const r = await apiFetch<{ ok: true; items: ApiServiceItem[] }>('/services')
      const item = (easyMode ? easyOrderRows(r.items) : r.items || []).find((x) => x.userServiceId === created.userServiceId)

      if (easyMode && item && item.serviceId !== created.serviceId) return
      if (easyMode && item?.status === 'not_paid' && created.status !== 'not_paid') {
        await loadPaysystems()
        setCreated(cur => cur?.userServiceId === item.userServiceId && cur.status !== 'active' ? item : cur)
        return
      }
      if (easyMode && item?.status === 'pending') {
        setOverlayOpen(false)
        setCreated(cur => cur?.userServiceId === item.userServiceId && cur.status !== 'active' ? item : cur)
        return
      }
      if (item && (item.status === 'active' || (!easyMode && item.status === 'pending'))) {
        if (easyMode) setOverlayOpen(false)
        setCreated((cur) => (cur?.userServiceId === item.userServiceId ? { ...cur, status: item.status, statusRaw: item.statusRaw || cur.statusRaw } : cur))
        setWaitMsg(t('servicesOrder.status.activated'))
        if (!easyMode && !silent) toast.success(getMood('service_activated') ?? t('servicesOrder.toast.paid'), { description: moodSuccess(seed, toPay) })
        if (assistantMode) {
          navigate(item.status === 'active'
            ? `/services?usi=${encodeURIComponent(String(item.userServiceId))}&connect=1&assistant=1`
            : `/assistant?usi=${encodeURIComponent(String(item.userServiceId))}`)
        }
        return
      }
    } catch {
      /* ignore */
    }

    if (!silent) {
      setWaitMsg(t('servicesOrder.status.not_confirmed'))
      if (!easyMode) toast.info(getMood('payment_failed') ?? t('servicesOrder.pay.not_seen'), { description: t('servicesOrder.pay.not_seen.desc') })
    }
  }

  useEffect(() => {
    if (!created?.userServiceId) return
    if (easyMode ? created.status === 'active' : !assistantMode || !shouldShowPay) return
    const check = () => { if (document.visibilityState === 'visible') void pollOnce(true) }
    const timer = window.setInterval(check, 4000)
    const stop = easyMode ? window.setTimeout(() => window.clearInterval(timer), 120_000) : undefined
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(stop)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [assistantMode, easyMode, created?.userServiceId, created?.status, shouldShowPay]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleCopyLink() {
    if (!lastPayUrl) return

    const ok = await copyToClipboard(lastPayUrl)
    setCopied(ok)

    if (!ok) {
      setPayOpenError(t('servicesOrder.pay.copy_failed.short'))
      toast.error(t('servicesOrder.pay.copy_failed.short'), { description: t('servicesOrder.pay.copy_failed.desc') })
      return
    }

    toast.success(getMood('copied') ?? t('servicesOrder.pay.copy_link_ok'), { description: t('servicesOrder.pay.copy_link_ok.desc') })
  }

  function continueAfterOrder() {
    if (assistantMode && created?.userServiceId) {
      navigate(`/assistant?usi=${encodeURIComponent(String(created.userServiceId))}`)
      return
    }
    navigate('/services')
  }

  function leaveOrderStep() {
    if (assistantMode) {
      navigate('/assistant')
      return
    }
    navigate(-1)
  }

  function closeCategory() {
    if (assistantMode) {
      navigate('/assistant')
      return
    }
    setSelectedCat(null)
  }

  function resetSelection() {
    if (assistantMode) {
      navigate('/assistant')
      return
    }
    if (easyMode && created) void loadAll()
    setSelected(null)
    setSelectedCat(null)
    setCreated(null)
    setActivePlan(null)
    setPaySystems([])
    setWaitMsg(null)
    setErr(null)
    setOverlayOpen(false)
    setDetailsCollapsed(false)
    setLastPayUrl(null)
    setPayOpenError(null)
    setOpeningPay(false)
    setCopied(false)
  }

  if (easyMode && (ownerChanged || (initialOwner.current && me && me.profile?.id !== initialOwner.current))) {
    return <div className="section"><p role="alert" className="home-alert">{t('easy.order.account')}</p><a className="btn btn--primary easy-return" href={easyCabinetLink}>{t('easy.order.back')}</a></div>
  }
  if (loading || meLoading) {
    return (
      <div className="app-loader" style={{ opacity: 1, transition: 'opacity 180ms ease', pointerEvents: 'auto' }}>
        <div className="app-loader__card">
          <div className="app-loader__shine" />
          <div className="app-loader__brandRow">
            <div className="app-loader__mark" />
            <div className="app-loader__title">Shpun App</div>
          </div>
          <div className="app-loader__text">{t('home.loading.text')}</div>
        </div>
      </div>
    )
  }

  const topError = err || (meError ? String((meError as any)?.message || meError) : null)

  return (
    <div className="section">
      {duplicateNotice && selected && createPortal(
        <dialog
          ref={duplicateDialog}
          className="card modal__card duplicate-order-modal"
          aria-labelledby="duplicate-order-title"
          onCancel={(event) => {
            event.preventDefault()
            if (!creating) setActivePlan(null)
          }}
        >
          <div className="card__body">
            <div className="modal__head">
              <div className="duplicate-order-modal__icon" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22s7-3.2 7-10V5l-7-3-7 3v7c0 6.8 7 10 7 10Z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </div>
              <button className="btn modal__close" type="button" disabled={creating} onClick={() => setActivePlan(null)} aria-label={t('common.close')}>✕</button>
            </div>
            <h2 id="duplicate-order-title" className="duplicate-order-modal__title">
              {t(duplicateNotice.promotional ? 'servicesOrder.active_plan.promo_title' : 'servicesOrder.active_plan.title', { title: duplicateNotice.title })}
            </h2>
            {(duplicateNotice.date || (duplicateNotice.promotional && duplicateNotice.autoBill)) && (
              <div className="so__note duplicate-order-modal__schedule">
                {duplicateNotice.date && (
                  <h3 className="so__noteTitle">{t('servicesOrder.active_plan.expiry', { date: duplicateNotice.date })}</h3>
                )}
                {duplicateNotice.promotional && duplicateNotice.autoBill && (
                  <p className="p">{t('servicesOrder.active_plan.promo_transition', { title: selected.title })}</p>
                )}
              </div>
            )}
            <div className="so__note duplicate-order-modal__current">
              <h3 className="so__noteTitle">{t('servicesOrder.active_plan.current')}</h3>
              <p className="p">{t('servicesOrder.active_plan.help')}</p>
              <div className="duplicate-order-modal__links">
                <button className="btn btn--soft" type="button" disabled={creating} onClick={() => navigate(`/services?usi=${duplicateNotice.userServiceId}${duplicateNotice.promotional ? '&connect=1&assistant=1' : ''}`)}>
                  {t('servicesOrder.error.open_service')}
                </button>
                <button className="btn btn--soft" type="button" disabled={creating} onClick={() => navigate(`/support?topic=service&usi=${duplicateNotice.userServiceId}`)}>
                  {t('servicesOrder.active_plan.support')}
                </button>
              </div>
            </div>
            {!duplicateNotice.promotional && <div className="so__note duplicate-order-modal__checkout">
              <p className="p">{t('servicesOrder.active_plan.confirm')}</p>
              <button className="btn btn--primary" type="button" disabled={creating} onClick={() => void createOrder(duplicateNotice.userServiceId)}>
                {t(creating ? 'connect.wait' : 'servicesOrder.active_plan.continue')}
              </button>
            </div>}
          </div>
        </dialog>,
        document.body,
      )}
      {overlayOpen &&
        createPortal(
          <div className="modal" role="dialog" aria-modal="true" onMouseDown={() => setOverlayOpen(false)}>
            <div className="card modal__card" onMouseDown={(e) => e.stopPropagation()}>
              <div className="card__body">
                <div className="modal__head">
                  <div className="modal__title">
                    {payOpenError ? '⚠️ ' + t('servicesOrder.pay.failed_title') : '💳 ' + t('servicesOrder.pay.window_title')}
                  </div>
                  <button className="btn modal__close" type="button" onClick={() => setOverlayOpen(false)} aria-label={t('common.close')}>
                    ✕
                  </button>
                </div>

                <div className="modal__content">
                  <p className="p">{payOpenError ? t('servicesOrder.pay.open_manually') : easyMode ? t('easy.order.pay') : t('servicesOrder.pay.complete_then_check')}</p>

                  {payOpenError && (
                    <div className="pre" style={{ marginTop: 10, borderColor: 'rgba(255,77,109,0.28)' }}>
                      {payOpenError}
                    </div>
                  )}

                  {lastPayUrl && !easyMode && (
                    <div className="pre" style={{ marginTop: 10, wordBreak: 'break-all', userSelect: 'text', fontSize: 12 }}>
                      {lastPayUrl}
                    </div>
                  )}

                  {copied && <div className="home-alert home-alert--ok" style={{ marginTop: 8 }}>✅ {t('connect.copy_link')}</div>}
                </div>

                <div className="actions actions--1" style={{ marginTop: 14 }}>
                  <button className="btn btn--primary" onClick={() => void retryOpenLast()} disabled={!lastPayUrl || openingPay} type="button">
                    {openingPay ? t('connect.wait') : t('servicesOrder.pay.reopen')}
                  </button>
                  <button className="btn" onClick={() => void handleCopyLink()} disabled={!lastPayUrl} type="button">
                    📋 {t('connect.copy_link')}
                  </button>
                  <button className="btn" onClick={() => void pollOnce()} type="button">
                    {easyMode ? t('easy.order.check') : '🔄 ' + t('servicesOrder.pay.poll')}
                  </button>
                  {easyMode && <a className="btn easy-return" href={easyCabinetLink}>{t('easy.order.back')}</a>}
                  {!easyMode && <button className="btn" onClick={continueAfterOrder} type="button">
                    → {assistantMode ? t('assistant.continue') : t('services.page.title')}
                  </button>}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {catHintOpen && catHintData &&
        createPortal(
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            onMouseDown={() => {
              sessionStorage.setItem(HINT_SESSION_PREFIX + catHintData.category_key, '1')
              setCatHintOpen(false)
            }}
          >
            <div className="card modal__card" onMouseDown={(e) => e.stopPropagation()}>
              <div className="card__body">
                {catHintData.hint_title && (
                  <div className="modal__head">
                    <div className="modal__title">{catHintData.hint_title}</div>
                  </div>
                )}

                <div className="modal__content">
                  <p className="p">{catHintData.hint_text}</p>
                </div>

                <div className={`actions actions--${catHintData.hint_button_label && catHintData.hint_button_url ? '2' : '1'}`} style={{ marginTop: 14 }}>
                  {catHintData.hint_button_label && catHintData.hint_button_url && (
                    <button
                      className="btn"
                      type="button"
                      onClick={() => {
                        sessionStorage.setItem(HINT_SESSION_PREFIX + catHintData.category_key, '1')
                        setCatHintOpen(false)
                        openCategoryHintUrl(catHintData.hint_button_url!, navigate)
                      }}
                    >
                      {catHintData.hint_button_label}
                    </button>
                  )}

                  <button
                    className="btn btn--primary"
                    type="button"
                    onClick={() => {
                      sessionStorage.setItem(HINT_SESSION_PREFIX + catHintData.category_key, '1')
                      setCatHintOpen(false)
                    }}
                  >
                    OK
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {easyMode ? (
        <section className="section" style={{maxWidth:460, margin:'16px auto'}}>
          {topError && <div role="alert" className="pre">{topError}</div>}
          {topError && !selected && <a className="btn btn--primary easy-return" href={easyCabinetLink}>{t('easy.order.back')}</a>}
          {!selected && !topError && tariffs.length === 0 && <p className="p">{t('servicesOrder.no_categories')}</p>}
          {created && shouldShowPay && otherUnpaid && <p role="status" className="home-alert">{t('easy.order.shared')}</p>}
          {created && <div className="easy-plan"><span>{selected?.title} №{created.userServiceId}</span></div>}
          {!selected && openOrders.map(order =>
            <button type="button" className="btn" key={order.userServiceId} style={{width:'100%',marginBottom:10}}
              onClick={() => {
                setSelected(tariffs.find(x => x.serviceId === order.serviceId)!)
                void resumeOrder(order)
              }}>
              {tariffs.find(x => x.serviceId === order.serviceId)?.title} №{order.userServiceId} · {t('easy.order.resume')}
            </button>
          )}
          {!selected && openOrders.length === 0 && tariffs.map(plan =>
            <button type="button" key={plan.serviceId} className="btn" style={{width:'100%',marginBottom:10}}
              onClick={() => setSelected(plan)}>
              {plan.title} · {fmtMoney(plan.price, plan.currency)} / {plan.periodHuman}
            </button>
          )}
          {selected && !created && <div className="card"><div className="card__body">
            <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',justifyContent:'space-between'}}>
              <span className="easy-plan">Shpun Easy</span>
              {me?.profile?.login && <span style={{color:'#c4cee5',fontSize:13,overflowWrap:'anywhere'}}>{me.profile.login}</span>}
            </div>
            <h1 className="h1" style={{margin:'12px 0 6px'}}>{selected.title}</h1>
            <div style={{fontSize:22,fontWeight:700}}>{fmtMoney(selected.price,selected.currency)} / {selected.periodHuman}</div>
            {selected.descr?.trim() && <details style={{marginTop:12}}><summary>{t('servicesOrder.plan_about')}</summary><p>{selected.descr}</p></details>}
            {calcCards.filter(row => row.key !== 'base' && row.key !== 'period').map(row =>
              <p key={row.key} className="p">{row.title} · {row.value}</p>)}
            <button type="button" className="btn btn--primary" style={{width:'100%',minHeight:52,marginTop:18}}
              disabled={creating || !!meError} onClick={() => void createOrder()}>
              {creating ? t('connect.wait') : needTopup > 0
                ? t('servicesOrder.step.checkout.order_pay') + ' ' + fmtMoney(toPay, currency)
                : t('servicesOrder.step.tariff.order')}
            </button>
            {tariffs.length > 1 && <button className="btn" type="button" disabled={creating}
              onClick={resetSelection}>{t('easy.order.other')}</button>}
          </div></div>}
        </section>
      ) : <div className="card">
        <div className="card__body">
          <h1 className="h1">{t('servicesOrder.title')}</h1>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <span className="chip chip--accent">
              💰 {t('home.tiles.balance')}: <b style={{ marginLeft: 4 }}>{fmtMoney(balanceAmount, currency)}</b>
            </span>
            <span className="chip">
              🎁 {t('home.tiles.bonus')}: <b style={{ marginLeft: 4 }}>{bonus}</b>
            </span>
            {hasDiscount && (
              <span className="chip chip--ok">
                🏷️ {t('servicesOrder.discount')}: <b style={{ marginLeft: 4 }}>-{Math.round(discountPercent)}%</b>
              </span>
            )}
          </div>

          {waitMsg && (!easyMode || shouldShowPay) && <div className="home-alert home-alert--ok" style={{ marginTop: 12 }}>{waitMsg}</div>}

          {topError && (
            <div className="pre" style={{ marginTop: 12, borderColor: 'rgba(255,77,109,0.28)' }}>
              {topError}
            </div>
          )}
        </div>
      </div>}

      {!easyMode && !selectedCat && (
        <div className="section">
          <div className="card">
            <div className="card__body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div>
                  <div className="h1">{t('servicesOrder.step.kind.title')}</div>
                </div>
                <button className="btn" onClick={leaveOrderStep} type="button" style={{ flexShrink: 0 }}>
                  ← {t('common.close')}
                </button>
              </div>

              <div className="kv" style={{ marginTop: 14 }}>
                {visibleCategories.length === 0 ? (
                  <div className="pre">{t('servicesOrder.no_categories')}</div>
                ) : (
                  visibleCategories.map((cat) => <CategoryCard key={cat.category_key} cat={cat} onClick={() => setSelectedCat(cat)} />)
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {selectedCat && !selected && (
        <div className="section">
          <div className="card">
            <div className="card__body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div>
                  <div className="h1" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {selectedCat.emoji && <span style={{ fontSize: 22 }}>{selectedCat.emoji}</span>}
                    {selectedCat.title}
                  </div>
                </div>

                <button className="btn" onClick={closeCategory} type="button" style={{ flexShrink: 0 }}>
                  ← {t('common.close')}
                </button>
              </div>
              {selectedCat.descr?.trim() && <ServiceNote>{selectedCat.descr}</ServiceNote>}

              {selectedCat.hint_button_label && selectedCat.hint_button_url && (
                <div className="actions actions--1" style={{ marginTop: 12 }}>
                  <button
                    className="btn"
                    onClick={() => openCategoryHintUrl(selectedCat.hint_button_url!, navigate)}
                    type="button"
                    style={{ borderColor: 'rgba(96,165,250,0.38)', color: 'rgba(147,197,253,1)' }}
                  >
                    {selectedCat.hint_button_label}
                  </button>
                </div>
              )}

              <div className="kv" style={{ marginTop: 14 }}>
                {tariffsInCat.map((tariff, idx) => {
                  const isHighlighted = selectedCat.recommended && idx === 0

                  return (
                    <button
                      key={tariff.serviceId}
                      type="button"
                      className={`kv__item so__tariffBtn${isHighlighted ? ' so__tariffCard--focus' : ''}`}
                      onClick={() => setSelected(tariff)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        cursor: 'pointer',
                        borderRadius: 14,
                        padding: 14,
                        border: `1.5px solid ${selectedTheme.borderColor}`,
                        background: selectedTheme.cardBg,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <div style={{ fontWeight: 900, fontSize: 15 }}>{tariff.title}</div>
                        <span
                          className="chip chip--accent"
                          style={{
                            borderColor: selectedTheme.borderColor,
                            boxShadow: `inset 0 0 0 1px ${selectedTheme.accentFrom}22`,
                          }}
                        >
                          {fmtMoney(tariff.price, tariff.currency)} / {tariff.periodHuman}
                        </span>
                      </div>

                      {tariff.descr?.trim() && <ServiceNote>{tariff.descr}</ServiceNote>}

                      <div className="actions actions--1" style={{ marginTop: 12 }}>
                        <span className="btn" style={getCategoryButtonStyle(selectedCat)}>
                          {t('servicesOrder.step.tariff.order')}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {selected && (
        <div className="section">
          {!easyMode && <div className="card">
            <div className="card__body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div className="h1">{selected.title}</div>
                <button className="btn" onClick={resetSelection} type="button" style={{ flexShrink: 0 }}>
                  ← {t('common.close')}
                </button>
              </div>

              {selected.descr?.trim() && (
                <ServiceNote title={t('servicesOrder.plan_about')}>{selected.descr}</ServiceNote>
              )}

              {!detailsCollapsed && calcCards.length > 0 && (
                <div className="kv kv--2" style={{ marginTop: 12 }}>
                  {calcCards.map((item) => (
                    <div key={item.key} className="kv__item">
                      <div className="kv__k">{item.title}</div>
                      <div className="kv__v" style={{ fontSize: 16 }}>{item.value}</div>
                    </div>
                  ))}
                </div>
              )}

              {!created ? (
                <div className="actions actions--1" style={{ marginTop: 14 }}>
                  <button
                    className="btn"
                    onClick={() => void createOrder()}
                    disabled={creating}
                    type="button"
                    style={{
                      ...getCategoryButtonStyle(selectedCat),
                      minHeight: 52,
                      fontSize: 16,
                    }}
                  >
                    {creating
                      ? t('connect.wait')
                      : needTopup > 0
                        ? `🛒 ${t('servicesOrder.step.checkout.order_pay')} ${fmtMoney(toPay, currency)}`
                        : `🚀 ${t('servicesOrder.step.checkout.connect')}`}
                  </button>
                </div>
              ) : (
                <div className="home-alert home-alert--ok" style={{ marginTop: 12 }}>
                  ✅ {t('servicesOrder.created')} USI: <b>{created.userServiceId}</b>
                </div>
              )}
            </div>
          </div>}

          {created && shouldShowPay && (
            <div className="section" ref={paymentSection}>
              {easyMode && paySystems.length > 0 && (
                <aside className="easy-payment-note" role="note">
                  <img src={easyIcon} width="44" height="44" alt="" />
                  <strong>{t('easy.order.returnHint')}</strong>
                </aside>
              )}
              <div className="card">
                <div className="card__body" style={{ padding: '12px 14px' }}>
                  <div
                    style={{
                      fontSize: easyMode ? 17 : 10,
                      fontWeight: 800,
                      letterSpacing: easyMode ? 0 : '0.12em',
                      textTransform: easyMode ? 'none' : 'uppercase',
                      color: easyMode ? '#f5f7ff' : 'rgba(255,255,255,0.35)',
                      marginBottom: 10,
                    }}
                  >
                    {t('payments.methods.title')}
                  </div>

                  <div style={{ fontSize: easyMode ? 14 : 12, color: easyMode ? '#dae4ff' : 'rgba(255,255,255,0.42)', marginBottom: 10 }}>
                    {t('servicesOrder.pay.choose')}: <strong style={{ color: 'rgba(255,255,255,0.72)' }}>{fmtMoney(toPay, currency)}</strong>
                  </div>

                  {paySystems.length === 0 ? (
                    <div className="pre" style={{ marginTop: 12 }}>{t('servicesOrder.pay.none')}</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
                      {paySystems.map((ps, idx) => {
                        const accent = methodAccent(ps, t)

                        return (
                          <button
                            key={ps.shm_url || idx}
                            type="button"
                            onClick={() => void startPay(ps)}
                            disabled={!ps.shm_url || openingPay}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 12,
                              padding: '12px 14px',
                              borderRadius: 11,
                              width: '100%',
                              textAlign: 'left',
                              background: 'rgba(255,255,255,0.06)',
                              border: '0.5px solid rgba(255,255,255,0.10)',
                              borderLeft: `3px solid ${accent.stripe}`,
                              cursor: !ps.shm_url || openingPay ? 'not-allowed' : 'pointer',
                              opacity: !ps.shm_url || openingPay ? 0.65 : 1,
                            }}
                          >
                            <span style={{ fontSize: 20, flexShrink: 0, lineHeight: 1 }}>
                              {accent.icon}
                            </span>

                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: 13,
                                  fontWeight: 800,
                                  color: 'rgba(255,255,255,0.92)',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {ps.name || t('servicesOrder.pay.method')}
                              </div>

                              <div style={{ fontSize: 10, color: accent.hintColor, marginTop: 2 }}>
                                {accent.hint}
                              </div>
                            </div>

                            <div
                              style={{
                                fontSize: 14,
                                fontWeight: 900,
                                color: accent.amountColor,
                                flexShrink: 0,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {openingPay ? t('connect.wait') : fmtMoney(toPay, currency)}
                            </div>

                            <span style={{ fontSize: 14, color: accent.stripe, opacity: 0.7, flexShrink: 0 }}>
                              →
                            </span>
                          </button>
                        )
                      })}

                      <p style={{ fontSize: easyMode ? 13 : 11, color: easyMode ? '#c4cee5' : 'rgba(255,255,255,0.28)', lineHeight: 1.4, marginTop: 4 }}>
                        {t(easyMode ? 'easy.order.auto' : 'servicesOrder.pay.complete_hint')}
                      </p>
                    </div>
                  )}

                  <div className={easyMode ? "actions actions--1" : "actions actions--2"} style={{ marginTop: 12 }}>
                    <button className="btn" onClick={() => void pollOnce()} type="button">
                      {easyMode ? t('easy.order.check') : '🔄 ' + t('servicesOrder.pay.poll')}
                    </button>
                    {!easyMode && <button className="btn" onClick={continueAfterOrder} type="button">
                      → {assistantMode ? t('assistant.continue') : t('services.page.title')}
                    </button>}
                  </div>

                  {lastPayUrl && !easyMode && (
                    <div className="pre" style={{ marginTop: 10, wordBreak: 'break-all', opacity: 0.55, fontSize: 11 }}>
                      {lastPayUrl}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {easyMode && created && !shouldShowPay && (
            <div key={created.status} className={created.status === "active" ? "card easy-outcome easy-success" : "card easy-outcome"} role="status"><div className="card__body">
              {created.status === 'active' ? (
                <div aria-hidden="true" className="easy-celebration">
                  <svg className="easy-done" viewBox="0 0 64 64">
                    <circle cx="32" cy="32" r="28" />
                    <path d="M18 33l9 9 19-21" />
                  </svg>
                  {Array.from({length:12}, (_,i) => (
                    <span key={i} style={{transform:'rotate('+i*30+'deg)'}}><i /></span>
                  ))}
                </div>
              ) : <svg aria-hidden="true" className="easy-wait" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28"/></svg>}
              <strong>{created.status === 'active' ? t('easy.order.ready') : t('easy.order.wait')}</strong>
              {created.status === 'active' ?
                <a className="btn btn--primary easy-return" href={easyCabinetLink}>
                  {t('easy.order.returnToApp')}
                  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
                </a> :
                <p className="easy-hint">{t('easy.order.waitHint')}</p>}
              {created.status !== 'active' && <button className="btn" type="button" onClick={() => void pollOnce()}>
                {t('easy.order.refresh')}
              </button>}
              {created.status !== 'active' && <a className="btn easy-return" href={easyCabinetLink}>{t('easy.order.back')}</a>}
            </div></div>
          )}
          {!easyMode && created && !shouldShowPay && (
            <div className="actions actions--1" style={{ marginTop: 12 }}>
              <button
                className="btn"
                onClick={continueAfterOrder}
                type="button"
                style={{
                  ...getCategoryButtonStyle(selectedCat),
                  minHeight: 52,
                }}
              >
                → {assistantMode ? t('assistant.continue') : t('services.page.title')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default ServicesOrder
