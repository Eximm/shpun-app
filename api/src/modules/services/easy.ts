import type { FastifyInstance, FastifyRequest } from "fastify";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getSessionFromRequest } from "../../shared/session/sessionStore.js";
import { shmGetUserServices, shmShpunAppConnectGet } from "../../shared/shm/shmClient.js";

type Links = (raw: string) => { subscriptionUrl: string; subscriptionUrlMirror: string | null };
type Service = {user_service_id: number; user_id?: number; parent?: number; service?: {category?: string}; status?: string};

export async function registerEasy(app: FastifyInstance, links: Links, subscriptionHosts: string[]) {
  const config = process.env.EASY_CABINET_CONFIG;
  if (!config) return (_owner: number) => false;
  const origins = (process.env.APP_ORIGIN || "").split(",").map(x=>x.trim()).filter(x=>x.startsWith("https://"));
  const { modulePath, python, release, owners } = JSON.parse(readFileSync(config,"utf8"));
  if (!origins.length || !isAbsolute(modulePath) || !process.env.DATA_DIR ||
      !Array.isArray(owners) || !owners.length || !owners.every(id=>Number.isSafeInteger(id) && id>0)) {
    throw Error("Invalid Easy cabinet configuration");
  }
  const enabled = (owner: number) => owners.includes(owner);
  const { createCabinet } = await import(pathToFileURL(modulePath).href);
  const db = new Database(join(process.env.DATA_DIR,"easy-cabinet.sqlite"));
  app.addHook("onClose",async ()=>{db.close()});
  const authorizeOwner = (req: FastifyRequest) => {
    if (!origins.includes(req.headers.origin || "") || req.headers["x-easy-download"] !== "1" ||
        req.headers["content-type"]?.split(";")[0].trim() !== "application/json") return {forbidden:true};
    const session = getSessionFromRequest(req);
    const owner = Number(session?.shmUserId ?? session?.userId);
    const sid = session?.shmSessionId;
    if (!sid) return null;
    if (!enabled(owner)) return {forbidden:true};
    const stillValid = () => {
      const current = getSessionFromRequest(req);
      return current?.shmSessionId === sid && Number(current.shmUserId ?? current.userId) === owner;
    };
    return {
      owner, stillValid,
      async listServices() {
        if (!stillValid()) throw Error("Session changed");
        const items = [];
        const seen = new Set<number>();
        for (let offset=0; offset<1000; offset+=50) {
          const r = await shmGetUserServices(sid,{limit:50,offset,filter:{}});
          const rows: Service[] = r.json?.data;
          if (!r.ok || !Array.isArray(rows)) throw Error("Services unavailable");
          for (const row of rows) {
            const id = Number(row.user_service_id);
            if (!Number.isSafeInteger(id) || id<=0 || seen.has(id) ||
                (row.user_id != null && Number(row.user_id)!==owner)) throw Error("Invalid service list");
            seen.add(id);
            items.push({owner,userServiceId:id,category:row.service?.category,
              parent:row.parent == null || Number(row.parent)===0 ? null : Number(row.parent),
              status:String(row.status).toLowerCase()});
          }
          if (rows.length<50) return {ok:true,items};
        }
        throw Error("Incomplete service list");
      },
      async connect(account: number, id: number) {
        if (account!==owner || !stillValid()) throw Error("Session changed");
        const r = await shmShpunAppConnectGet(sid,id,"marzban");
        const info = r.json;
        if (!r.ok || info?.ok!==1 || !info.subscription_url ||
            (info.usi != null && Number(info.usi)!==id) ||
            (info.user_service_id != null && Number(info.user_service_id)!==id)) throw Error("No subscription");
        return {ok:true,kind:"marzban",usi:id,...links(String(info.subscription_url).trim())};
      },
    };
  };
  await app.register(createCabinet({db,release,python,authorizeOwner,subscriptionHosts}),{prefix:"/v1/easy"});
  return enabled;
}
