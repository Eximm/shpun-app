// web/src/shared/news/newsMarkup.ts
//
// Pure parser for news text. Nothing here produces HTML: text is turned into
// a small token tree that the React renderer maps onto a fixed whitelist of
// elements (p, ul/li, br, strong, em, a/Link). Unknown syntax stays literal
// text, unsafe link targets are dropped (the label remains as text).
//
// Formats:
//   "md"    — admin-authored news: **bold**, *italic* / _italic_,
//             [label](url), bare URL autolinks, blank-line paragraphs,
//             "- " / "• " list lines.
//   "plain" — legacy and billing news: paragraphs + line breaks + autolinks
//             only, so stray asterisks in old texts are never reinterpreted.

export type NewsFormat = "md" | "plain";

export type NewsInline =
  | { k: "text"; v: string }
  | { k: "br" }
  | { k: "strong"; c: NewsInline[] }
  | { k: "em"; c: NewsInline[] }
  | { k: "link"; href: string; c: NewsInline[] };

export type NewsBlock =
  | { k: "p"; c: NewsInline[] }
  | { k: "ul"; items: NewsInline[][] };

export type NewsButton = { label: string; url: string };

export type ResolvedHref =
  | { kind: "internal"; to: string }
  | { kind: "external"; href: string };

/** Hosts that serve this SPA; links to them are routed in-app. */
export const APP_HOSTS = ["app.shpun.net", "core.shpyn.online"];

/** Top-level SPA routes (see main.tsx). Other same-origin paths open as plain links. */
const SPA_ROUTE_PREFIXES = [
  "/home", "/feed", "/services", "/assistant", "/help", "/payments", "/profile", "/referrals",
  "/reviews", "/support", "/partnership", "/server-status", "/legal", "/admin",
];

const URL_MAX = 1000;
const MAX_DEPTH = 4;

export function isSafeNewsUrl(value: unknown): boolean {
  const url = String(value ?? "");
  if (!url || url.length > URL_MAX) return false;
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\s\\\u0000-\u001f\u007f]/u.test(url)) return false;
  if (url.startsWith("/")) return !url.startsWith("//");
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:")
      && !parsed.username && !parsed.password && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isSpaPath(pathname: string) {
  if (pathname === "/") return true;
  return SPA_ROUTE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

/**
 * Decides how a link target is opened. Returns null for anything unsafe.
 * In-app paths and absolute URLs on the app's own hosts become router
 * navigation; everything else opens in a new tab.
 */
export function resolveNewsHref(href: string, currentHost?: string): ResolvedHref | null {
  const value = String(href ?? "").trim();
  if (!isSafeNewsUrl(value)) return null;
  if (value.startsWith("/")) {
    const pathname = value.split(/[?#]/, 1)[0];
    return isSpaPath(pathname) ? { kind: "internal", to: value } : { kind: "external", href: value };
  }
  const url = new URL(value);
  const host = url.host.toLowerCase();
  const hosts = new Set(APP_HOSTS);
  if (currentHost) hosts.add(currentHost.toLowerCase());
  if (url.protocol === "https:" && hosts.has(host) && isSpaPath(url.pathname)) {
    return { kind: "internal", to: `${url.pathname}${url.search}${url.hash}` };
  }
  return { kind: "external", href: url.toString() };
}

export function normalizeNewsButtons(raw: unknown): NewsButton[] {
  if (!Array.isArray(raw)) return [];
  const out: NewsButton[] = [];
  for (const b of raw.slice(0, 4)) {
    const item = (b && typeof b === "object" ? b : {}) as { label?: unknown; url?: unknown };
    const label = String(item.label ?? "").trim().slice(0, 60);
    const url = String(item.url ?? "").trim();
    if (label && isSafeNewsUrl(url)) out.push({ label, url });
  }
  return out;
}

export function newsFormatOf(meta: unknown): NewsFormat {
  return meta && typeof meta === "object" && (meta as { format?: unknown }).format === "md" ? "md" : "plain";
}

/* ── inline parsing ─────────────────────────────────────────────────── */

const URL_RE = /https?:\/\/[^\s<>"'`]+/y;
const TRAILING_PUNCT_RE = /[.,;:!?…»"'*_]+$/u;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function trimUrl(raw: string) {
  let url = raw.replace(TRAILING_PUNCT_RE, "");
  // Drop an unbalanced closing parenthesis/bracket: "(see https://x.y/a)".
  while (/[)\]]$/.test(url)) {
    const open = url.endsWith(")") ? "(" : "[";
    const close = url.slice(-1);
    if (url.split(open).length >= url.split(close).length) break;
    url = url.slice(0, -1).replace(TRAILING_PUNCT_RE, "");
  }
  return url;
}

function pushText(out: NewsInline[], v: string) {
  if (!v) return;
  const last = out[out.length - 1];
  if (last && last.k === "text") last.v += v;
  else out.push({ k: "text", v });
}

function isWordChar(ch: string | undefined) {
  return Boolean(ch) && WORD_CHAR_RE.test(ch!);
}

/** Finds the closing emphasis marker for an opener at `start`. */
function findEmphasisClose(s: string, start: number, marker: string): number {
  const len = marker.length;
  const first = s[start + len];
  if (!first || /\s/.test(first)) return -1;
  for (let i = start + len + 1; i <= s.length - len; i++) {
    if (s[i] === "\n") return -1;
    if (s.startsWith(marker, i) && !/\s/.test(s[i - 1])) {
      if (len === 1 && s[i + 1] === marker) { i++; continue; }
      if (len === 1 && isWordChar(s[i + 1])) continue;
      return i;
    }
  }
  return -1;
}

function parseInline(s: string, md: boolean, depth = 0, allowLinks = true): NewsInline[] {
  const out: NewsInline[] = [];
  let i = 0;
  let textStart = 0;
  const flush = (end: number) => { pushText(out, s.slice(textStart, end)); };

  while (i < s.length) {
    const ch = s[i];

    if (ch === "\n") {
      flush(i); out.push({ k: "br" }); i += 1; textStart = i; continue;
    }

    if (allowLinks && (ch === "h" || ch === "H") && (i === 0 || !isWordChar(s[i - 1]))) {
      URL_RE.lastIndex = i;
      const m = URL_RE.exec(s);
      if (m) {
        const url = trimUrl(m[0]);
        if (url.length > "https://".length && isSafeNewsUrl(url)) {
          flush(i);
          out.push({ k: "link", href: url, c: [{ k: "text", v: url }] });
          i += url.length; textStart = i; continue;
        }
      }
    }

    if (md && depth < MAX_DEPTH) {
      if (allowLinks && ch === "[") {
        const m = /^\[([^\]\n]{1,300})\]\(([^()\s]{1,1000})\)/.exec(s.slice(i, i + 1400));
        if (m) {
          flush(i);
          const label = parseInline(m[1], md, depth + 1, false);
          if (isSafeNewsUrl(m[2])) out.push({ k: "link", href: m[2], c: label });
          else for (const node of label) out.push(node); // unsafe target: keep the label only
          i += m[0].length; textStart = i; continue;
        }
      }

      if (ch === "*" && s[i + 1] === "*") {
        const close = findEmphasisClose(s, i, "**");
        if (close > 0) {
          flush(i);
          out.push({ k: "strong", c: parseInline(s.slice(i + 2, close), md, depth + 1, allowLinks) });
          i = close + 2; textStart = i; continue;
        }
      }

      if ((ch === "*" || ch === "_") && s[i + 1] !== ch && !isWordChar(s[i - 1])) {
        const close = findEmphasisClose(s, i, ch);
        if (close > 0) {
          flush(i);
          out.push({ k: "em", c: parseInline(s.slice(i + 1, close), md, depth + 1, allowLinks) });
          i = close + 1; textStart = i; continue;
        }
      }
    }

    i += 1;
  }
  flush(s.length);
  return out;
}

/* ── blocks ─────────────────────────────────────────────────────────── */

const LIST_LINE_RE = /^[ \t]*[-•][ \t]+(.*)$/;

export function parseNewsMarkup(text: string | null | undefined, format: NewsFormat = "plain"): NewsBlock[] {
  const md = format === "md";
  const source = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!source) return [];

  const blocks: NewsBlock[] = [];
  for (const chunk of source.split(/\n[ \t]*\n+/)) {
    const lines = chunk.split("\n").map((l) => l.replace(/[ \t]+$/, ""));
    if (!md) {
      blocks.push({ k: "p", c: parseInline(lines.join("\n"), false) });
      continue;
    }
    // Split the chunk into runs of list lines and text lines.
    let textRun: string[] = [];
    let listRun: string[] = [];
    const flushText = () => { if (textRun.length) blocks.push({ k: "p", c: parseInline(textRun.join("\n"), true) }); textRun = []; };
    const flushList = () => { if (listRun.length) blocks.push({ k: "ul", items: listRun.map((l) => parseInline(l, true)) }); listRun = []; };
    for (const line of lines) {
      const m = LIST_LINE_RE.exec(line);
      if (m) { flushText(); listRun.push(m[1]); }
      else { flushList(); textRun.push(line); }
    }
    flushText(); flushList();
  }
  return blocks;
}

function inlineToText(nodes: NewsInline[]): string {
  return nodes.map((n) => (n.k === "text" ? n.v : n.k === "br" ? "\n" : inlineToText(n.c))).join("");
}

/** Plain-text rendering used for previews and cards. */
export function newsPlainText(text: string | null | undefined, format: NewsFormat = "plain"): string {
  return parseNewsMarkup(text, format)
    .map((b) => (b.k === "p" ? inlineToText(b.c) : b.items.map(inlineToText).join("\n")))
    .join("\n\n");
}
