import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SERVER_SRC = dirname(fileURLToPath(import.meta.url));
const REPO = join(SERVER_SRC, '..', '..');

const REMOVED =
  /bitrix|portal_?inbox|inventory|wa-agents|agentObserver|AgentChatObserver|BAYUT_WEBHOOK_SECRET|PF_WEBHOOK_SECRET|bayut_agent_ref|pf_agent_ref|matchPortalAgent|demo-?leads/i;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('the real-estate integrations are gone', () => {
  it('no real-estate integration remains in the sources', () => {
    const files = [...sources(SERVER_SRC), ...sources(join(REPO, 'web', 'src'))];
    // A walk that finds nothing would pass vacuously.
    expect(files.length).toBeGreaterThan(50);
    const hits: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (REMOVED.test(line)) hits.push(`${relative(REPO, file)}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});

// FD-92: the identifiers of the retired leads core. "lead" alone stays allowed: ad lead forms are a spec feature.
const LEADS_CORE = /sendToLead|onLeadMessages|insertLead|lead_events|LeadStatus|playbook/i;

describe('the leads core is gone', () => {
  it('no leads core remains', () => {
    const files = [...sources(SERVER_SRC), ...sources(join(REPO, 'server', 'test')), ...sources(join(REPO, 'web', 'src'))];
    expect(files.length).toBeGreaterThan(50);
    const hits: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (LEADS_CORE.test(line)) hits.push(`${relative(REPO, file)}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});

describe('the product is Medical RevOps', () => {
  it('no product copy says Lead Desk', () => {
    // History comments may name it; copy may not. The database file name lead-desk.sqlite has no space and stays.
    const files = [...sources(SERVER_SRC), ...sources(join(REPO, 'web', 'src'))];
    expect(files.length).toBeGreaterThan(50);
    const hits: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*(\/\/|\/\*|\*)/.test(line)) return;
          if (/lead desk/i.test(line)) hits.push(`${relative(REPO, file)}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});

// FD-89: tests use invented names. A real staff member's name may appear only where a test asserts it is absent, and
// as the mock Dentrix's own provider roster (ids such as prov_ashtiani, which the word boundary leaves alone).
const STAFF_NAMES = /\b(ashtiani|erika|benita)\b/i;
const NAME_CHECKS = [
  // each asserts the names are absent from what it reads; this file's own pattern is one of them
  join('server', 'src', 'no-real-estate.test.ts'),
  join('server', 'src', 'ask', 'prompt.test.ts'),
  join('web', 'src', 'features', 'help', 'articles.test.ts'),
];

function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') out.push(...testFiles(p));
    } else if (/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('tests use invented names', () => {
  it('no test names a real staff member, but to assert the name is absent or as the mock roster', () => {
    const files = [SERVER_SRC, join(REPO, 'server', 'test'), join(REPO, 'web', 'src'), join(REPO, 'tests')].flatMap((d) => testFiles(d));
    // A walk that finds nothing would pass vacuously.
    expect(files.length).toBeGreaterThan(200);
    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(REPO, file);
      if (NAME_CHECKS.includes(rel) || rel.startsWith(join('server', 'src', 'mocks') + '/')) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (STAFF_NAMES.test(line)) hits.push(`${rel}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
