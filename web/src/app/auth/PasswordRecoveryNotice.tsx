import { useState } from "react";
import { apiFetch } from "../../shared/api/client";
import { useI18n } from "../../shared/i18n";

export function PasswordRecoveryNotice({ email }: { email: string }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  async function send() {
    setBusy(true); setFailed(false);
    try {
      await apiFetch("/auth/password-reset", { method: "POST", body: { login: email } });
      setSent(true);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <div role="status">
    <p className="p">{t(sent ? "password.setup.sent" : "password.setup.recovery")}</p>
    <p className="pre">{email}</p>
    {failed && <p className="auth__errorText">{t("login.forgot.failed")}</p>}
    {!sent && <button className="btn btn--primary" type="button" disabled={busy} onClick={() => void send()}>
      {t(busy ? "login.forgot.sending" : "password.setup.send")}
    </button>}
  </div>;
}
