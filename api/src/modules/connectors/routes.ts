import type { FastifyInstance } from "fastify";
import { linkDb } from "../../shared/linkdb/db.js";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { ensureAdmin } from "../admin/routes.js";

const icons = ["📶", "ℹ️", "📢", "✨", "🧪", "📲", "🎁", "⚠️"];
type Message = { enabled: boolean; icon: string; ru: string; en: string };
type Settings = { version: number; easyEnabled: boolean; flexEasy: boolean; flex: Message; easy: Message };
const defaults: Settings = {
  version: 0, easyEnabled: true, flexEasy: false,
  flex: { enabled: true, icon: "📶", ru: "Flex Plus доступен в настройке основного ключа.", en: "Flex Plus is available in the main key’s setup." },
  easy: { enabled: false, icon: "🧪", ru: "Приглашаем протестировать Shpun Easy на Android.", en: "Try Shpun Easy for Android." },
};
function valid(m: Message) {
  return m && typeof m.enabled === "boolean" && icons.includes(m.icon) &&
    [m.ru, m.en].every(s => typeof s === "string" && s.length <= 160 && !/[\x00-\x1f\x7f]/.test(s)) &&
    (!m.enabled || !!m.ru.trim());
}
const clean = (m: Message) => ({ enabled: m.enabled, icon: m.icon, ru: m.ru.trim(), en: m.en.trim() });

export async function connectorRoutes(app: FastifyInstance, authorize = ensureAdmin) {
  linkDb.exec(`CREATE TABLE IF NOT EXISTS app_connectors (
    id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, messages TEXT NOT NULL,
    flex_owner INTEGER NOT NULL DEFAULT 0)`);
  function write(s: Settings, version: number) {
    const { easyEnabled, flexEasy } = s;
    linkDb.prepare(`INSERT OR REPLACE INTO app_connectors(id,version,messages,flex_owner)
      VALUES (1,?,?,0)`).run(version, JSON.stringify({ flex: clean(s.flex), easy: clean(s.easy), easyEnabled, flexEasy }));
  }
  function read(): Settings {
    const row = linkDb.prepare("SELECT version,messages FROM app_connectors WHERE id=1").get() as
      { version: number; messages: string } | undefined;
    if (!row) return defaults;
    const { flex, easy, easyEnabled, flexEasy } = JSON.parse(row.messages);
    return { flex, easy, easyEnabled, flexEasy, version: row.version };
  }
  // Keep existing messages. Never convert a pilot grant into global Flex access.
  linkDb.transaction(() => {
    const s = read();
    if (!linkDb.prepare("SELECT 1 FROM app_connectors WHERE id=1").get()) write(defaults, 0);
    else if (s.easyEnabled === undefined && s.flexEasy === undefined)
      write({ ...s, easyEnabled: true, flexEasy: false }, s.version + 1);
  }).immediate();
  const save = linkDb.transaction((s: Settings) => {
    if (read().version !== s.version) return null;
    write(s, s.version + 1);
    return read();
  });
  app.get("/connectors", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const session = getSessionFromRequest(req);
    if (!session?.shmSessionId) return reply.code(401).send({ error: "unauthorized" });
    const s = read();
    return { ok: true, flex: s.flex.enabled ? s.flex : null, easy: s.easy.enabled ? s.easy : null,
      easyEnabled: s.easyEnabled === true, flexEasy: s.flexEasy === true };
  });
  app.route<{ Body: Settings }>({
    method: ["GET", "PUT"], url: "/admin/connectors", bodyLimit: 8192,
    async handler(req, reply) {
      reply.header("Cache-Control", "no-store");
      const session = getSessionFromRequest(req);
      if (!session?.shmSessionId) return reply.code(401).send({ error: "unauthorized" });
      if (!await authorize(session.shmSessionId)) return reply.code(403).send({ error: "not_admin" });
      if (req.method !== "PUT") return { ok: true, settings: read(), icons };
      const s = req.body;
      if (!s || !Number.isSafeInteger(s.version) || typeof s.flexEasy !== "boolean" ||
          typeof s.easyEnabled !== "boolean" || !valid(s.flex) || !valid(s.easy))
        return reply.code(400).send({ error: "invalid_settings" });
      const settings = save.immediate(s);
      if (!settings) return reply.code(409).send({ error: "stale" });
      return { ok: true, settings, icons };
    },
  });
}
