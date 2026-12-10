const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
(async () => {
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { host: '127.0.0.1', port: 5197, strictPort: true } });
  await server.listen();
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let emails = [
    { email: 'owner@gmail.com', emailVerified: true },
    { email: 'extra@mail.ru', emailVerified: false },
    { email: 'third@yandex.ru', emailVerified: false },
  ];
  let failList = false, deletes = 0, showProviders = false;
  await page.addInitScript(() => {
    localStorage.setItem('push_disabled_by_user', '1');
    for (const key of ['pwa_install', 'push']) sessionStorage.setItem(`onboarding.prompt.shown.session.v1:${key}`, '1');
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (!pathname.startsWith('/api/')) return route.continue();
    let payload = { ok: true, items: [] };
    if (pathname === '/api/me') payload = { ok: true, authSessionId: 'email-ui-test', profile: {
      id: 123, login: 'fixture', displayName: 'Fixture', email: emails[0]?.email, emailVerified: true,
      emailStepDone: true, passwordStepDone: true, isAdmin: false,
    }, balance: { amount: 200, currency: 'RUB' }, bonus: 0 };
    if (pathname === '/api/appearance') payload = { ok: true, settings: { theme: 'classic', effectsEnabled: false, gamesEnabled: false } };
    if (pathname === '/api/user/signin-accounts') payload = { ok: true, providers: showProviders ? [{ provider: 'google', available: true, accounts: [{ login: 'provider@gmail.com', emailVerified: true }] }] : [] };
    if (pathname === '/api/user/email') {
      if (request.method() === 'GET') {
        if (failList) return route.fulfill({ status: 502, json: { ok: false } });
        payload = { ok: true, ...emails[0], emails, maxEmails: 3 };
      } else if (request.method() === 'DELETE') {
        deletes++; emails = emails.filter(e => e.email !== request.postDataJSON().email);
      } else if (request.method() === 'PUT') {
        const email = request.postDataJSON().email;
        emails.push({ email, emailVerified: false }); payload = { ok: true, email, emailVerified: false };
      }
    }
    return route.fulfill({ json: payload });
  });
  const base = (process.env.EMAIL_REVIEW_URL || server.resolvedUrls.local[0]).replace(/\/$/, '');
  async function open() {
    await page.goto(base + '/profile');
    await page.getByRole('button', { name: /Настройки/ }).click();
    await page.getByRole('button', { name: /Почтовые адреса/ }).click();
    await page.locator('.profile-email-manager').waitFor();
  }
  try {
    await open();
    await page.locator('.profile-email-entry').nth(2).waitFor();
    assert.equal(await page.getByPlaceholder('name@example.com').count(), 0, 'no add input at limit');
    if (process.env.EMAIL_REVIEW_DIR) {
      await page.setViewportSize({ width: 393, height: 1000 });
      await page.locator('.modal__card').screenshot({ path: path.join(process.env.EMAIL_REVIEW_DIR, 'email-manager-current.png') });
    }
    const owner = page.locator('.profile-email-entry').filter({ hasText: 'owner@gmail.com' });
    assert.equal(await owner.getByRole('button', { name: 'Удалить', exact: true }).isDisabled(), true);
    const extra = page.locator('.profile-email-entry').filter({ hasText: 'extra@mail.ru' });
    assert.equal(await extra.getByRole('button', { name: 'Подтвердить', exact: true }).count(), 1);
    await extra.getByRole('button', { name: 'Удалить', exact: true }).click();
    assert.equal(deletes, 0, 'first click asks for confirmation');
    await extra.locator('.profile-email-entry__confirm').getByRole('button', { name: 'Отмена' }).click();
    await extra.getByRole('button', { name: 'Удалить', exact: true }).click();
    await extra.locator('.profile-email-entry__confirm').getByRole('button', { name: 'Удалить', exact: true }).click();
    await page.getByPlaceholder('name@example.com').waitFor();
    assert.equal(deletes, 1);
    if (process.env.EMAIL_REVIEW_DIR) {
      await page.setViewportSize({ width: 393, height: 1200 });
      await page.locator('.modal__card').screenshot({ path: path.join(process.env.EMAIL_REVIEW_DIR, 'email-manager-add.png') });
    }
    await page.getByPlaceholder('name@example.com').fill('new@gmail.com');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await page.getByRole('button', { name: 'Подтвердить сейчас' }).waitFor();
    assert.equal(emails.length, 3);
    for (const width of [320, 393, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.locator('.profile-email-manager').evaluate(el => el.scrollWidth <= el.clientWidth + 1), `no email overflow at ${width}`);
    }
    if (process.env.EMAIL_SCREENSHOT_PATH) {
      await page.setViewportSize({ width: 393, height: 1000 });
      await page.screenshot({ path: process.env.EMAIL_SCREENSHOT_PATH, fullPage: true });
    }
    failList = true; await open();
    await page.getByText('Не удалось загрузить адреса. Повторите попытку.', { exact: true }).waitFor();
    assert.equal(await page.getByPlaceholder('name@example.com').count(), 0);
    failList = false; await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await page.locator('.profile-email-entry').nth(2).waitFor();
    showProviders = true;
    emails = [{ email: 'provider@gmail.com', emailVerified: true, providers: ['google'] }, { email: 'manual@mail.ru', emailVerified: false }];
    await open();
    const provider = page.locator('.profile-email-list .profile-email-entry').filter({ hasText: 'provider@gmail.com' });
    await provider.waitFor();
    assert.equal(await provider.getByRole('button', { name: 'Подтвердить', exact: true }).count(), 0, 'verified provider mail needs no code');
    assert.equal(await provider.getByRole('button', { name: 'Удалить', exact: true }).isDisabled(), true, 'mail deletion cannot silently unlink a provider');
    await page.locator('.profile-email-providers').getByText('Подключён', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS email manager: verified statuses, three-address limit, guarded removal, confirmation, add flow, responsive widths and failed-list retry');
  } catch (error) {
    console.error('BROWSER STATE', page.url(), (await page.locator('body').innerText()).slice(0, 3000), errors);
    throw error;
  } finally { await browser.close(); await server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
