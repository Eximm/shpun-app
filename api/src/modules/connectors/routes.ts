import type { FastifyInstance } from "fastify";
import { linkDb } from "../../shared/linkdb/db.js";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { ensureAdmin } from "../admin/routes.js";

const icons = ["📶", "ℹ️", "📢", "✨", "🧪", "📲", "🎁", "⚠️"];
type Message = { enabled: boolean; icon: string; ru: string; en: string };
type Settings = { version: number; flexEasy: boolean; flex: Message; easy: Message };
const defaults: Settings = {
  version: 0, flexEasy: false,
  flex: { enabled: true, icon: "📶", ru: "Flex Plus доступен в настройке основного ключа.", en: "Flex Plus is available in the main key’s setup." },
  easy: { enabled: false, icon: "🧪", ru: "Приглашаем протестировать Shpun Easy на Android.", en: "Try Shpun Easy for Android." },
};
function valid(m: Message) {
  return m && typeof m.enabled === "boolean" && icons.includes(m.icon) &&
    [m.ru, m.en].every(s => typeof s === "string" && s.length <= 160 && !/[\x00-\x1f\x7f]/.test(s)) &&
    (!m.enabled || !!m.ru.trim());
}
const clean = (m: Message) => ({ enabled: m.enabled, icon: m.icon, ru: m.ru.trim(), en: m.en.trim() });

export async function connectorRoutes(app: FastifyInstance, authorize = ensureAdmin,
  pilotOwner = Number(process.env.EASY_CONNECTOR_OWNER_ID)) {
  const ready = Number.isSafeInteger(pilotOwner) && pilotOwner > 0;
  linkDb.exec(`CREATE TABLE IF NOT EXISTS app_connectors (
    id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, messages TEXT NOT NULL,
    flex_owner INTEGER NOT NULL DEFAULT 0)`);
  const read = () => {
    const row = linkDb.prepare("SELECT * FROM app_connectors WHERE id=1").get() as
      { version: number; messages: string; flex_owner: number } | undefined;
    return row ? { ...JSON.parse(row.messages), version: row.version,
      flexEasy: ready && row.flex_owner === pilotOwner } as Settings : defaults;
  };
  const save = linkDb.transaction((s: Settings) => {
    if (read().version !== s.version) return null;
    linkDb.prepare(`INSERT OR REPLACE INTO app_connectors(id,version,messages,flex_owner)
      VALUES (1,?,?,?)`).run(s.version + 1, JSON.stringify({ flex: clean(s.flex), easy: clean(s.easy) }),
        s.flexEasy ? pilotOwner : 0);
    return read();
  });
  app.get("/connectors", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const session = getSessionFromRequest(req);
    if (!session?.shmSessionId) return reply.code(401).send({ error: "unauthorized" });
    const s = read();
    return { ok: true, flex: s.flex.enabled ? s.flex : null, easy: s.easy.enabled ? s.easy : null,
      flexEasy: s.flexEasy && session.shmUserId === pilotOwner };
  });
  app.route<{ Body: Settings }>({
    method: ["GET", "PUT"], url: "/admin/connectors", bodyLimit: 8192,
    async handler(req, reply) {
      reply.header("Cache-Control", "no-store");
      const session = getSessionFromRequest(req);
      if (!session?.shmSessionId) return reply.code(401).send({ error: "unauthorized" });
      if (!await authorize(session.shmSessionId)) return reply.code(403).send({ error: "not_admin" });
      if (req.method !== "PUT") return { ok: true, settings: read(), icons, ready };
      const s = req.body;
      if (!s || !Number.isSafeInteger(s.version) || typeof s.flexEasy !== "boolean" ||
          (s.flexEasy && !ready) || !valid(s.flex) || !valid(s.easy))
        return reply.code(400).send({ error: "invalid_settings" });
      const settings = save.immediate(s);
      if (!settings) return reply.code(409).send({ error: "stale" });
      return { ok: true, settings, icons, ready };
    },
  });
}
