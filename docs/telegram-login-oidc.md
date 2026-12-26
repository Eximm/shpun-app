# Official Telegram Login rollout

Uses Telegram's current `https://oauth.telegram.org/js/telegram-login.js?6` SDK.
Users select an account on Telegram's own screen. Shpun does not clear Telegram
cookies or imitate the Telegram account selector. The previous unpublished
Mini App approval-code approach was removed.

## Preparation (no production switch yet)

Deploy API and web with `TELEGRAM_OIDC_ENABLED=0` or unset. Existing login and
profile binding continue using the legacy widget. Existing Mini App authentication
is unchanged. No billing schema or upstream billing code changes are needed.

Before switching, verify the production origin has no restrictive
`Cross-Origin-Opener-Policy: same-origin` header, including headers from proxies.
Use `same-origin-allow-popups` if COOP is required.

## Owner action in BotFather (only after the compatible release is deployed)

1. Open the current bot > Login Widget > Switch to OpenID Connect Login.
2. Register `https://app.shpun.net` and SDK return URLs
   `https://app.shpun.net/login`, `https://app.shpun.net/login/easy`,
   `https://app.shpun.net/profile`, `https://app.shpun.net/profile/settings`.
   The SDK uses `location.origin + location.pathname`; register other actual
   entry URLs too if login/binding is offered there. Do not include URL fragments.
3. Keep the default RS256 signing algorithm (ES256 is also supported).
4. Configure `TELEGRAM_OIDC_CLIENT_ID` using the Client ID displayed by BotFather
   and set `TELEGRAM_OIDC_ENABLED=1` for the API. Its `SHM_TELEGRAM_BOT_TOKEN`
   must belong to this bot. Recreate only the API to apply environment changes.
5. Test login, registration and profile binding with real Telegram accounts on
   mobile and desktop. Check that account selection works on the actual Telegram
   screen; do not claim its exact UI can be controlled by Shpun.

No Client Secret is needed for the SDK ID-token flow used here. Never request
that a secret be sent through chat. Switching BotFather back to the legacy mode
and disabling the feature restores the old UI if rollback is necessary.

## Security and billing adapter

The API issues a random five-minute nonce and a separate browser secret; only
the secret hash is stored in an additive SQLite request table. The nonce goes
to the official SDK. The callback submits the ID token to the backend, which
uses `jose` and Telegram's fixed JWKS URL to validate signature, issuer, audience,
expiry, issued-at age and nonce. Only RS256/ES256 are accepted. Signed profile `id`
is used as Telegram ID; OIDC `sub` is never substituted for Telegram ID.

Requests are atomically consumed before creating a fresh local session. Login
versus registration is stored at initiation and cannot be changed at completion.
Profile binding additionally requires the same authenticated Shpun user both at
initiation and completion. Forged/expired tokens never reach billing.

Because SHM accepts classic signed Telegram payloads, the server converts only
the verified OIDC identity to that native format using the existing bot secret.
The resulting payload stays server-side and goes through the existing SHM
login/registration/binding adapter and conflict checks. This preserves existing
billing identities, referral attribution and account bindings.

Tests: `api/npm run test:telegram-oidc`, existing Telegram fallback/binding tests,
API/web builds, localization checks, and `web/npm run test:telegram-oidc-browser`
(fixture SDK/API via Playwright; real Telegram account selection remains a live
rollout check).
