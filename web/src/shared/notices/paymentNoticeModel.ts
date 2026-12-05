export type NoticePlacement = "top" | "methods" | "requisites";
export type NoticeDraft = {
  title: string; body: string; placement: NoticePlacement; enabled: boolean; sortOrder: number;
  icon: string; accent: string; tinted: boolean; expanded: boolean; locale: "all" | "ru" | "en";
  startsAt: string | null; endsAt: string | null; action: { label: string; url: string } | null;
};
export type NoticeContent = Pick<NoticeDraft, "title" | "body" | "placement" | "sortOrder" | "icon" | "accent" | "tinted" | "expanded" | "action"> & { id: string; version: number };
export type PaymentNotice = NoticeDraft & { id: string; version: number; updatedAt: string };
export const emptyNotice = (): NoticeDraft => ({ title: "", body: "", placement: "methods", enabled: false,
  sortOrder: 100, icon: "ⓘ", accent: "#8ed6ff", tinted: true, expanded: false, locale: "all",
  startsAt: null, endsAt: null, action: null });
export function noticePayload(item: NoticeDraft): NoticeDraft {
  return { title: item.title.trim(), body: item.body.trim(), placement: item.placement, enabled: item.enabled,
    sortOrder: item.sortOrder, icon: item.icon, accent: item.accent, tinted: item.tinted,
    expanded: item.expanded, locale: item.locale, startsAt: item.startsAt, endsAt: item.endsAt, action: item.action };
}
export function safeNoticeAction(url: string): boolean {
  if (/[\s\\\u0000-\u001f]/u.test(url)) return false;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try { const parsed = new URL(url); return parsed.protocol === "https:" && !parsed.username && !parsed.password; }
  catch { return false; }
}
export function localDateInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function isoDateInput(value: string): string | null {
  return value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : null;
}
