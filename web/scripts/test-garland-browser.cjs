const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, webkit } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
(async () => {
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { host: '127.0.0.1', port: 5198, strictPort: true } });
  await server.listen();
  const browser = process.env.GARLAND_BROWSER === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ headless: true, channel: 'msedge' });
  const errors = [];
  const base = server.resolvedUrls.local[0].replace(/\/$/, '');
  async function scene(reduced = false, clock = false) {
    const context = await browser.newContext({ viewport: { width: 393, height: 900 }, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference', serviceWorkers: 'block' });
    await context.addInitScript(() => {
      sessionStorage.setItem('shpun.winter.garland.rig.v1', '27493');
      localStorage.setItem('shpun.winter.snowfall.v1', 'off');
      localStorage.setItem('push_disabled_by_user', '1');
      for (const key of ['pwa_install', 'push']) sessionStorage.setItem(`onboarding.prompt.shown.session.v1:${key}`, '1');
    });
    const page = await context.newPage(); if (clock) await page.clock.install(); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      if (!url.pathname.startsWith('/api/')) return route.continue();
      let payload = { ok: true, items: [] };
      if (url.pathname === '/api/me') payload = { ok: true, authSessionId: 'garland-fixture', profile: { id: 123, login: 'fixture', displayName: 'Зимний Шпунь', email: 'fixture@gmail.com', emailVerified: true, emailStepDone: true, passwordStepDone: true, isAdmin: false }, balance: { amount: 200, currency: 'RUB' }, bonus: 0 };
      if (url.pathname === '/api/appearance') payload = { ok: true, settings: { theme: 'winter', effectsEnabled: true, gamesEnabled: true } };
      if (url.pathname === '/api/user/email') payload = { ok: true, email: 'fixture@gmail.com', emailVerified: true, emails: [{ email: 'fixture@gmail.com', emailVerified: true }], maxEmails: 3 };
      if (url.pathname === '/api/user/signin-accounts') payload = { ok: true, providers: [] };
      return route.fulfill({ json: payload });
    });
    await page.goto(base + '/profile');
    await page.locator('.winter-garland__lamp').first().waitFor();
    await page.waitForFunction(() => Number(document.querySelector('.winter-garland svg')?.viewBox.baseVal.width) === Math.round(parseFloat(getComputedStyle(document.querySelector('.winter-garland')).width)));
    await page.waitForFunction(() => document.querySelector('.winter-garland__bulb')?.getAttribute('transform')?.includes('rotate'));
    return { page, context };
  }
  try {
    const { page, context } = await scene();
    const bulbs = page.locator('.winter-garland__lamp');
    const tapBulb = async (targetPage, index) => {
      const box = await targetPage.locator('.winter-garland__lamp').nth(index).boundingBox();
      await targetPage.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };
    await page.waitForFunction(() => Math.abs(document.querySelector('.winter-garland').getBoundingClientRect().right - innerWidth) < 1);
    const idleBefore = await page.locator('.winter-garland__wire ellipse').evaluateAll(nodes => nodes.map(el => Number(el.getAttribute('opacity'))));
    await page.waitForFunction(before => Array.from(document.querySelectorAll('.winter-garland__wire ellipse')).some((el, index) => Math.abs(Number(el.getAttribute('opacity')) - before[index]) > .13), idleBefore);
    const quietIndex = await page.locator('.winter-garland__wire ellipse').evaluateAll(nodes => nodes.reduce((best, el, i) => Number(el.getAttribute('opacity')) < Number(nodes[best].getAttribute('opacity')) ? i : best, 0));
    await tapBulb(page, quietIndex);
    await page.waitForFunction(index => Number(document.querySelectorAll('.winter-garland__wire ellipse')[index]?.getAttribute('opacity')) > .9, quietIndex);
    const transforms = await page.locator('.winter-garland__bulb').evaluateAll(nodes => nodes.map(node => node.getAttribute('transform')));
    await page.waitForFunction(before => Array.from(document.querySelectorAll('.winter-garland__bulb')).some((el, i) => el.getAttribute('transform') !== before[i]), transforms);
    // Complete the chain to discover the all-lights interaction.
    for (let i = 0; i < await bulbs.count(); i++) await tapBulb(page, i);
    await page.locator('.winter-garland--celebrating').waitFor();
    for (const width of [320, 393, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForFunction(() => document.querySelector('.winter-garland svg')?.viewBox.baseVal.width === Math.round(parseFloat(getComputedStyle(document.querySelector('.winter-garland')).width)));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no overflow at ${width}`);
    }
    if (process.env.GARLAND_SCREENSHOT_DIR) {
      await page.setViewportSize({ width: 393, height: 900 });
      await tapBulb(page, 2);
      await page.screenshot({ path: path.join(process.env.GARLAND_SCREENSHOT_DIR, 'winter-garland-mobile.png') });
    }
    await page.setViewportSize({ width: 393, height: 600 });
    await page.waitForFunction(() => document.querySelector('.winter-garland svg')?.viewBox.baseVal.width === Math.round(parseFloat(getComputedStyle(document.querySelector('.winter-garland')).width)));
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const centerIndex = await page.locator('.winter-garland__bulb').evaluateAll(nodes => nodes.reduce((best, el, i) => el.transform.baseVal.consolidate().matrix.f > nodes[best].transform.baseVal.consolidate().matrix.f ? i : best, 0));
    const centerY = () => page.locator('.winter-garland__bulb').nth(centerIndex).evaluate(el => el.transform.baseVal.consolidate().matrix.f);
    const beforeScroll = await centerY();
    await page.evaluate(() => window.scrollTo({ top: 180, behavior: 'instant' }));
    await page.waitForFunction(({before, index}) => document.querySelectorAll('.winter-garland__bulb')[index].transform.baseVal.consolidate().matrix.f < before - 3, {before: beforeScroll, index: centerIndex});
    const lifted = await centerY();
    await page.evaluate(() => window.scrollTo({ top: 40, behavior: 'instant' }));
    await page.waitForFunction(({before, index}) => document.querySelectorAll('.winter-garland__bulb')[index].transform.baseVal.consolidate().matrix.f > before + 3, {before: lifted, index: centerIndex});
    const anchors = await page.locator('.winter-garland').boundingBox();
    assert.ok(Math.abs(anchors.x) < 1 && Math.abs(anchors.width - 393) < 1, 'screen-edge attachment survives scrolling');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.setViewportSize({ width: 393, height: 900 });
    const frost = page.locator('.winter-frost__canvas--ready');
    await frost.waitFor();
    await page.waitForFunction(() => { const el = document.querySelector('.winter-frost__canvas'); return el.width === Math.round(el.clientWidth * Math.min(2, devicePixelRatio)) && el.height === Math.round(el.clientHeight * Math.min(2, devicePixelRatio)); });
    assert.ok(await frost.evaluate(el => Math.abs(el.getBoundingClientRect().width - innerWidth) < 2), 'frost covers the viewport under CSS zoom');
    const alpha = () => frost.evaluate(el => {
      const ctx = el.getContext('2d'), data = ctx.getImageData(0, 0, Math.floor(el.width * .34), Math.floor(el.height * .2)).data;
      let total = 0; for (let i = 3; i < data.length; i += 4) total += data[i]; return total;
    });
    const beforeWipe = await alpha(); assert.ok(beforeWipe > 0, 'frost asset is visible');
    for (const y of [7, 28, 50, 72]) for (const x of [4, 27, 51, 75, 102]) {
      await page.touchscreen.tap(x, y);
    }
    const afterWipe = await alpha();
    assert.ok(afterWipe < beforeWipe * .7, 'wiping removes frost rather than covering it with an opaque patch');
    await page.reload(); await frost.waitFor();
    const restoredAlpha = await alpha();
    assert.ok(restoredAlpha <= afterWipe * 1.03 + 10, `wiped area survives page reload: ${beforeWipe} -> ${afterWipe} -> ${restoredAlpha}`);
    await page.getByRole('button', { name: 'Настройки зимней темы' }).click();
    const toggle = page.getByRole('switch', { name: 'Живая гирлянда', exact: true });
    await toggle.click(); await page.locator('.winter-garland').waitFor({ state: 'detached' });
    await page.reload(); assert.equal(await page.locator('.winter-garland').count(), 0, 'disabled preference persists');
    await context.close();
    const reduced = await scene(true);
    await tapBulb(reduced.page, 0);
    assert.ok((await reduced.page.locator('.winter-garland__bulb').first().getAttribute('transform')).endsWith('rotate(0)'), 'reduced motion does not swing bulbs');
    await reduced.page.goto(base + '/login');
    assert.equal(await reduced.page.locator('.winter-garland').count(), 0, 'no decoration over authorization');
    await reduced.context.close();
    const growing = await scene(false, true);
    const newFrost = growing.page.locator('.winter-frost__canvas--ready'); await newFrost.waitFor();
    const pixels = () => newFrost.evaluate(el => {
      const ctx = el.getContext('2d'), d = ctx.getImageData(0, 0, Math.floor(el.width * .34), Math.floor(el.height * .24)).data;
      let total = 0, hash = 2166136261; for (let i = 3; i < d.length; i += 4) { total += d[i]; hash = Math.imul(hash ^ d[i], 16777619); } return { total, hash };
    });
    const originalFrost = await pixels();
    for (const y of [7, 28, 50, 72, 95]) for (const x of [4, 27, 51, 75, 102]) await growing.page.touchscreen.tap(x, y);
    const wipedFrost = await pixels();
    const seedAfterWipe = await growing.page.evaluate(() => JSON.parse(sessionStorage.getItem('shpun.winter.frost-garden.v3')).corners[0].at(-1).seed);
    assert.ok(wipedFrost.total < originalFrost.total * .7, 'growth pattern can be wiped');
    await growing.page.clock.fastForward(70000);
    await growing.page.waitForFunction(() => document.querySelector('.winter-frost__canvas--ready'));
    const regrownFrost = await pixels();
    assert.ok(regrownFrost.total > wipedFrost.total + 100, 'crystals gradually return after their delay');
    assert.notEqual(regrownFrost.hash, originalFrost.hash, 'the regrown image differs from the old pattern');
    assert.equal(await growing.page.evaluate(() => JSON.parse(sessionStorage.getItem('shpun.winter.frost-garden.v3')).corners[0].at(-1).seed), seedAfterWipe, 'the planned new seed stays stable while growing');
    await growing.context.close();
    assert.deepEqual(errors, []);
    console.log('PASS garland browser: touch glow, physical swing, hidden interaction, responsive layout, settings persistence, reduced motion, frost wiping and reload persistence');
  } catch (error) {
    for (const context of browser.contexts()) for (const page of context.pages()) console.error('STATE', await page.evaluate(() => ({ width: innerWidth, root: document.querySelector('.winter-garland')?.getBoundingClientRect().toJSON(), view: document.querySelector('.winter-garland svg')?.getAttribute('viewBox'), bulbBox: document.querySelectorAll('.winter-garland__lamp')[3]?.getBoundingClientRect().toJSON(), text: document.body.innerText.slice(0, 150) })));
    throw error;
  } finally { await browser.close(); await server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
