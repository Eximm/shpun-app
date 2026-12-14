// TEST STUB — not production. Local SHM responses only.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import cookie from "@fastify/cookie";

test("Flex names stay with the owner and parent across refresh, reset and conflicts",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"flex-names-"));
  const origin="https://example.invalid";
  let logout: undefined | (()=>void);
  const billing=createServer((req,res)=>{
    const owner=req.headers.cookie?.includes("session_id=other") ? 2 : 1;
    const data=[
      [11,"remnawave",null],[12,"remnawave-wl",11],[13,"remnawave-r",null],[14,"remnawave",null]
    ].map(([usi,category,parent])=>({user_service_id:usi,user_id:owner,service:{category,name:"Flex"},
      parent,status:usi===14?"REMOVED":"ACTIVE"}));
    logout?.();
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({data:owner===1 ? data : []}));
  });
  await new Promise<void>(resolve=>billing.listen(0,"127.0.0.1",resolve));
  const address=billing.address();
  assert.ok(address && typeof address!=="string");
  Object.assign(process.env,{NODE_ENV:"test",APP_ORIGIN:origin,DATA_DIR:dir,LINKDB_PATH:join(dir,"app.sqlite"),
    SHM_BASE:"http://127.0.0.1:"+address.port+"/shm/"});
  delete process.env.EASY_CABINET_CONFIG;
  const {servicesRoutes}=await import("./routes.js");
  const {putSession,deleteSession}=await import("../../shared/session/sessionStore.js");
  const {linkDb}=await import("../../shared/linkdb/db.js");
  const {flexName}=await import("./flexNames.js");
  const app=Fastify();
  t.after(async()=>{await app.close();billing.close();linkDb.close();rmSync(dir,{recursive:true,force:true});});
  await app.register(cookie);
  await app.register(servicesRoutes,{prefix:"/api"});
  for(const [sid,shmUserId] of [["owner",1],["other",2]] as const)
    putSession(sid,{shmUserId,shmSessionId:sid,createdAt:Date.now()});
  const headers={origin,cookie:"sid=owner","x-flex-name":"1"};
  const put=(usi:number,displayName:unknown,nameVersion=0,extra={})=>app.inject({
    method:"PUT",url:"/api/services/"+usi+"/name",headers:{...headers,...extra},payload:{displayName,nameVersion}
  });
  const list=async()=> (await app.inject({url:"/api/services",headers})).json().items;
  const before=await list();
  assert.equal(before[0].displayName,null);
  assert.ok(before.slice(1).every((s:any)=>s.nameVersion===undefined));
  assert.equal((await put(11,"x",0,{cookie:""})).statusCode,401);
  assert.equal((await put(11,"x",0,{cookie:"sid=other"})).statusCode,404);
  assert.equal((await put(11,"x",0,{origin:"https://other.invalid"})).statusCode,403);
  for (const id of [12,13,14,15]) assert.equal((await put(id,"x")).statusCode,404);
  for (const bad of [42,"bad\nname","x".repeat(41),"\u202Ebad"]) assert.equal((await put(11,bad)).statusCode,400);
  const saved=await put(11,"  Мой   дом 🏠  ");
  assert.deepEqual(saved.json(),{ok:true,displayName:"Мой дом 🏠",nameVersion:1});
  assert.equal(flexName(2,11).displayName,null);
  assert.equal((await put(11,"старое")).statusCode,409);
  const after=await list();
  assert.equal(after[0].title,"Flex");
  assert.equal(after[0].displayName,"Мой дом 🏠");
  assert.deepEqual(after.slice(1),before.slice(1));
  const race=await Promise.all([put(11,"А",1),put(11,"Б",1)]);
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409]);
  assert.deepEqual((await put(11,"   ",2)).json(),{ok:true,displayName:null,nameVersion:3});
  assert.equal((await put(11,"stale",0)).statusCode,409);
  logout=()=>deleteSession("owner");
  assert.equal((await put(11,"x",3)).statusCode,401);
  assert.equal(flexName(1,11).displayName,null);
});
