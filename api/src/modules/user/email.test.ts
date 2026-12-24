import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

let emails: Array<Record<string, unknown>> = [
  { email: "original@mail.ru", email_verified: 0, is_primary: 1 },
  { email: "confirmed@gmail.com", email_verified: 1, is_primary: 0 },
];
let allowEmailWrites = false;
let emailWrites = 0;
const sends: string[] = [];
let orders = 0;
let emailsAvailable = true;
let existingServices: any[] = [];
const emailLimits: number[] = [];
const shm = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url!, "http://shm.local");
  const data = body ? JSON.parse(body.startsWith("{") ? body : "{}") : {};
  res.setHeader("content-type", "application/json");
  if (url.pathname.endsWith("/v1/user/email")) {
    if (req.method === "GET") {
      if (!emailsAvailable) {
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: "unavailable" }));
      }
      const limit = Number(url.searchParams.get("limit") || 1);
      emailLimits.push(limit);
      return res.end(JSON.stringify({ data: emails.slice(0, limit) }));
    }
    if (req.method === "DELETE") {
      const email = url.searchParams.get("email");
      emails = emails.filter(row => row.email !== email);
      return res.end(JSON.stringify({ msg: "Successful" }));
    }
    if (req.method === "PUT") {
      emailWrites++;
      if (allowEmailWrites) {
        await new Promise(resolve => setTimeout(resolve, 40));
        emails.push({ email: data.email, email_verified: 0 });
        return res.end(JSON.stringify({ msg: "Successful" }));
      }
      return res.end(JSON.stringify({ msg: "already in use" }));
    }
    if (req.method === "POST") {
      sends.push(data.email);
      if (data.code) {
        const row = emails.find((row) => row.email === data.email);
        if (row) row.email_verified = 1;
      }
      return res.end(JSON.stringify({ msg: data.code ? "Email verified successfully" : "Verification code sent" }));
    }
  }
  if (url.pathname.endsWith("/v1/user")) {
    return res.end(JSON.stringify({ data: [{ user_id: 1844, login: "original@mail.ru" }] }));
  }
  if (url.pathname.endsWith("/v1/user/service")) {
    return res.end(JSON.stringify({ data: existingServices }));
  }
  if (url.pathname.endsWith("/v1/service/order")) {
    if (req.method === "GET") {
      return res.end(JSON.stringify({ data: [{
        service_id: 70, name: "Flex TEST", category: "remnawave", cost: 0, period: "3d", config: { trial: 1 },
      }] }));
    }
    orders++;
    return res.end(JSON.stringify({ data: { user_service_id: 500, service_id: 70, status: "ACTIVE" } }));
  }
  res.end(JSON.stringify({
    ok: 1, data: { onboarding: { step_email: 1, step_password: 1 } },
    return_bonus: { pending: 0 }, first_pay: {}, return_offer: {},
  }));
});
await new Promise<void>((resolve) => shm.listen(0, "127.0.0.1", resolve));
process.env.SHM_BASE = `http://127.0.0.1:${(shm.address() as import("node:net").AddressInfo).port}/shm/`;
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-email-selection-"));
const Fastify = (await import("fastify")).default;
const { userRoutes } = await import("./routes.js");
const { servicesRoutes } = await import("../services/routes.js");
const { setTrialRequireVerifiedEmail } = await import("../device/deviceService.js");
// SHM hides admin settings from clients, so the order route uses the locally stored flag.
setTrialRequireVerifiedEmail(true);
const { putSession } = await import("../../shared/session/sessionStore.js");
putSession("email-test", { shmSessionId: "shm-test", shmUserId: 1844, createdAt: Date.now() });
const app = Fastify();
await app.register(userRoutes, { prefix: "/api" });
await app.register(servicesRoutes, { prefix: "/api" });
const headers = { "x-app-sid": "email-test" };

test.after(async () => {
  await app.close();
  shm.closeAllConnections();
  await new Promise<void>((resolve) => shm.close(() => resolve()));
});

test("profile uses a verified email while retaining the original login and all addresses", async () => {
  const response = await app.inject({ method: "GET", url: "/api/me", headers });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().profile.login, "original@mail.ru");
  assert.equal(response.json().profile.email, "confirmed@gmail.com");
  assert.equal(response.json().profile.emailVerified, true);
  const emailResponse = await app.inject({ method: "GET", url: "/api/user/email", headers });
  assert.equal(emailResponse.json().email, "confirmed@gmail.com");
  assert.equal(emailResponse.json().emails.length, 2);
});

test("saving this user's existing email is idempotent, but another user's address is rejected", async () => {
  for (const email of ["original@mail.ru", "confirmed@gmail.com"]) {
    const response = await app.inject({ method: "PUT", url: "/api/user/email", headers, payload: { email } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().email, email);
    assert.equal(response.json().emailVerified, email === "confirmed@gmail.com");
  }
  const foreign = await app.inject({
    method: "PUT", url: "/api/user/email", headers, payload: { email: "another@gmail.com" },
  });
  assert.equal(foreign.statusCode, 409);
  assert.equal(foreign.json().error, "email_already_used");
  assert.equal(emails[1].email_verified, 1);
});

test("the selected address receives its code and confirmation updates the profile", async () => {
  emails = [
    { email: "original@mail.ru", email_verified: 0, is_primary: 1 },
    { email: "new@gmail.com", email_verified: 0, is_primary: 0 },
  ];
  const send = await app.inject({
    method: "POST", url: "/api/user/email/send-code", headers, payload: { email: "new@gmail.com" },
  });
  assert.equal(send.statusCode, 200);
  assert.equal(sends.at(-1), "new@gmail.com");
  const before = sends.length;
  const foreign = await app.inject({
    method: "POST", url: "/api/user/email/send-code", headers, payload: { email: "another@gmail.com" },
  });
  assert.equal(foreign.statusCode, 400);
  assert.equal(sends.length, before);
  const confirm = await app.inject({
    method: "POST", url: "/api/user/email/confirm", headers, payload: { email: "new@gmail.com", code: "123456" },
  });
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.json().email, "new@gmail.com");
  const me = await app.inject({ method: "GET", url: "/api/me", headers });
  assert.equal(me.json().profile.email, "new@gmail.com");
  assert.equal(me.json().profile.emailVerified, true);
});

const trialOrder = (sid = "email-test") => app.inject({
  method: "PUT", url: "/api/services/order", headers: { "x-app-sid": sid }, payload: { service_id: 70 },
});

test("Flex TEST accepts a confirmed secondary email through the real order route", async () => {
  emails = [
    { email: "original@mail.ru", email_verified: 0, is_primary: 1 },
    { email: "confirmed@gmail.com", email_verified: 1, is_primary: 0 },
  ];
  const before = orders;
  const response = await trialOrder();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().item.serviceId, 70);
  assert.equal(orders, before + 1);
  assert.ok(emailLimits.every((limit) => limit > 1), "all email checks must read secondary addresses");
});

test("an unverified email or an unavailable email check still blocks Flex TEST", async () => {
  emails = [{ email: "original@mail.ru", email_verified: 0, is_primary: 1 }];
  const before = orders;
  const unverified = await trialOrder();
  assert.equal(unverified.statusCode, 403);
  assert.equal(unverified.json().error, "trial_email_verification_required");
  emailsAvailable = false;
  const unavailable = await trialOrder();
  assert.equal(unavailable.statusCode, 403);
  assert.equal(unavailable.json().error, "trial_email_verification_required");
  emailsAvailable = true;
  assert.equal(orders, before);
});

test("trial eligibility keeps legacy confirmation flags and rejects missing or unacceptable addresses", async () => {
  putSession("email-legacy", { shmSessionId: "shm-legacy", shmUserId: 1845, createdAt: Date.now() });
  const before = orders;
  emails = [
    { email: "original@mail.ru", email_verified: 0, is_primary: 1 },
    { email: "confirmed@gmail.com", emailVerified: "true", is_primary: 0 },
  ];
  assert.equal((await trialOrder("email-legacy")).statusCode, 200);
  assert.equal(orders, before + 1);
  emails = [{ email: "someone@unlisted.example", verified: "yes", is_primary: 0 }];
  const unacceptable = await trialOrder();
  assert.equal(unacceptable.statusCode, 403);
  assert.equal(unacceptable.json().error, "trial_email_unacceptable");
  emails = [];
  const missing = await trialOrder();
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().error, "trial_email_verification_required");
  assert.equal(orders, before + 1);
});

test("confirmed email does not bypass the existing-trial restriction", async () => {
  emails = [{ email: "confirmed@gmail.com", email_verified: 1, is_primary: 0 }];
  existingServices = [{
    user_service_id: 501, service_id: 70, status: "ACTIVE",
    service: { service_id: 70, name: "Flex TEST", category: "remnawave", cost: 0, period: "3d", config: { trial: 1 } },
  }];
  const before = orders;
  const response = await trialOrder();
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error, "trial_already_used");
  assert.equal(orders, before);
});


test("three-address limit preserves existing addresses and allows idempotent saves", async () => {
  allowEmailWrites = true;
  emails = ["one@gmail.com", "two@mail.ru", "three@yandex.ru"].map(email => ({ email, email_verified: 1 }));
  const before = emailWrites;
  const full = await app.inject({ method: "PUT", url: "/api/user/email", headers, payload: { email: "four@gmail.com" } });
  assert.equal(full.statusCode, 409);
  assert.equal(full.json().error, "email_limit_reached");
  assert.equal(emailWrites, before);
  const same = await app.inject({ method: "PUT", url: "/api/user/email", headers, payload: { email: "ONE@gmail.com" } });
  assert.equal(same.statusCode, 200);
  assert.equal(emailWrites, before);
  emails.push(...Array.from({ length: 7 }, (_, i) => ({ email: `legacy${i}@gmail.com`, email_verified: 0 })));
  const list = await app.inject({ method: "GET", url: "/api/user/email", headers });
  assert.equal(list.json().emails.length, 10);
  assert.equal(list.json().maxEmails, 3);
  assert.equal(emails.length, 10, "legacy addresses are never removed automatically");
});

test("concurrent additions from different sessions cannot exceed three addresses", async () => {
  emails = [{ email: "one@gmail.com", email_verified: 1 }, { email: "two@mail.ru", email_verified: 0 }];
  putSession("other-email-session", { shmSessionId: "another-shm-session", shmUserId: 1844, createdAt: Date.now() });
  const results = await Promise.all(["email-test", "other-email-session"].map((sid, i) => app.inject({
    method: "PUT", url: "/api/user/email", headers: { "x-app-sid": sid }, payload: { email: `added${i}@gmail.com` },
  })));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  assert.equal(emails.length, 3);
});

test("removing an extra owned address frees a slot but keeps a verified recovery address", async () => {
  emails = [{ email: "one@gmail.com", email_verified: 1 }, { email: "two@mail.ru", email_verified: 0 }];
  const remove = (email: string) => app.inject({ method: "DELETE", url: "/api/user/email", headers, payload: { email } });
  assert.equal((await remove("foreign@gmail.com")).statusCode, 404);
  const lastVerified = await remove("one@gmail.com");
  assert.equal(lastVerified.statusCode, 409);
  assert.equal(lastVerified.json().error, "last_recovery_email");
  assert.equal((await remove("two@mail.ru")).statusCode, 200);
  assert.equal(emails.length, 1);
  assert.equal((await remove("one@gmail.com")).statusCode, 409);
  assert.equal((await app.inject({ method: "PUT", url: "/api/user/email", headers, payload: { email: "replacement@gmail.com" } })).statusCode, 200);
  emails[1].email_verified = 1;
  assert.equal((await remove("one@gmail.com")).statusCode, 200);
  assert.equal(emails[0].email, "replacement@gmail.com");
});

test("an unavailable list prevents both additions and removals", async () => {
  emailsAvailable = false;
  const before = emailWrites;
  for (const method of ["PUT", "DELETE"] as const) {
    assert.equal((await app.inject({ method, url: "/api/user/email", headers, payload: { email: "extra@gmail.com" } })).statusCode, 502);
  }
  assert.equal(emailWrites, before);
  emailsAvailable = true;
});
