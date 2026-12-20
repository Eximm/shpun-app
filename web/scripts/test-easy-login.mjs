import { easyCatalog } from "../src/shared/easyCatalog.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { resumeEasyLogin } from "../src/shared/easyLogin.ts";

test("only resume a fresh Easy request once on the same HTTPS site", () => {
  const origin = "https://example.invalid";
  const key = "shpun.easy.login.v1";
  const data = new Map();
  let next;
  globalThis.location = { origin, pathname: "/login/easy", protocol: "https:", replace(url) { next = new URL(url, origin); } };
  globalThis.sessionStorage = { getItem: k => data.get(k), removeItem: k => data.delete(k) };
  const request = { state: "A".repeat(43), challenge: "B".repeat(43), started: Date.now() };
  assert.equal(resumeEasyLogin(), false);
  for (const change of [{started: Date.now()-30*60_000}, {started: 1}, {started: Date.now()+60000}, {challenge: ""}, {state: "//other.invalid"}]) {
    data.set(key, JSON.stringify({...request, ...change}));
    assert.equal(resumeEasyLogin(), false);
    assert.equal(data.size, 0);
  }
  assert.equal(next, undefined);
  data.set(key, JSON.stringify({...request, pilot: true, redirect_uri: "https://other.invalid"}));
  location.pathname = "/login";
  assert.equal(resumeEasyLogin(), false);
  location.pathname = "/login/easy";
  assert.equal(resumeEasyLogin(false), true);
  assert.equal(next, undefined);
  assert.equal(resumeEasyLogin(), true);
  assert.equal(next.origin + next.pathname, origin + "/api/v1/easy/authorize");
  assert.equal(next.searchParams.get("redirect_uri"), origin + "/easy/callback");
  assert.equal(next.searchParams.get("code_challenge"), request.challenge);
  assert.equal(next.searchParams.get("state"), request.state);
  data.set(key, JSON.stringify(request));
  assert.equal(resumeEasyLogin(), true);
  assert.equal(next.pathname, "/easy/authorize");
  assert.equal(resumeEasyLogin(), false);
});

test("only orderable parent IDs from the enabled Easy connectors", () => {
  const rows = [59,58,51,50,52].map(serviceId=>({serviceId, category:"remnawave", price:50}));
  const select = (easyEnabled,flexEasy) => easyCatalog(rows,{easyEnabled,flexEasy}).map(row=>row.serviceId);
  assert.deepEqual(select(true,false),[59]);
  assert.deepEqual(select(false,true),[51]);
  assert.deepEqual(select(true,true),[59,51]);
  assert.deepEqual(select(false,false),[]);
  assert.deepEqual(select("true",1),[]);
  rows[0].price=NaN;
  rows[2].category="remnawave-wl";
  assert.deepEqual(select(true,true),[]);
});
