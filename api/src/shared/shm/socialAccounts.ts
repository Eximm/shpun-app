import { shmFetch } from "./shmClient.js";

export function socialProvidersEnabled() {
  return process.env.SHPUN_OAUTH_GOOGLE_ENABLED === "true" || process.env.SHPUN_OAUTH_YANDEX_ENABLED === "true";
}
export async function readSocialAccounts(sessionId: string, syncProvider?: "google" | "yandex"): Promise<Array<{ login: string; type: string; emailVerified: boolean }>> {
  const response = await shmFetch<any>(sessionId, "v1/template/shpun_account_links", { method: "POST",
    ...(syncProvider ? { body: { sync_provider: syncProvider } } : {}) });
  const data = response.json;
  if (!response.ok || data?.ok !== 1 || !Array.isArray(data.accounts)) throw new Error("provider_claims_unavailable");
  return data.accounts.filter((row: any) => ["google_oauth2", "yandex_oauth2"].includes(row.type)
    && typeof row.login === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.login))
    .map((row: any) => ({ login: row.login.trim().toLowerCase(), type: row.type, emailVerified: row.emailVerified === 1 || row.emailVerified === true }));
}
