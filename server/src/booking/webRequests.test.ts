import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The web-request exception (D6) is only as narrow as the code that opens a request: a row in web_requests lets one
// send skip the gate's proactive rules. So only openWebRequest writes one, and only the code of the person's own ask
// (booking, forms, and FD-73's ads) calls it. FD-102's demo history also calls it: it replays a past day's form as
// takeSubmission writes it, and the same day's transaction answers the request, so no request it opens is ever open
// at the gate. Scanned in the style of gate/scan.test.ts: every source file, read now.

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const path = (...parts: string[]): string => parts.join(sep);

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name) && !/\.test\.[a-z]+$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** Any statement that writes a row into web_requests: INSERT, INSERT OR …, REPLACE INTO, whatever the case or spacing. */
const INSERTS = /\b(?:insert(?:\s+or\s+\w+)?|replace)\s+into\s+["'`[]?web_requests\b/gi;
const CALLS = /\bopenWebRequest\b/;
const CALLERS = [path('booking'), path('forms'), path('ads'), path('demo', 'history')];
const HOME = path('booking', 'webRequests.ts');

interface Findings {
  /** file → how many writes into web_requests it holds */
  inserts: Map<string, number>;
  /** files outside the CALLERS directories that name openWebRequest */
  strayCallers: string[];
  /** whether the home file's one write sits inside openWebRequest's own body */
  insideOpen: boolean;
}

function scan(files: ReadonlyMap<string, string>): Findings {
  const inserts = new Map<string, number>();
  const strayCallers: string[] = [];
  for (const [file, text] of files) {
    const n = text.match(INSERTS)?.length ?? 0;
    if (n > 0) inserts.set(file, n);
    if (CALLS.test(text) && !CALLERS.some((dir) => file.startsWith(dir + sep))) strayCallers.push(file);
  }
  const home = files.get(HOME) ?? '';
  const start = home.indexOf('export function openWebRequest(');
  // The function's body: from its declaration to the first line that closes a top-level block.
  const end = start < 0 ? -1 : home.indexOf('\n}\n', start);
  const body = start < 0 || end < 0 ? '' : home.slice(start, end);
  return { inserts, strayCallers, insideOpen: (body.match(INSERTS)?.length ?? 0) === 1 };
}

describe('web requests', () => {
  it('only openWebRequest inserts web_requests, called only from booking, forms, ads and the demo history', () => {
    const files = new Map(sources(SRC).map((f) => [relative(SRC, f), readFileSync(f, 'utf8')] as const));
    const found = scan(files);
    expect([...found.inserts.entries()]).toEqual([[HOME, 1]]);
    expect(found.insideOpen).toBe(true);
    expect(found.strayCallers).toEqual([]);
    // Something does call it, from where it may: the booking code itself.
    expect([...files].filter(([f, t]) => f !== HOME && CALLS.test(t)).map(([f]) => f.split(sep)[0])).toContain('booking');

    // The scan finds each way of breaking the rule.
    const planted = (file: string, text: string): Findings => scan(new Map([...files, [file, text]]));
    expect(planted(path('inbox', 'reply.ts'), "db.prepare(\"INSERT INTO web_requests (kind) VALUES ('form')\").run();").inserts.get(path('inbox', 'reply.ts'))).toBe(1);
    expect(planted(path('crm', 'x.ts'), 'db.exec(`insert or ignore into "web_requests" (kind) values (1)`);').inserts.get(path('crm', 'x.ts'))).toBe(1);
    expect(planted(path('crm', 'y.ts'), "db.exec('REPLACE  INTO web_requests VALUES (1)');").inserts.get(path('crm', 'y.ts'))).toBe(1);
    expect(planted(path('workflows', 'cadence.ts'), "import { openWebRequest } from '../booking/webRequests.js';").strayCallers).toEqual([path('workflows', 'cadence.ts')]);
    expect(planted(path('forms', 'submit.ts'), "import { openWebRequest } from '../booking/webRequests.js';").strayCallers).toEqual([]);
    expect(planted(path('ads', 'leads.ts'), 'openWebRequest(db, "ad_lead", id);').strayCallers).toEqual([]);
    // A second write in the home file, outside the function, is still a second one.
    expect(planted(HOME, `${files.get(HOME) ?? ''}\nconst x = "INSERT INTO web_requests (kind) VALUES ('form')";\n`).inserts.get(HOME)).toBe(2);
  });
});
