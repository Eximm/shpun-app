import type { MouseEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  normalizeNewsButtons,
  parseNewsMarkup,
  resolveNewsHref,
  type NewsFormat,
  type NewsInline,
} from "../news/newsMarkup";

const FLAG_PAIR_RE = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;
const REGIONAL_INDICATOR_A = 0x1F1E6;
const ASCII_A = 65;
const FLAG_CDN_BASE = "https://flagcdn.com/24x18";

function flagToCode(flag: string) {
  const chars = Array.from(flag);
  if (chars.length !== 2) return "";
  const code = chars
    .map((ch) => String.fromCharCode(ch.codePointAt(0)! - REGIONAL_INDICATOR_A + ASCII_A))
    .join("");
  return /^[A-Z]{2}$/.test(code) ? code : "";
}

function flagImageUrl(code: string) {
  return `${FLAG_CDN_BASE}/${code.toLowerCase()}.png`;
}

export function renderNewsText(text: string | null | undefined): ReactNode {
  const value = String(text || "");
  if (!value) return null;

  const parts: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of value.matchAll(FLAG_PAIR_RE)) {
    const flag = match[0];
    const index = match.index ?? 0;
    const code = flagToCode(flag);

    if (!code) continue;
    if (index > lastIndex) parts.push(value.slice(lastIndex, index));
    parts.push(
      <span className="news-flagBadge" title={code} aria-label={code} key={`${index}-${code}`}>
        <img
          className="news-flagBadge__img"
          src={flagImageUrl(code)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={(event) => {
            event.currentTarget.style.display = "none";
            event.currentTarget.parentElement?.classList.add("is-fallback");
          }}
        />
        <span className="news-flagBadge__code">{code}</span>
      </span>,
    );
    lastIndex = index + flag.length;
  }

  if (!parts.length) return value;
  if (lastIndex < value.length) parts.push(value.slice(lastIndex));

  return <span className="news-richText">{parts}</span>;
}

/* ── Structured news body ───────────────────────────────────────────────
   Renders the token tree from newsMarkup.ts. Only a fixed set of elements
   is ever produced; no HTML string from the server reaches the DOM. */

type NavOptions = {
  /** Preview mode (admin editor): links are shown but do not navigate. */
  inert?: boolean;
  /** Called before an in-app navigation (e.g. to close a modal). */
  onNavigate?: () => void;
};

function currentHost() {
  return typeof window !== "undefined" ? window.location.host : undefined;
}

function NewsAnchor({ href, children, opts, className }: { href: string; children: ReactNode; opts: NavOptions; className?: string }) {
  const target = resolveNewsHref(href, currentHost());
  if (!target) return <>{children}</>;
  const stop = (event: MouseEvent) => {
    if (opts.inert) { event.preventDefault(); return; }
    if (target.kind === "internal") opts.onNavigate?.();
  };
  if (target.kind === "internal") {
    return <Link className={className} to={target.to} onClick={stop}>{children}</Link>;
  }
  return (
    <a className={className} href={target.href} target="_blank" rel="noopener noreferrer" onClick={stop}>
      {children}
    </a>
  );
}

function renderInline(nodes: NewsInline[], opts: NavOptions, keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}.${index}`;
    switch (node.k) {
      case "text": return <span key={key}>{renderNewsText(node.v)}</span>;
      case "br": return <br key={key} />;
      case "strong": return <strong key={key}>{renderInline(node.c, opts, key)}</strong>;
      case "em": return <em key={key}>{renderInline(node.c, opts, key)}</em>;
      case "link":
        return (
          <NewsAnchor key={key} href={node.href} opts={opts} className="news-body__link">
            {renderInline(node.c, opts, key)}
          </NewsAnchor>
        );
      default: return null;
    }
  });
}

export function NewsBody({ text, format = "plain", inert, onNavigate }: {
  text: string | null | undefined;
  format?: NewsFormat;
} & NavOptions) {
  const blocks = parseNewsMarkup(text, format);
  if (!blocks.length) return null;
  const opts = { inert, onNavigate };
  return (
    <div className="news-body">
      {blocks.map((block, index) =>
        block.k === "p" ? (
          <p key={index} className="news-body__p">{renderInline(block.c, opts, `p${index}`)}</p>
        ) : (
          <ul key={index} className="news-body__list">
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderInline(item, opts, `l${index}.${itemIndex}`)}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

export function NewsButtons({ buttons, inert, onNavigate }: { buttons: unknown } & NavOptions) {
  const list = normalizeNewsButtons(buttons);
  if (!list.length) return null;
  const opts = { inert, onNavigate };
  return (
    <div className="news-buttons">
      {list.map((button, index) => (
        <NewsAnchor
          key={`${index}-${button.url}`}
          href={button.url}
          opts={opts}
          className={`btn ${index === 0 ? "btn--primary" : "btn--soft"} news-buttons__btn`}
        >
          {button.label}
        </NewsAnchor>
      ))}
    </div>
  );
}
