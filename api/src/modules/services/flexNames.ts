import { linkDb } from "../../shared/linkdb/db.js";
import { shmGetUserServices } from "../../shared/shm/shmClient.js";

export type FlexName = { displayName: string | null; nameVersion: number };
export type FlexParent = { usi: number; title: string; category: string; parent: number | null; status: string; expireAt: string | null };

linkDb.exec('CREATE TABLE IF NOT EXISTS flex_names (owner INTEGER NOT NULL, usi INTEGER NOT NULL, name TEXT, version INTEGER NOT NULL, PRIMARY KEY(owner,usi))');
const select = linkDb.prepare("SELECT name AS displayName, version AS nameVersion FROM flex_names WHERE owner=? AND usi=?");
const save = linkDb.prepare("INSERT OR REPLACE INTO flex_names(owner,usi,name,version) VALUES(?,?,?,?)");

export function isFlexParent(s: Pick<FlexParent,"category"|"parent"|"status">) {
  return s.category === "remnawave" && s.parent === null && s.status !== "removed";
}

export function flexName(owner: number, usi: number): FlexName {
  return (select.get(owner,usi) as FlexName | undefined) ?? {displayName:null,nameVersion:0};
}

export function parseFlexName(value: unknown): FlexName | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const {displayName, nameVersion} = value as FlexName;
  if (Object.keys(value).length !== 2 || !Number.isSafeInteger(nameVersion) || nameVersion < 0) return null;
  if (displayName !== null && typeof displayName !== "string") return null;
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(displayName ?? "")) return null;
  const name = displayName?.normalize("NFC").trim().replace(/\s+/gu," ") || null;
  if (name && (Array.from(name).length > 40 || !/[^\p{Cf}\p{M}\s]/u.test(name))) return null;
  return {displayName:name,nameVersion};
}

// Keep a version even after reset so an old editor cannot resurrect a deleted name.
const write = linkDb.transaction((owner:number,usi:number,input:FlexName) => {
  const current = flexName(owner,usi);
  if (current.nameVersion !== input.nameVersion) return null;
  if (current.displayName === input.displayName) return current;
  const next = {...input,nameVersion:current.nameVersion+1};
  save.run(owner,usi,next.displayName,next.nameVersion);
  return next;
});

export type FlexSession = {owner:number; billing:string; valid:()=>boolean};
export async function listFlexRows(session:FlexSession) {
  const rows:FlexParent[] = [];
  const seen = new Set<number>();
  for (let offset=0; offset<1000; offset+=50) {
    if (!session.valid()) throw Error("Session changed");
    const r=await shmGetUserServices(session.billing,{limit:50,offset,filter:{}});
    const data=r.json?.data;
    if (!r.ok || !Array.isArray(data) || !session.valid()) throw Error("Services unavailable");
    for (const item of data) {
      const usi=Number(item?.user_service_id);
      if (!Number.isSafeInteger(usi) || usi<=0 || seen.has(usi) ||
          (item.user_id!=null && Number(item.user_id)!==session.owner)) throw Error("Invalid service list");
      seen.add(usi);
      const category=String(item.service?.category ?? "");
      if (!["remnawave","remnawave-wl"].includes(category)) continue;
      rows.push({usi,category,title:String(item.service?.name || "Flex"),
        parent:item.parent==null || Number(item.parent)===0 ? null : Number(item.parent),
        status:String(item.status ?? "").toLowerCase(),
        expireAt:item.expire && Number.isFinite(Date.parse(item.expire)) ? new Date(item.expire).toISOString() : null});
    }
    if (data.length<50) return rows;
  }
  throw Error("Incomplete service list");
}

export async function renameFlex(session:FlexSession,usi:number,body:unknown) {
  const input=parseFlexName(body);
  if (!input || !Number.isSafeInteger(usi) || usi<=0) return {status:400} as const;
  let rows;
  try { rows=await listFlexRows(session); }
  catch { return {status:session.valid()?503:401} as const; }
  if (!session.valid()) return {status:401} as const;
  if (!rows.some(s=>s.usi===usi && isFlexParent(s))) return {status:404} as const;
  const name=write.immediate(session.owner,usi,input);
  return name ? {status:200,name} as const : {status:409} as const;
}
