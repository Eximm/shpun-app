import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { ensureAdmin } from "../admin/routes.js";
import { createNotice, deleteNotice, listNotices, normalizeDraft, NOTICE_PLACEMENTS, publishedNotices, updateNotice, type NoticeDraft } from "./repo.js";

const properties = {
  title: { type: "string", minLength: 1, maxLength: 120 },
  body: { type: "string", minLength: 1, maxLength: 6000 },
  placement: { type: "string", enum: NOTICE_PLACEMENTS },
  enabled: { type: "boolean" }, sortOrder: { type: "integer", minimum: -10000, maximum: 10000 },
  icon: { type: "string", maxLength: 12 }, accent: { type: "string", pattern: "^#[a-fA-F0-9]{6}$" },
  tinted: { type: "boolean" }, expanded: { type: "boolean" }, locale: { type: "string", enum: ["all", "ru", "en"] },
  startsAt: { type: ["string", "null"], maxLength: 40, format: "date-time" }, endsAt: { type: ["string", "null"], maxLength: 40, format: "date-time" },
  action: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["label", "url"],
    properties: { label: { type: "string", minLength: 1, maxLength: 80 }, url: { type: "string", minLength: 1, maxLength: 1000 } } }] },
};
const params = { type: "object", additionalProperties: false, required: ["id"], properties: {
  id: { type: "string", pattern: "^[a-f0-9-]{36}$" },
} };
const version = { type: "integer", minimum: 1 };

export async function paymentNoticeRoutes(app: FastifyInstance, authorize = ensureAdmin) {
  const requireSession = (req: FastifyRequest, reply: FastifyReply) => {
    const session = getSessionFromRequest(req);
    if (!session?.shmSessionId) { reply.code(401).send({ ok: false, error: "unauthorized" }); return null; }
    return session;
  };
  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    const session = requireSession(req, reply);
    if (!session) return false;
    if (!(await authorize(session.shmSessionId))) { reply.code(403).send({ ok: false, error: "not_admin" }); return false; }
    return true;
  };

  app.get<{ Querystring: { locale?: "ru" | "en" } }>("/payment-notices", { schema: { querystring: {
    type: "object", additionalProperties: false, properties: { locale: { type: "string", enum: ["ru", "en"] } },
  } } }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!requireSession(req, reply)) return;
    const items = publishedNotices(req.query.locale ?? "ru").map(({ enabled: _enabled, startsAt: _start, endsAt: _end, locale: _locale, updatedAt: _updated, ...item }) => item);
    return { ok: true, items };
  });
  app.get("/admin/payment-notices", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!(await requireAdmin(req, reply))) return;
    return { ok: true, items: listNotices() };
  });
  app.post<{ Body: NoticeDraft }>("/admin/payment-notices", { schema: { body: {
    type: "object", additionalProperties: false, required: Object.keys(properties), properties,
  } } }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const draft = normalizeDraft(req.body);
    if (!draft) return reply.code(400).send({ ok: false, error: "invalid_notice" });
    const item = createNotice(draft);
    if (!item) return reply.code(409).send({ ok: false, error: "notice_limit" });
    return reply.code(201).send({ ok: true, item });
  });
  app.put<{ Params: { id: string }; Body: NoticeDraft & { version: number } }>("/admin/payment-notices/:id", { schema: {
    params, body: { type: "object", additionalProperties: false, required: [...Object.keys(properties), "version"], properties: { ...properties, version } },
  } }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const { version: expectedVersion, ...input } = req.body;
    const draft = normalizeDraft(input);
    if (!draft) return reply.code(400).send({ ok: false, error: "invalid_notice" });
    const item = updateNotice(req.params.id, expectedVersion, draft);
    if (item === "missing" || item === "conflict") return reply.code(item === "missing" ? 404 : 409).send({ ok: false, error: `notice_${item}` });
    return { ok: true, item };
  });
  app.delete<{ Params: { id: string }; Querystring: { version: number } }>("/admin/payment-notices/:id", { schema: {
    params, querystring: { type: "object", additionalProperties: false, required: ["version"], properties: { version } },
  } }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const result = deleteNotice(req.params.id, req.query.version);
    if (result !== "deleted") return reply.code(result === "missing" ? 404 : 409).send({ ok: false, error: `notice_${result}` });
    return { ok: true };
  });
}
