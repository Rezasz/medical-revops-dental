import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { linkTarget, Markdown, parseMarkdown } from './markdown';

const HERE = dirname(fileURLToPath(import.meta.url));
// A reader's route patterns, written out: the page reads the real lists at render.
const ADMIN = ['/inbox', '/settings/integrations', '/assistant/guardrails', '/help', '/help/:slug'];
const STAFF = ['/inbox', '/help', '/help/:slug'];
const draw = (src: string, patterns: readonly string[] = ADMIN): string => renderToStaticMarkup(<Markdown src={src} patterns={patterns} />);

describe('help markdown', () => {
  it('renders the supported subset', () => {
    const src = [
      '## A heading',
      '',
      '### A smaller one',
      '',
      'First line of a paragraph',
      'and its second, with **strong**, _em_ and `code`.',
      '',
      '- one',
      '- two with **bold**',
      '',
      '1. first',
      '2. second',
      '',
      '> A tip that spans',
      '> two lines.',
      '',
      'See [the inbox](/inbox) and [the docs](https://docs.example.com/page).',
    ].join('\n');
    expect(parseMarkdown(src)).toEqual([
      { kind: 'h2', inline: [{ kind: 'text', text: 'A heading' }] },
      { kind: 'h3', inline: [{ kind: 'text', text: 'A smaller one' }] },
      {
        kind: 'p',
        inline: [
          { kind: 'text', text: 'First line of a paragraph and its second, with ' },
          { kind: 'strong', text: 'strong' },
          { kind: 'text', text: ', ' },
          { kind: 'em', text: 'em' },
          { kind: 'text', text: ' and ' },
          { kind: 'code', text: 'code' },
          { kind: 'text', text: '.' },
        ],
      },
      { kind: 'ul', items: [[{ kind: 'text', text: 'one' }], [{ kind: 'text', text: 'two with ' }, { kind: 'strong', text: 'bold' }]] },
      { kind: 'ol', items: [[{ kind: 'text', text: 'first' }], [{ kind: 'text', text: 'second' }]] },
      { kind: 'tip', inline: [{ kind: 'text', text: 'A tip that spans two lines.' }] },
      {
        kind: 'p',
        inline: [
          { kind: 'text', text: 'See ' },
          { kind: 'link', text: 'the inbox', href: '/inbox' },
          { kind: 'text', text: ' and ' },
          { kind: 'link', text: 'the docs', href: 'https://docs.example.com/page' },
          { kind: 'text', text: '.' },
        ],
      },
    ]);
    const html = draw(src);
    expect(html).toContain('<h2');
    expect(html).toContain('<h3');
    expect(html).toContain('<strong>strong</strong>');
    expect(html).toContain('<em>em</em>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<ul');
    expect(html).toContain('<ol');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('href="/inbox"');
    expect(html).toContain('href="https://docs.example.com/page"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // Underscores inside a word are not emphasis.
    expect(parseMarkdown('a snake_case_name here')).toEqual([{ kind: 'p', inline: [{ kind: 'text', text: 'a snake_case_name here' }] }]);
  });

  it('`<script>`, `<img onerror>` and `javascript:` links render as text', () => {
    const src = [
      'Before <script>alert(1)</script> and <img src=x onerror=alert(2)> and <b>bold</b>.',
      '',
      '[click](javascript:alert(3)) [data](data:text/html,hi) [mail](mailto:a@example.com) [plain](http://example.com/x)',
      '[proto](//evil.example.com/x) [rel](page/one) [slash](/\\evil.example.com) [upper](JavaScript:alert(4))',
    ].join('\n');
    const html = draw(src);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('href=');
    expect(html).not.toMatch(/javascript:/i);
    for (const word of ['click', 'data', 'mail', 'plain', 'proto', 'rel', 'slash', 'upper']) expect(html, word).toContain(word);
    // linkTarget refuses each one.
    for (const href of ['javascript:alert(3)', 'JavaScript:alert(4)', 'data:text/html,hi', 'mailto:a@example.com', 'http://example.com/x', '//evil.example.com/x', 'page/one', '/\\evil.example.com', 'https://user@evil.example.com/', 'https://', '']) {
      expect(linkTarget(href, ADMIN), href).toBeNull();
    }
  });

  it('an app link outside the role\'s routes is text with (admins)', () => {
    const src = 'Open [the keys](/settings/integrations#ig-llm) or [the inbox](/inbox?filter=open#top).';
    const admin = draw(src, ADMIN);
    expect(admin).toContain('href="/settings/integrations#ig-llm"');
    expect(admin).toContain('href="/inbox?filter=open#top"');
    expect(admin).not.toContain('(admins)');
    const staff = draw(src, STAFF);
    expect(staff).not.toContain('/settings/integrations');
    expect(staff).toContain('the keys (admins)');
    // A staff link that matches stays a link, query and anchor kept.
    expect(staff).toContain('href="/inbox?filter=open#top"');
    expect(staff.match(/\(admins\)/g)).toHaveLength(1);
    expect(linkTarget('/settings/integrations#ig-llm', STAFF)).toBeNull();
    expect(linkTarget('/settings/integrations#ig-llm', ADMIN)).toEqual({ kind: 'app', path: '/settings/integrations#ig-llm' });
    expect(linkTarget('/help/connect-dentrix', STAFF)).toEqual({ kind: 'app', path: '/help/connect-dentrix' });
    expect(linkTarget('/help/a%E0%A4%A', STAFF)).toBeNull();
    expect(linkTarget('https://docs.example.com/a?b=1#c', STAFF)).toEqual({ kind: 'web', url: 'https://docs.example.com/a?b=1#c' });
  });

  it('no dangerouslySetInnerHTML under features/help', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|jsx?|md)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) files.push(p);
      }
    };
    walk(HERE);
    // A walk that finds nothing would pass vacuously.
    expect(files.length).toBeGreaterThanOrEqual(4);
    expect(files.filter((f) => readFileSync(f, 'utf8').includes('dangerouslySetInnerHTML'))).toEqual([]);
  });

  it('a protocol-relative href is never an app link, even when its path matches a route', () => {
    // matchPath drops empty segments, so `//help` has the path of `/help`.
    expect(linkTarget('//help', ADMIN)).toBeNull();
    expect(linkTarget('//help/connect-dentrix', STAFF)).toBeNull();
    expect(draw('[x](//help)')).not.toContain('href=');
  });
});
