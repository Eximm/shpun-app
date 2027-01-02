// api/src/modules/gateway/trafficRoutes.ts
//
// Admin routes for per-backend gateway traffic. Everything is read from our own
// storage, so the tab keeps working while the gateway itself is unreachable.

import type { FastifyInstance } from "fastify";
import { isValidHaproxyName } from "../../shared/haproxy/runtimeCommands.js";
import { listMonitoredServers } from "../serverStatus/repo.js";
import { isRoutingGateway, loadGateway, requireAdmin } from "./routes.js";
import { applyTrafficInterval, startTrafficCollector } from "./trafficCollector.js";
import {
  EMPTY_TRAFFIC_LABEL,
  getTrafficSettings,
  getTrafficState,
  listBackendTraffic,
  listTrafficLabels,
  queryTrafficHistory,
  saveTrafficLabel,
  trafficCollectedSince,
  updateTrafficSettings,
} from "./trafficRepo.js";

/** Data older than this is shown as stale: three missed cycles, at least 3 min. */
function staleAfterSec(intervalSec: number): number {
  return Math.max(180, intervalSec * 3);
}

export async function gatewayTrafficRoutes(app: FastifyInstance) {
  startTrafficCollector(
    () => listMonitoredServers()
      .filter((r) => isRoutingGateway(r) && Number(r.active) !== 0)
      .map((r) => ({ id: r.id, host: r.host })),
    app.log,
  );

  // GET /api/admin/gateways/:id/traffic — per-backend summary.
  app.get("/admin/gateways/:id/traffic", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const gw = loadGateway(req, reply);
    if (!gw) return;

    const now = Math.floor(Date.now() / 1000);
    const settings = getTrafficSettings();
    const state = getTrafficState(gw.id);
    const backends = listBackendTraffic(gw.id, now);
    const labels = listTrafficLabels(gw.id);
    const lastSampleAt = backends.reduce<number | null>((m, b) => Math.max(m ?? 0, b.lastTs), null);
    const stale = state.lastOkAt != null && now - state.lastOkAt > staleAfterSec(settings.intervalSec);
    const status = stale ? "stale" : backends.length > 0 ? "ok" : state.lastOkAt != null ? "warming" : "no_data";

    return reply.send({
      ok: true,
      status,
      now,
      lastOkAt: state.lastOkAt,
      lastError: state.lastError,
      collectedSince: trafficCollectedSince(gw.id),
      settings,
      backends: backends.map(({ lastTs, inBps, outBps, sessionsCur, ...totals }) => {
        // "Now" only exists for backends seen in the latest, fresh poll.
        const live = !stale && lastTs === lastSampleAt;
        return {
          ...totals,
          ...(labels.get(totals.backend) ?? EMPTY_TRAFFIC_LABEL),
          inBps: live ? inBps : null,
          outBps: live ? outBps : null,
          sessionsCur: live ? sessionsCur : null,
        };
      }),
    });
  });

  // GET /api/admin/gateways/:id/traffic/history?backend=…&range=24h|7d
  app.get("/admin/gateways/:id/traffic/history", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const gw = loadGateway(req, reply);
    if (!gw) return;
    const { backend, range = "24h" } = (req.query ?? {}) as { backend?: unknown; range?: unknown };
    if (!isValidHaproxyName(backend)) return reply.code(400).send({ ok: false, error: "invalid_name" });
    if (range !== "24h" && range !== "7d") return reply.code(400).send({ ok: false, error: "invalid_range" });
    return reply.send({ ok: true, backend, range, ...queryTrafficHistory(gw.id, backend, range, Math.floor(Date.now() / 1000)) });
  });

  // PUT /api/admin/gateways/:id/traffic/label — { backend, label, note, pinned }.
  app.put("/admin/gateways/:id/traffic/label", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const gw = loadGateway(req, reply);
    if (!gw) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!isValidHaproxyName(body.backend)) return reply.code(400).send({ ok: false, error: "invalid_name" });
    const label = saveTrafficLabel(gw.id, body.backend, body);
    if (!label) return reply.code(400).send({ ok: false, error: "invalid_label" });
    return reply.send({ ok: true, ...label });
  });

  // PUT /api/admin/gateways/traffic/settings — { intervalSec? }.
  app.put("/admin/gateways/traffic/settings", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return reply.code(400).send({ ok: false, error: "invalid_settings" });
    }
    const settings = updateTrafficSettings(body as Record<string, unknown>);
    if (!settings) return reply.code(400).send({ ok: false, error: "invalid_settings" });
    applyTrafficInterval(settings.intervalSec);
    return reply.send({ ok: true, settings });
  });
}
