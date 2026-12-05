// Isolated end-to-end notice CRUD: real Fastify routes + temporary SQLite,
// fixture account/payment metadata. No billing, orders or live accounts.
const assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { pathToFileURL } = require("node:url"), { createRequire } = require("node:module");
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || "playwright");

(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "shpun-notice-browser-"));
  const apiRoot = path.resolve(__dirname, "../../api"), apiRequire = createRequire(path.join(apiRoot, "package.json"));
  const { tsImport } = apiRequire("tsx/esm/api");
  const parentURL = pathToFileURL(__filename).href;
  const { paymentNoticeRoutes } = await tsImport(pathToFileURL(path.join(apiRoot, "src/modules/paymentNotices/routes.ts")).href, { parentURL });
  const { putSession } = await tsImport(pathToFileURL(path.join(apiRoot, "src/shared/session/sessionStore.ts")).href, { parentURL });
  const api = apiRequire("fastify")();
  await paymentNoticeRoutes(api, async sid => sid === "fixture-admin");
  putSession("fixture-admin", { shmSessionId: "fixture-admin", shmUserId: 901, createdAt: Date.now() });
  putSession("fixture-user", { shmSessionId: "fixture-user", shmUserId: 902, createdAt: Date.now() });
  const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
  const server = await createServer({ root: path.resolve(__dirname, ".."), server: { host: "127.0.0.1", port: 5196, strictPort: true } });
  await server.listen();
  const browser = await chromium.launch({ headless: true, channel: process.env.CHROMIUM_CHANNEL || "msedge" });
  const base = server.resolvedUrls.local[0].replace(/\/$/, ""), errors = [];
  let failFeed = false, conflict = false, paymentWrites = 0;
  async function pageFor(isAdmin) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, serviceWorkers: "block" });
    await context.addInitScript(() => {
      localStorage.setItem("push_disabled_by_user", "1");
      for (const key of ["pwa_install", "push"]) sessionStorage.setItem(`onboarding.prompt.shown.session.v1:${key}`, "1");
    });
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/**", async route => {
      const request = route.request(), url = new URL(request.url()), pathname = url.pathname;
      if (!pathname.startsWith("/api/")) return route.continue();
      if (pathname.includes("payment-notices")) {
        if (failFeed && pathname === "/api/payment-notices") return route.fulfill({ status: 503, json: { ok: false } });
        if (conflict && request.method() === "PUT") return route.fulfill({ status: 409, json: { ok: false, error: "notice_conflict" } });
        const response = await api.inject({ method: request.method(), url: pathname.slice(4) + url.search,
          headers: { "x-app-sid": isAdmin ? "fixture-admin" : "fixture-user", ...(request.postData() ? { "content-type": "application/json" } : {}) }, payload: request.postData() || undefined });
        return route.fulfill({ status: response.statusCode, contentType: "application/json", body: response.body });
      }
      if (pathname.startsWith("/api/payments/") && request.method() !== "GET") paymentWrites++;
      let payload = { ok: true, items: [] };
      if (pathname === "/api/me") payload = { ok: true, authSessionId: "notice-test", profile: { id: isAdmin ? 901 : 902,
        login: "fixture@example.com", displayName: "Fixture", email: "fixture@example.com", emailVerified: true,
        emailStepDone: true, passwordStepDone: true, isAdmin }, balance: { amount: 200, currency: "RUB" }, bonus: 0 };
      if (pathname === "/api/appearance") payload = { ok: true, settings: { theme: "classic", effectsEnabled: false, gamesEnabled: false } };
      if (pathname === "/api/payments/paysystems") payload = { ok: true, items: [{ name: "Онлайн-оплата", shm_url: "fixture-online" }] };
      if (pathname === "/api/payments/requisites") payload = { ok: true, requisites: { holder: "Fixture", card: "0000000000000000" } };
      return route.fulfill({ json: payload });
    });
    return { page, context };
  }
  try {
    const admin = await pageFor(true), client = await pageFor(false);
    await admin.page.goto(base + "/admin?tab=paymentNotices");
    await admin.page.getByRole("button", { name: "Добавить объявление", exact: true }).click();
    const title = "Клиентам банка: тестовая подсказка", body = "Первая строка.\n\n<img src=x onerror=alert(1)> — это обычный текст.";
    await admin.page.getByLabel("Заголовок свёрнутой строки", { exact: true }).fill(title);
    await admin.page.getByLabel("Полный текст", { exact: false }).fill(body);
    await admin.page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await admin.page.locator(".notice-admin-editor").waitFor({ state: "detached" });
    await admin.page.getByRole("switch", { name: "Показывать: " + title }).waitFor();
    await client.page.goto(base + "/payments?amount=200");
    await client.page.locator(".payments-methods-list").waitFor();
    assert.equal(await client.page.locator(".payment-notice").count(), 0, "saved draft is not public");
    await admin.page.getByRole("switch", { name: "Показывать: " + title }).click();
    await admin.page.waitForFunction(title => Array.from(document.querySelectorAll("input[role=switch]")).find(e => e.getAttribute("aria-label") === "Показывать: " + title)?.checked, title);
    await client.page.reload();
    const notice = client.page.locator(".payment-notice");
    await notice.waitFor(); assert.equal(await notice.evaluate(el => el.open), false, "collapsed initially");
    await notice.locator("summary").click();
    assert.ok((await notice.innerText()).includes("<img src=x onerror=alert(1)>"));
    assert.equal(await notice.locator("img,script").count(), 0, "content cannot execute HTML");
    for (const width of [320, 393, 768, 1280]) {
      await client.page.setViewportSize({ width, height: 900 });
      const rect = await notice.evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, max: innerWidth }; });
      assert.ok(rect.left >= 0 && rect.right <= rect.max + 1, "notice fits " + width);
    }
    await admin.page.getByRole("button", { name: "Редактировать", exact: true }).click();
    await admin.page.getByLabel("Полный текст", { exact: false }).fill("Изменённый текст из базы данных.");
    await admin.page.getByLabel("Цвет акцента", { exact: false }).last().fill("#e3c68b");
    await admin.page.getByLabel("Место показа", { exact: true }).selectOption("requisites");
    await admin.page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await admin.page.locator(".notice-admin-editor").waitFor({ state: "detached" });
    await client.page.reload();await client.page.locator(".payments-methods-list").waitFor();
    assert.equal(await client.page.locator(".payment-notice").count(), 0, "placement moved out of main page");
    await client.page.getByRole("button", { name: /Перевод по карте/ }).click();
    const dialog = client.page.getByRole("dialog");
    await dialog.locator(".payment-notice").waitFor();
    await dialog.locator(".payment-notice summary").click();
    assert.ok((await dialog.innerText()).includes("Изменённый текст из базы данных."));
    await admin.page.getByRole("button", { name: "Дублировать", exact: true }).click();
    await admin.page.getByLabel("Заголовок свёрнутой строки", { exact: true }).fill("Второе объявление");
    await admin.page.getByLabel("Место показа", { exact: true }).selectOption("top");
    await admin.page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await admin.page.locator(".notice-admin-editor").waitFor({ state: "detached" });
    assert.equal(await admin.page.getByRole("switch", { name: "Показывать: Второе объявление" }).isChecked(), false, "duplicate stays disabled");
    await admin.page.getByRole("switch", { name: "Показывать: " + title }).click();
    await admin.page.waitForFunction(title => Array.from(document.querySelectorAll("input[role=switch]")).find(e => e.getAttribute("aria-label") === "Показывать: " + title)?.checked === false, title);
    await client.page.goto(base + "/payments?amount=200");await client.page.locator(".payments-methods-list").waitFor();
    assert.equal(await client.page.locator(".payment-notice").count(), 0);
    const firstRow = admin.page.locator(".notice-admin-row").filter({ hasText: title });
    await firstRow.getByRole("button", { name: "Редактировать", exact: true }).click();
    await admin.page.getByLabel("Полный текст", { exact: false }).fill("Несохранённый текст"); conflict = true;
    await admin.page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await admin.page.getByRole("alert").filter({ hasText: "другой вкладке" }).waitFor();
    assert.equal(await admin.page.getByLabel("Полный текст", { exact: false }).inputValue(), "Несохранённый текст");
    conflict = false;await admin.page.getByRole("button", { name: "Отмена", exact: true }).click();
    await firstRow.getByRole("button", { name: "Удалить", exact: true }).click();
    await admin.page.getByRole("dialog").getByRole("button", { name: "Удалить", exact: true }).click();
    await firstRow.waitFor({ state: "detached" });
    failFeed = true;await client.page.reload();await client.page.locator(".payments-methods-list").waitFor();
    assert.equal(await client.page.locator(".payment-notice").count(), 0, "notice outage never blocks payment methods");
    assert.equal(paymentWrites, 0, "test never initiates real payment actions");
    assert.deepEqual(errors, []);
    if (process.env.NOTICES_SCREENSHOT_DIR) {
      failFeed = false;
      const review = process.env.NOTICES_REVIEW_JSON ? JSON.parse(fs.readFileSync(process.env.NOTICES_REVIEW_JSON, "utf8"))
        : { title: "Информация об оплате", body: "Объявление из временной базы данных.", placement: "methods", enabled: false, sortOrder: 10,
          icon: "ⓘ", accent: "#e3c68b", tinted: true, expanded: false, locale: "all", startsAt: null, endsAt: null, action: null };
      const result = await api.inject({ method: "POST", url: "/admin/payment-notices", headers: { "x-app-sid": "fixture-admin" }, payload: { ...review, enabled: true } });
      assert.equal(result.statusCode, 201);
      await client.page.setViewportSize({ width: 393, height: 852 });
      await client.page.reload(); await client.page.locator(".payment-notice").waitFor();
      await client.page.screenshot({ path: path.join(process.env.NOTICES_SCREENSHOT_DIR, "payment-notice-collapsed.png"), fullPage: true });
      await client.page.locator(".payment-notice summary").click();
      await client.page.screenshot({ path: path.join(process.env.NOTICES_SCREENSHOT_DIR, "payment-notice-expanded.png"), fullPage: true });
      await admin.page.reload();
      await admin.page.locator(".notice-admin-row").filter({ hasText: review.title }).getByRole("button", { name: "Редактировать", exact: true }).click();
      await admin.page.setViewportSize({ width: 393, height: 852 });
      assert.ok(await admin.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "editor fits a phone");
      await admin.page.setViewportSize({ width: 1280, height: 1000 });
      await admin.page.screenshot({ path: path.join(process.env.NOTICES_SCREENSHOT_DIR, "payment-notices-admin.png"), fullPage: true });
    }
    console.log("PASS real temporary SQLite CRUD, draft visibility, collapse, safe text, responsive bounds, placement, duplication, disable/delete, conflict preservation and fail-open payments");
    await admin.context.close(); await client.context.close();
  } finally { await browser.close(); await server.close(); await api.close(); }
})().catch(error => { console.error(error); process.exit(1); });
