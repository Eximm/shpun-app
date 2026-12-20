// Continue only to the same site's consent screen. Login itself grants no access.
export function resumeEasyLogin(consume = true): boolean {
  if (location.pathname !== "/login/easy") return false;
  const key = "shpun.easy.login.v1";
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return false;
    if (consume) sessionStorage.removeItem(key);
    const { state, challenge, started, pilot } = JSON.parse(raw);
    const valid = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
    const elapsed = Date.now() - started;
    if (location.protocol !== "https:" || !Number.isSafeInteger(started) || elapsed < 0 ||
        elapsed >= 30 * 60_000 || !valid(state) || !valid(challenge)) return false;
    if (!consume) return true;
    const params = new URLSearchParams({
      client_id: "shpun-easy", redirect_uri: location.origin + "/easy/callback",
      state, code_challenge: challenge, code_challenge_method: "S256",
    });
    location.replace((pilot === true ? "/api/v1/easy/authorize?" : "/easy/authorize?") + params);
    return true;
  } catch {
    return false;
  }
}
