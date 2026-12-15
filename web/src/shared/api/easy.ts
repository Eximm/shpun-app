type Download = { file: Blob; error?: never } | { error: "services.easy.limit" | "services.easy.login" |
  "services.easy.refresh" | "services.easy.failed"; file?: never };

export async function requestEasyApk(usi: number, signal: AbortSignal): Promise<Download> {
  const res = await fetch("/api/v1/easy/apk", {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/json", "X-Easy-Download": "1" },
    body: JSON.stringify({ usi }), signal,
  });
  if (res.status === 429) return { error: "services.easy.limit" };
  if (res.status === 401) return { error: "services.easy.login" };
  if ([404,409].includes(res.status)) return { error: "services.easy.refresh" };
  if (res.status !== 200 || res.headers.get("content-type")?.split(";")[0] !== "application/vnd.android.package-archive") {
    return { error: "services.easy.failed" };
  }
  const file = await res.blob();
  if (await file.slice(0, 4).text() !== "PK\x03\x04") return { error: "services.easy.failed" };
  return { file };
}

export function normalizeEasyCode(value: string): string {
  const digits = value.trim().replace(/[ \u00a0\u202f]/g, "");
  return /^[0-9]{6}$/.test(digits) ? digits : "";
}

export async function bindEasy(usi: number, value: string, idempotencyKey: string, signal: AbortSignal) {
  const code = normalizeEasyCode(value);
  if (!code) return "invalid";
  const res = await fetch("/api/v1/easy/bindings", {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/json", "X-Easy-Bind": "1", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ usi, code }), signal,
  });
  if (res.status === 401) return "login";
  if (res.status === 429) return "limit";
  if (res.status === 404) return "unknown";
  if (res.status === 409) return "refresh";
  if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return "failure";
  const data = await res.json();
  if (res.status === 202 && data?.state === "pending" && data.requestId) return "pending";
  if (res.status === 200 && data?.state === "bound" && data.deviceId) return "bound";
  return "failure";
}
