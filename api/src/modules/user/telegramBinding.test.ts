import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

let binding: unknown = { data: [{ error: 'Telegram account already exists' }] };
let currentId: string | null = null;
let metadataWrites = 0;
const shm = createServer(async (req, res) => {
  for await (const _ of req) { /* consume */ }
  res.setHeader('content-type', 'application/json');
  if (req.url?.includes('/v1/telegram/web/auth')) return res.end(JSON.stringify(binding));
  if (req.url?.includes('/v1/telegram/user')) return res.end(JSON.stringify({ user_id: currentId }));
  if (req.url?.includes('/v1/template/shpun_app')) {
    metadataWrites++;
    return res.end(JSON.stringify({ ok: 1 }));
  }
  res.statusCode = 404;
  res.end('{}');
});
await new Promise<void>(resolve => shm.listen(0, '127.0.0.1', resolve));
process.env.SHM_BASE = `http://127.0.0.1:${(shm.address() as import('node:net').AddressInfo).port}/shm/`;
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'shpun-binding-test-'));
const Fastify = (await import('fastify')).default;
const { userRoutes } = await import('./routes.js');
const { putSession } = await import('../../shared/session/sessionStore.js');
putSession('binding-test', { shmSessionId: 'owner-session', shmUserId: 123, createdAt: Date.now() });
const app = Fastify();
await app.register(userRoutes, { prefix: '/api' });
const request = () => app.inject({
  method: 'POST', url: '/api/user/telegram/bind-widget',
  headers: { 'x-app-sid': 'binding-test' },
  payload: { id: 900001, auth_date: 123, hash: 'fixture-signature' },
});
test.after(async () => { await app.close(); shm.closeAllConnections(); await new Promise<void>(resolve => shm.close(() => resolve())); });

test('SHM logical binding errors are failures and never update app metadata', async () => {
  for (const wrap of [(error: string) => ({ error }), (error: string) => ({ data: { error } }), (error: string) => ({ data: [{ error }] })]) {
    binding = wrap('Telegram account already exists');
    metadataWrites = 0;
    const r = await request();
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().ok, false);
    assert.equal(metadataWrites, 0);
  }
});
test('repeated binding requires readback of the same Telegram identity', async () => {
  binding = { data: [{ error: 'Already bound to Telegram' }] };
  for (const id of [null, '900002']) {
    currentId = id; metadataWrites = 0;
    assert.equal((await request()).statusCode, 409);
    assert.equal(metadataWrites, 0);
  }
  currentId = '900001'; metadataWrites = 0;
  assert.equal((await request()).statusCode, 200);
  assert.equal(metadataWrites, 1);
});
test('other HTTP-200 logical errors fail closed while a successful bind works', async () => {
  binding = { data: [{ error: 'Binding rejected' }] }; metadataWrites = 0;
  assert.equal((await request()).statusCode, 422);
  assert.equal(metadataWrites, 0);
  binding = { data: [{ msg: 'Successfully bound to Telegram' }] };
  assert.equal((await request()).statusCode, 200);
  assert.equal(metadataWrites, 1);
});
