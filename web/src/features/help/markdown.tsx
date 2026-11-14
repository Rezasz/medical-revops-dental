// The help articles' markdown (plan FD-82): a small subset parsed by hand into React elements, so React escapes every
// character and nothing is ever written as HTML. Raw HTML is plain text, and a link that is not an app path the reader
// can open or an https address is its text only.

import type { ReactElement, ReactNode } from 'react';
import { Link, matchPath } from '../../app/router';

export type Inline = { kind: 'text' | 'strong' | 'em' | 'code'; text: string } | { kind: 'link'; text: string; href: string };
export type Block = { kind: 'h2' | 'h3' | 'p' | 'tip'; inline: Inline[] } | { kind: 'ul' | 'ol'; items: Inline[][] };

// One alternation, read left to right, so a code span's contents are never read as markup. `_em_` needs a non-word
// character on each side, so snake_case_names stay text.
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(?<!\w)_([^_\s](?:[^_]*[^_\s])?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/g;

function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  const text = (to: number): void => {
    if (to > at) out.push({ kind: 'text', text: src.slice(at, to) });
  };
  for (const m of src.matchAll(INLINE)) {
    text(m.index);
    if (m[1] !== undefined) out.push({ kind: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: 'strong', text: m[2] });
    else if (m[3] !== undefined) out.push({ kind: 'em', text: m[3] });
    else out.push({ kind: 'link', text: m[4] ?? '', href: m[5] ?? '' });
    at = m.index + m[0].length;
  }
  text(src.length);
  return out;
}

const LIST_ITEM = /^(?:(-)|\d+\.)\s+(.*)$/;

/** Blocks are separated by blank lines; a heading or a list marker starts one at once. Lists are one level. */
export function parseMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let tip: string[] = [];
  // `as`: flush() resets it from inside a closure, which the flow analysis does not follow
  let list = null as { kind: 'ul' | 'ol'; items: string[] } | null;
  const flush = (): void => {
    if (para.length) blocks.push({ kind: 'p', inline: parseInline(para.join(' ')) });
    if (tip.length) blocks.push({ kind: 'tip', inline: parseInline(tip.join(' ')) });
    if (list) blocks.push({ kind: list.kind, items: list.items.map(parseInline) });
    para = [];
    tip = [];
    list = null;
  };
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (line.trim() === '') {
      flush();
      continue;
    }
    const heading = /^(##|###)\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: heading[1] === '##' ? 'h2' : 'h3', inline: parseInline(heading[2] ?? '') });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      if (!tip.length) flush();
      tip.push((quote[1] ?? '').trim());
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const kind = item[1] ? 'ul' : 'ol';
      if (list?.kind !== kind) flush();
      list ??= { kind, items: [] };
      list.items.push((item[2] ?? '').trim());
      continue;
    }
    // An indented line continues the list item above it; any other line is paragraph text.
    if (list && /^\s+/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (tip.length || list) flush();
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** An app-shaped href: one slash, then anything but another slash or a backslash (browsers read `/\` as `//`). */
const isAppShaped = (href: string): boolean => /^\/(?![/\\])/.test(href) && !/[\s\u0000-\u001f]/.test(href);

/**
 * `/…` is an app link, kept only when its path (without `#…` and `?…`) matches one of the reader's route patterns, the
 * way the setup page's fix links are matched; `https://` is a web link; anything else is not a link.
 */
export function linkTarget(href: string, patterns: readonly string[]): { kind: 'app'; path: string } | { kind: 'web'; url: string } | null {
  if (isAppShaped(href)) {
    const path = href.split(/[#?]/)[0] ?? '';
    try {
      return patterns.some((pattern) => matchPath(pattern, path) !== null) ? { kind: 'app', path: href } : null;
    } catch {
      return null; // a malformed %-escape: matchPath's decodeURIComponent threw
    }
  }
  if (/^https:\/\//i.test(href) && URL.canParse(href)) {
    const url = new URL(href);
    if (url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '') return { kind: 'web', url: href };
  }
  return null;
}

function drawInline(parts: Inline[], patterns: readonly string[]): ReactNode[] {
  return parts.map((p, i): ReactNode => {
    switch (p.kind) {
      case 'text':
        return p.text;
      case 'strong':
        return <strong key={i}>{p.text}</strong>;
      case 'em':
        return <em key={i}>{p.text}</em>;
      case 'code':
        return <code key={i}>{p.text}</code>;
      case 'link': {
        const target = linkTarget(p.href, patterns);
        if (target?.kind === 'app') return <Link key={i} to={target.path}>{p.text}</Link>;
        if (target?.kind === 'web') {
          return (
            <a key={i} href={target.url} target="_blank" rel="noopener noreferrer">
              {p.text}
            </a>
          );
        }
        // An app path the reader's routes do not serve is an admin page, since every link in an article is checked
        // against both roles' lists.
        return isAppShaped(p.href) ? `${p.text} (admins)` : p.text;
      }
    }
  });
}

export function Markdown({ src, patterns }: { src: string; patterns: readonly string[] }): ReactElement {
  return (
    <div className="help-md">
      {parseMarkdown(src).map((b, i) => {
        switch (b.kind) {
          case 'h2':
            return <h2 key={i}>{drawInline(b.inline, patterns)}</h2>;
          case 'h3':
            return <h3 key={i}>{drawInline(b.inline, patterns)}</h3>;
          case 'p':
            return <p key={i}>{drawInline(b.inline, patterns)}</p>;
          case 'tip':
            return (
              <div key={i} className="help-tip" role="note">
                {drawInline(b.inline, patterns)}
              </div>
            );
          case 'ul':
          case 'ol': {
            const Tag = b.kind;
            return (
              <Tag key={i}>
                {b.items.map((item, j) => (
                  <li key={j}>{drawInline(item, patterns)}</li>
                ))}
              </Tag>
            );
          }
        }
      })}
    </div>
  );
}
