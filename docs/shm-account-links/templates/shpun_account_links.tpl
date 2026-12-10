{{ # Install as a protected user template: authenticated user only, never public.
   # Expose only the current user's provider address and verification claim.
   # No provider tokens, passwords, subject IDs or other settings are returned. }}
{{ IF NOT user.id }}
  {{ toJson({ ok = 0, error = "not_authenticated" }) }}
  {{ RETURN }}
{{ END }}
{{ rows = user.logins.items({ admin = 1, where = { user_id = user.id }, limit = 100 }) }}
{{ # Optional, idempotent synchronization after OAuth. Trust only stored claims;
   # never accept an email or verified flag from request parameters. }}
{{ sync_type = "" }}
{{ IF request.params.sync_provider == "google" }}{{ sync_type = "google_oauth2" }}{{ END }}
{{ IF request.params.sync_provider == "yandex" }}{{ sync_type = "yandex_oauth2" }}{{ END }}
{{ IF sync_type }}
  {{ FOREACH row IN rows }}
    {{ proof = row.get_settings || {} }}
    {{ IF row.get_type == sync_type AND proof.email.verified }}
      {{ own_email = null }}
      {{ own_count = 0 }}
      {{ FOREACH candidate IN rows }}
        {{ IF candidate.get_type == "email" }}
          {{ own_count = own_count + 1 }}
          {{ IF candidate.get_login == row.get_login }}{{ own_email = candidate }}{{ END }}
        {{ END }}
      {{ END }}
      {{ IF NOT own_email AND own_count < 3 }}
        {{ ignored = user.set_email({ email = row.get_login }) }}
        {{ matching = user.logins.items({ admin = 1, where = { user_id = user.id, type = "email", login = row.get_login }, limit = 1 }) }}
        {{ own_email = matching.0 }}
      {{ END }}
      {{ IF NOT own_email }}
        {{ toJson({ ok = 0, error = "provider_email_sync_failed" }) }}{{ RETURN }}
      {{ END }}
      {{ email_settings = own_email.get_settings || {} }}
      {{ IF NOT email_settings.email }}{{ email_settings.email = {} }}{{ END }}
      {{ email_settings.email.verified = 1 }}
      {{ ignored = own_email.set_settings(email_settings) }}
    {{ END }}
  {{ END }}
{{ END }}
{{ accounts = [] }}
{{ FOREACH row IN rows }}
  {{ IF row.get_type == "google_oauth2" OR row.get_type == "yandex_oauth2" }}
    {{ settings = row.get_settings || {} }}
    {{ accounts.push({ login = row.get_login, type = row.get_type, emailVerified = settings.email.verified ? 1 : 0 }) }}
  {{ END }}
{{ END }}
{{ toJson({ ok = 1, accounts = accounts }) }}
