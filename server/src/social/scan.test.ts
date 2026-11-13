// FD-77's scans over the app's own source. A name built at run time ('publish_' + 'post') is out of scope by design, as
// in FD-16's and FD-70's scans: they catch mistakes in our own code, not evasion.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { publicCommentHandler } from './comments.js';
import { COMMENT_CHAIN } from './inbox.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (file: string): string => relative(SRC, file).split(sep).join('/');

/** Every file under server/src, read now, so a file added later is scanned too. */
function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(path));
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) out.push(path);
  }
  return out;
}

// The exclusions, each named: tests (a test file, or a worker a test runs); the mocks, which serve the tools; and the
// contract that declares them in SOCIAL_TOOLS.
const isTest = (f: string): boolean => /\.test\.[a-z]+$/.test(f) || /\.worker\.mjs$/.test(f);
const isMock = (f: string): boolean => f.startsWith('mocks/');
const DECLARES_TOOLS = 'integrations/contracts/social.ts';

const appSources = (): { file: string; text: string }[] =>
  files(SRC)
    .map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8') }))
    .filter(({ file }) => !isTest(file) && !isMock(file) && file !== DECLARES_TOOLS);
const naming = (re: RegExp): string[] =>
  appSources()
    .filter(({ text }) => re.test(text))
    .map(({ file }) => file)
    .sort();

describe('the social scans', () => {
  it('publish_post only in social/publish.ts, reply only in channels/social.ts, hide_comment only in social/moderate.ts, schedule_post nowhere in the app', () => {
    expect(naming(/\bpublish_post\b/)).toEqual(['social/publish.ts']);
    expect(naming(/\bhide_comment\b/)).toEqual(['social/moderate.ts']);
    expect(naming(/\bschedule_post\b/)).toEqual([]);
    // `reply` is an ordinary word: the tool is a call's first argument, and only a module that reaches the social
    // connector can make that call.
    expect(naming(/\.call\(\s*['"`]reply['"`]/)).toEqual(['channels/social.ts']);
    const social = naming(/forRole\(\s*['"`]social['"`]\s*\)/);
    expect(social).toContain('channels/social.ts');
    expect(social.filter((f) => /['"`]reply['"`]/.test(readFileSync(join(SRC, f), 'utf8')))).toEqual(['channels/social.ts']);
    // The exclusions are what they say: the contract declares the tools, and the mock serves them.
    for (const tool of ['publish_post', 'reply', 'hide_comment', 'schedule_post']) {
      expect(readFileSync(join(SRC, DECLARES_TOOLS), 'utf8'), tool).toContain(`${tool}:`);
      expect(readFileSync(join(SRC, 'mocks/social/module.ts'), 'utf8'), tool).toMatch(new RegExp(`\\b${tool}\\(args`));
    }
  });

  it('the comment chain never holds the assistant trigger', () => {
    // At run time: the public comment handler, alone.
    expect(COMMENT_CHAIN).toEqual([publicCommentHandler]);
    expect(COMMENT_CHAIN.map((h) => h.name)).toEqual(['public_comment']);
    // In the source: no social module names FD-22's trigger, the default chain or the assistant engine, and every
    // comment that comes in is handled with COMMENT_CHAIN.
    const inbox = readFileSync(join(SRC, 'social/inbox.ts'), 'utf8');
    for (const { file, text } of appSources().filter(({ file }) => file.startsWith('social/'))) {
      expect(text, file).not.toMatch(/\b(assistantTriggerHandler|INBOUND_HANDLERS|assistantTrigger|createAssistantEngine|runTurn)\b/);
    }
    const commentCalls = inbox.match(/handleInbound\([^;]*`cm:[^;]*;/g) ?? [];
    expect(commentCalls).toHaveLength(1);
    expect(commentCalls[0]).toMatch(/,\s*COMMENT_CHAIN\);$/);
    expect(inbox).toMatch(/export const COMMENT_CHAIN = \[publicCommentHandler\] as const;/);
  });
});
