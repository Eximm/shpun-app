import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const result = await build({
  entryPoints: [fileURLToPath(new URL("../src/shared/api/easy.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm",
});
const { requestEasyApk, bindEasy, normalizeEasyCode } = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
const signal = new AbortController().signal;
const mime = "application/vnd.android.package-archive";
async function check(status, body, type = mime) {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/v1/easy/apk");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["X-Easy-Download"], "1");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.signal, signal);
    assert.deepEqual(JSON.parse(init.body), { usi: 123 });
    return new Response(body, { status, headers: { "content-type": type } });
  };
  return requestEasyApk(123, signal);
}
const sample = "PK\x03\x04test";
assert.equal(await (await check(200, sample)).file.text(), sample);
assert.equal((await check(200, sample, "text/html")).error, "services.easy.failed");
assert.equal((await check(200, "invalid")).error, "services.easy.failed");
for (const [status, key] of [[401,"login"], [403,"failed"], [404,"refresh"], [409,"refresh"], [429,"limit"], [503,"failed"]]) {
  assert.equal((await check(status, "internal diagnostics")).error, "services.easy." + key);
}
console.log("Easy APK download checks passed");

assert.equal(normalizeEasyCode("012 345"), "012345");
assert.equal(normalizeEasyCode("012\u00a0345"), "012345");
for (const invalid of ["12345", "1234567", "123A56", "１２３４５６", ""]) {
  assert.equal(normalizeEasyCode(invalid), "");
}
const key = "00000000-0000-4000-8000-000000000001";
for (const [status, state, expected] of [
  [202, "pending", "pending"], [200, "bound", "bound"], [200, "pending", "failure"],
  [401, "", "login"], [404, "", "unknown"], [409, "", "refresh"], [429, "", "limit"], [500, "", "failure"],
]) {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/v1/easy/bindings");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["X-Easy-Bind"], "1");
    assert.equal(init.headers["Idempotency-Key"], key);
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(init.body), { usi: 123, code: "012345" });
    return Response.json({ state, requestId: key, deviceId: key }, { status });
  };
  assert.equal(await bindEasy(123, "012 345", key, signal), expected);
}
console.log("Easy numeric binding checks passed");

const modeBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/shared/easyTestMode.ts", import.meta.url))],
  bundle:true, write:false, platform:"node", format:"esm",
});
const { easyTestMode } = await import("data:text/javascript;base64," + Buffer.from(modeBuild.outputFiles[0].text).toString("base64"));
const parent = { userServiceId:101, serviceId:59, category:"remnawave", status:"active" };
const mobile = { userServiceId:102, serviceId:58, category:"remnawave-wl", status:"active", parent:101 };
assert.equal(easyTestMode(parent, mobile), "easy");
for (const serviceId of [51, 52, 0]) {
  assert.equal(easyTestMode({...parent, serviceId, title:"Easy TEST"}, mobile), "standard");
}
for (const invalid of [null, {...mobile, parent:201}, {...mobile, serviceId:50}, {...mobile, status:"blocked"}]) {
  assert.equal(easyTestMode(parent, invalid), "waiting");
}
assert.equal(easyTestMode({...parent,status:"expired"},mobile),"waiting");
assert.equal(easyTestMode(mobile,null),"waiting");
console.log("Only the active Easy TEST pair gets the Easy connector");
assert.equal(easyTestMode(parent,mobile,false),"disabled");
assert.equal(easyTestMode({...parent,serviceId:51},mobile,false),"standard");
