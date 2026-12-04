import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

let emails = [
  { email: "original@mail.ru", email_verified: 0, is_primary: 1 },
  { email: "confirmed@gmail.com", email_verified: 1, is_primary: 0 },
];
const sends: string[] = [];
const shm = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url!, "http://shm.local");
  const data = body ? JSON.parse(body.startsWith("{") ? body : "{}") : {};
  res.setHeader("content-type", "application/json");
  if (url.pathname.endsWith("/v1/user/email")) {
    if (req.method === "GET") return res.end(JSON.stringify({ data: emails }));
    if (req.method === "PUT") {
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
  res.end(JSON.stringify({ ok: 1, data: { onboarding: { step_email: 1, step_password: 1 } } }));
});
await new Promise<void>((resolve) => shm.listen(0, "127.0.0.1", resolve));
process.env.SHM_BASE = `http://127.0.0.1:${(shm.address() as import("node:net").AddressInfo).port}/shm/`;
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "shpun-email-selection-"));
const Fastify = (await import("fastify")).default;
const { userRoutes } = await import("./routes.js");
const { putSession } = await import("../../shared/session/sessionStore.js");
putSession("email-test", { shmSessionId: "shm-test", shmUserId: 1844, createdAt: Date.now() });
const app = Fastify();
await app.register(userRoutes, { prefix: "/api" });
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
