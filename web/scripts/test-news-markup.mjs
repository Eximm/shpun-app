#!/usr/bin/env node
// Behavioral tests for the news markup parser (pure logic): safe link
// handling, autolinks, internal/external routing, legacy plain text.
//
// Usage: npm run test:news-markup

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(__dirname, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "shpun-news-markup-"));
const outfile = path.join(outDir, "markup.mjs");

await build({
  entryPoints: [path.join(webRoot, "src", "shared", "news", "newsMarkup.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  logLevel: "silent",
});

const m = await import(pathToFileURL(outfile).href);

let failures = 0;
function assert(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
  if (!cond) { failures++; if (detail !== undefined) console.log("   got:", JSON.stringify(detail)); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function collectLinks(blocks) {
  const out = [];
  const walk = (nodes) => nodes.forEach((n) => {
    if (n.k === "link") out.push(n.href);
    if (n.c) walk(n.c);
  });
  blocks.forEach((b) => (b.k === "p" ? walk(b.c) : b.items.forEach(walk)));
  return out;
}

/* ── safety ─────────────────────────────────────────────────────────── */

for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "//evil.example", "https://u:p@evil.example", "vbscript:x"]) {
  const blocks = m.parseNewsMarkup(`[click](${bad})`, "md");
  // Either the label alone or the literal text remains — never a link.
  assert(`unsafe link target dropped: ${bad}`, collectLinks(blocks).length === 0 && /^\[?click/.test(m.newsPlainText(`[click](${bad})`, "md")), blocks);
  assert(`resolveNewsHref rejects ${bad}`, m.resolveNewsHref(bad, "app.shpun.net") === null);
}

{
  const html = `<script>alert(1)</script><img src=x onerror=alert(1)> **b**`;
  const blocks = m.parseNewsMarkup(html, "md");
  const first = blocks[0].c[0];
  assert("raw HTML stays literal text", first.k === "text" && first.v.startsWith("<script>"), blocks);
  assert("parser emits only whitelisted node kinds", JSON.stringify(blocks).match(/"k":"(\w+)"/g).every((k) => /"k":"(p|ul|text|br|strong|em|link)"/.test(k)));
}

{
  const nested = "[**a** https://example.com](https://example.org)";
  const links = collectLinks(m.parseNewsMarkup(nested, "md"));
  assert("no autolinks nested inside link labels", eq(links, ["https://example.org"]), links);
}

assert("buttons with unsafe URLs are filtered", eq(m.normalizeNewsButtons([
  { label: "ok", url: "/help/a/x" }, { label: "bad", url: "javascript:alert(1)" }, { label: "", url: "/feed" }, "junk",
]), [{ label: "ok", url: "/help/a/x" }]));
assert("non-array buttons yield none", eq(m.normalizeNewsButtons({ label: "x" }), []));

/* ── autolinks ──────────────────────────────────────────────────────── */

{
  const sample = "👉 Узнать больше о Shpun Easy\nhttps://app.shpun.net/help/a/shpun-easy";
  const blocks = m.parseNewsMarkup(sample, "plain");
  assert("legacy plain news autolinks the URL", eq(collectLinks(blocks), ["https://app.shpun.net/help/a/shpun-easy"]), blocks);
  assert("legacy plain keeps line break", blocks[0].c.some((n) => n.k === "br"));
}

{
  const links = collectLinks(m.parseNewsMarkup("See https://example.com/a. And (https://example.com/b) or https://example.com/c_(d)!", "plain"));
  assert("trailing punctuation and unbalanced parens trimmed", eq(links, ["https://example.com/a", "https://example.com/b", "https://example.com/c_(d)"]), links);
}

assert("legacy plain never interprets asterisks", m.newsPlainText("Цена *50 ₽* и **акция**", "plain") === "Цена *50 ₽* и **акция**");
assert("words with underscores are not italic", m.newsPlainText("snake_case_name и a_b", "md") === "snake_case_name и a_b");

/* ── markdown subset ────────────────────────────────────────────────── */

{
  const blocks = m.parseNewsMarkup("**Жирный** и *курсив* и _тоже_\n\nВторой абзац\n- раз\n- два", "md");
  assert("three blocks: p, p, ul", eq(blocks.map((b) => b.k), ["p", "p", "ul"]), blocks);
  assert("bold parsed", blocks[0].c[0].k === "strong" && blocks[0].c[0].c[0].v === "Жирный");
  assert("italic parsed (* and _)", blocks[0].c.filter((n) => n.k === "em").length === 2, blocks[0].c);
  assert("list items", blocks[2].items.length === 2);
  assert("plain text of md", m.newsPlainText("**Жирный** [ссылка](/feed)\n- пункт", "md") === "Жирный ссылка\n\nпункт");
}

assert("unclosed markers stay literal", m.newsPlainText("2 * 3 = 6 и **не закрыто", "md") === "2 * 3 = 6 и **не закрыто");
assert("format from meta", m.newsFormatOf({ format: "md" }) === "md" && m.newsFormatOf(null) === "plain");

/* ── routing ────────────────────────────────────────────────────────── */

assert("relative SPA path is internal", eq(m.resolveNewsHref("/help/a/shpun-easy"), { kind: "internal", to: "/help/a/shpun-easy" }));
assert("app host URL routes in-app", eq(m.resolveNewsHref("https://app.shpun.net/help/a/shpun-easy?x=1#y", "localhost:5173"), { kind: "internal", to: "/help/a/shpun-easy?x=1#y" }));
assert("current host URL routes in-app", eq(m.resolveNewsHref("https://my.host/feed", "my.host"), { kind: "internal", to: "/feed" }));
assert("non-SPA path on app host opens externally", m.resolveNewsHref("https://app.shpun.net/api/x")?.kind === "external");
assert("relative non-SPA path opens externally", m.resolveNewsHref("/docs/file.pdf")?.kind === "external");
assert("foreign host is external", eq(m.resolveNewsHref("https://t.me/shpun"), { kind: "external", href: "https://t.me/shpun" }));
assert("http on app host is not rewritten", m.resolveNewsHref("http://app.shpun.net/feed")?.kind === "external");

fs.rmSync(outDir, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll news markup checks passed.");
