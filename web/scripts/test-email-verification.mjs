import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { transform } from "esbuild";

const source = await readFile(new URL("../src/shared/emailVerificationState.ts", import.meta.url), "utf8");
const compiled = await transform(source, { loader: "ts", format: "esm" });
const state = await import("data:text/javascript;base64," + Buffer.from(compiled.code).toString("base64"));
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
};
const originalNow = Date.now;
let now = 1_000_000;
Date.now = () => now;
try {
  storage.set("email_verify:sent_at", String(now));
  assert.equal(state.getPendingEmailVerificationAt("first@mail.ru"), 0);
  state.markPendingEmailVerification(" First@Mail.ru ");
  assert.equal(state.getPendingEmailVerificationAt("first@mail.ru"), now);
  assert.equal(state.getPendingEmailCooldown("first@mail.ru"), 60);
  assert.equal(state.getPendingEmailVerificationAt("second@gmail.com"), 0);
  assert.equal(state.getPendingEmailCooldown("second@gmail.com"), 0);
  state.markPendingEmailVerification("second@gmail.com");
  state.clearPendingEmailVerification("first@mail.ru");
  assert.equal(state.getPendingEmailVerificationAt("first@mail.ru"), 0);
  assert.equal(state.getPendingEmailVerificationAt("second@gmail.com"), now);
  now += 61_000;
  assert.equal(state.getPendingEmailCooldown("second@gmail.com"), 0);
  assert.ok(state.getPendingEmailVerificationAt("second@gmail.com") > 0);
  now += 600_000;
  assert.equal(state.getPendingEmailVerificationAt("second@gmail.com"), 0);
  console.log("PASS email-specific code state, address changes, cooldown and expiry");
} finally {
  Date.now = originalNow;
}
