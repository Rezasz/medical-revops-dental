import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { envSchema } from './env.js';
import { mockTokenKey } from './mocks/app.js';
import { mocksEnvSchema } from './mocks/env.js';
import { MOCK_MODULES } from './mocks/modules.js';

// FD-140: the deploy files (.env.example and both compose files) against the env schemas. Pure: the files are read as
// text, and each compose service is cut out by its indentation, so no YAML parser is needed.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (name: string): string => readFileSync(join(ROOT, name), 'utf8');
const PROD = 'docker-compose.prod.yml';
const LOCAL = 'docker-compose.yml';

/** The keys compose reads for itself (interpolation only); no process reads them. */
const COMPOSE_KEYS = ['CERT_RESOLVER', 'MOCKS_TUNNEL_PORT', 'PUBLIC_HOST'];

/** The two non-secret values .env.example ships, so a copy of it boots this product's install (PM consult 54). */
const SHIPPED_VALUES = { DATA_MODE: 'fictional', INSTALL_PROFILE: 'atlantic' };

/** The topology compose pins, so a wrong .env line cannot break the wiring (PM consult 53, decision 4). */
const APP_PINNED = {
  NODE_ENV: 'production',
  HOST: '0.0.0.0',
  PORT: '3000',
  DATA_DIR: '/data',
  WEB_DIST: '/app/web/dist',
  MOCKS_URL: 'http://mocks:4100',
};
const MOCKS_PINNED = {
  MOCKS_HOST: '0.0.0.0',
  MOCKS_PORT: '4100',
  MOCKS_DATA_DIR: '/mocks-data',
  MOCKS_APP_WEBHOOK_BASE: 'http://app:3000/webhooks',
};
const MOCKS_PUBLIC_URL: Record<string, string> = { [PROD]: 'http://127.0.0.1:${MOCKS_TUNNEL_PORT:-14100}', [LOCAL]: 'http://127.0.0.1:4100' };
/**
 * The production app's own URL, pinned to its required host, so no .env line can break links or name SITE_HOST's host
 * (FD-143: FD-140's review m4, PM consult 56). The local compose has no PUBLIC_HOST, and its app reads .env.
 */
const PROD_PUBLIC_URL = 'https://${PUBLIC_HOST:?PUBLIC_HOST is required}';

/**
 * The only top-level keys and services a compose file may hold. The titles read each service's own lines, so anything
 * that could hand a service settings from elsewhere (an x- block, include:, a third service) must not exist (FD-143).
 */
const TOP_LEVEL_KEYS = ['networks', 'services', 'volumes'];
const SERVICES = ['app', 'mocks'];

/** The app's Traefik routers: two hosts, each an https router and an http one that only redirects. */
const ROUTERS = {
  'medical-revops-app': 'PUBLIC_HOST',
  'medical-revops-app-http': 'PUBLIC_HOST',
  'medical-revops-site': 'SITE_HOST',
  'medical-revops-site-http': 'SITE_HOST',
};

// --- the key lists, from the schemas and MOCK_MODULES ---------------------------------------------------------------

const appKeys = Object.keys(envSchema.shape);

function mocksSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return mocksSources(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [p] : [];
  });
}

/** The module names whose MCP server reads a token: every `ctx.token('<name>')` in the mocks' source. */
function tokenModuleNames(): { names: string[]; calls: number } {
  const names = new Set<string>();
  let calls = 0;
  for (const file of mocksSources(join(ROOT, 'server/src/mocks'))) {
    const text = readFileSync(file, 'utf8');
    calls += [...text.matchAll(/\bctx\.token\(/g)].length;
    for (const m of text.matchAll(/\bctx\.token\(\s*'([^']+)'\s*\)/g)) names.add(m[1]!);
  }
  return { names: [...names].sort(), calls };
}

const moduleNames = MOCK_MODULES.map((m) => m.name);
const tokens = tokenModuleNames();
const mocksKeys = [
  ...new Set([
    ...Object.keys(mocksEnvSchema.in.shape),
    ...MOCK_MODULES.flatMap((m) => m.secrets ?? []),
    ...moduleNames.filter((n) => tokens.names.includes(n)).map(mockTokenKey),
  ]),
].sort();
const appOnlyKeys = appKeys.filter((k) => !mocksKeys.includes(k)).sort();

// --- the files as text ---------------------------------------------------------------------------------------------

const exampleLines = (): string[] => read('.env.example').split('\n');
const exampleEntries = (): [string, string][] =>
  exampleLines().flatMap((line) => {
    const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line);
    return m ? [[m[1]!, m[2]!] as [string, string]] : [];
  });
const exampleKeys = (): string[] => exampleEntries().map(([k]) => k);

const indentOf = (line: string): number => line.length - line.trimStart().length;
const isContent = (line: string): boolean => line.trim() !== '' && !line.trimStart().startsWith('#');

/** The lines under `header` (the header line excluded): every later line indented deeper, up to the next one that is not. */
function blockUnder(lines: string[], header: RegExp): string[] | null {
  const at = lines.findIndex((l) => header.test(l));
  if (at < 0) return null;
  const base = indentOf(lines[at]!);
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (isContent(line) && indentOf(line) <= base) break;
    out.push(line);
  }
  return out;
}

/** One service's block in a compose file: the lines under `  <name>:` inside `services:`. Empty when absent. */
function service(file: string, name: string): string[] {
  const services = blockUnder(read(file).split('\n'), /^services:\s*$/) ?? [];
  return blockUnder(services, new RegExp(`^  ${name}:\\s*$`)) ?? [];
}

/** A file's content lines, each with its own `file:line: text`, numbered while scanning so two equal lines stay apart. */
const numbered = (file: string): { at: string; line: string }[] =>
  read(file)
    .split('\n')
    .flatMap((line, i) => (isContent(line) ? [{ at: `${file}:${i + 1}: ${line.trim()}`, line }] : []));

/** `blockUnder` over numbered content lines: those under the first line `header` matches, up to the next as shallow. */
function numberedUnder(content: { at: string; line: string }[], header: RegExp): { at: string; line: string }[] {
  const at = content.findIndex(({ line }) => header.test(line));
  if (at < 0) return [];
  const base = indentOf(content[at]!.line);
  const rest = content.slice(at + 1);
  const end = rest.findIndex(({ line }) => indentOf(line) <= base);
  return end < 0 ? rest : rest.slice(0, end);
}

/** A service's key, e.g. `environment:` or `ports:`: its lines, or null when the service has no such key. */
const keyOf = (block: string[], key: string): string[] | null => blockUnder(block, new RegExp(`^\\s+${key}:`));

const unquote = (v: string): string => v.trim().replace(/^(['"])(.*)\1$/, '$2');

/** A service's environment, in either form (`KEY: value` or `- KEY=value`), values unquoted. */
function environment(block: string[]): Map<string, string> {
  const env = new Map<string, string>();
  for (const line of keyOf(block, 'environment') ?? []) {
    if (!isContent(line)) continue;
    const listed = /^\s*-\s*['"]?([A-Za-z0-9_]+)(?:=(.*?))?['"]?\s*$/.exec(line);
    const mapped = /^\s*['"]?([A-Za-z0-9_]+)['"]?\s*:\s*(.*)$/.exec(line);
    const m = listed ?? mapped;
    if (m) env.set(m[1]!, unquote(m[2] ?? ''));
    else env.set(`unparsed: ${line.trim()}`, '');
  }
  return env;
}

/** The list entries of a service's key (`- x`), unquoted; any other content line is kept as is, so it cannot hide. */
const entries = (lines: string[] | null): string[] =>
  (lines ?? []).filter(isContent).map((l) => {
    const m = /^\s*-\s*(.*)$/.exec(l);
    return m ? unquote(m[1]!) : `unparsed: ${l.trim()}`;
  });

/** A service's networks by name, in either form (`- name` or `name:`), first level only. */
function networksOf(block: string[]): string[] {
  const lines = (keyOf(block, 'networks') ?? []).filter(isContent);
  const top = Math.min(...lines.map(indentOf));
  return lines.filter((l) => indentOf(l) === top).map((l) => l.trim().replace(/^-\s*/, '').replace(/:.*$/, '')).sort();
}

// --- the README as text ---------------------------------------------------------------------------------------------

/**
 * The README's env table: the rows of the one table under its "## Environment" heading. A row's first cell lists the
 * keys it covers, each in backticks. `tables` counts the tables in the section, so a second one cannot hide a key.
 */
function readmeEnvTable(text: string): { keys: string[]; tables: number } {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^## Environment\s*$/.test(l));
  if (at < 0) return { keys: [], tables: 0 };
  const next = lines.findIndex((l, i) => i > at && /^## /.test(l));
  const section = lines.slice(at + 1, next < 0 ? undefined : next);
  const keys: string[] = [];
  let tables = 0;
  let inTable = false;
  for (const line of section) {
    const row = line.startsWith('|');
    if (row && !inTable) tables += 1;
    inTable = row;
    if (!row) continue;
    const firstCell = line.split('|')[1] ?? '';
    for (const m of firstCell.matchAll(/`([A-Z][A-Z0-9_]*)`/g)) keys.push(m[1]!);
  }
  return { keys, tables };
}

const missingFromTable = (readme: string, wanted: string[]): string[] => {
  const listed = readmeEnvTable(readme).keys;
  return wanted.filter((k) => !listed.includes(k));
};

/** Every `*.sqlite` file name a text mentions. */
const sqliteNames = (text: string): string[] => [...new Set([...text.matchAll(/[A-Za-z0-9_-]+\.sqlite\b/g)].map((m) => m[0]))].sort();

/** The text files under `dir`, apart from tests and migrations. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'migrations' ? [] : sourceFiles(p);
    return /\.test\.tsx?$/.test(e.name) ? [] : [p];
  });
}

describe('the deploy files follow the env schemas', () => {
  it("every app env key is in .env.example and the README's table", () => {
    expect(appKeys.length).toBeGreaterThan(30);
    const listed = exampleKeys();
    expect(appKeys.filter((k) => !listed.includes(k))).toEqual([]);

    const readme = read('README.md');
    expect(readmeEnvTable(readme).tables, 'the README has one table under its Environment heading').toBe(1);
    expect(missingFromTable(readme, appKeys), 'app keys missing from the README table').toEqual([]);
    // Nothing in the table is a key no process or compose file reads.
    const known = [...appKeys, ...mocksKeys, ...COMPOSE_KEYS];
    expect(readmeEnvTable(readme).keys.filter((k) => !known.includes(k)), 'README table keys nothing reads').toEqual([]);
    // The reader is sensitive: the same text without one key's mention gives that key.
    expect(missingFromTable(readme.replaceAll('`SESSION_SECRET`', ''), appKeys)).toEqual(['SESSION_SECRET']);
  });

  it("every mocks key is in .env.example, in the mocks service's environment, and in the README", () => {
    // Each module token read is a registered module's, and each is read by name, so the scan sees them all.
    expect(tokens.names.length, 'the scan finds the MCP mocks').toBeGreaterThan(3);
    expect(tokens.calls, 'every ctx.token call names its module literally').toBe(tokens.names.length);
    expect(tokens.names.filter((n) => !moduleNames.includes(n))).toEqual([]);
    expect(mocksKeys).toEqual(expect.arrayContaining(['MOCKS_DATA_DIR', 'MOCKS_ADMIN_TOKEN', 'MOCK_DENTRIX_TOKEN', 'MOCK_SMS_API_KEY']));

    const listed = exampleKeys();
    expect(mocksKeys.filter((k) => !listed.includes(k))).toEqual([]);
    for (const file of [PROD, LOCAL]) {
      const block = service(file, 'mocks');
      expect(block.length, `${file} has a mocks service`).toBeGreaterThan(0);
      const env = environment(block);
      expect(mocksKeys.filter((k) => !env.has(k)), `${file}: mocks keys missing from the mocks' environment`).toEqual([]);
    }

    const readme = read('README.md');
    expect(missingFromTable(readme, mocksKeys), 'mocks keys missing from the README table').toEqual([]);
    expect(missingFromTable(readme.replaceAll('`MOCK_DENTRIX_TOKEN`', ''), mocksKeys)).toEqual(['MOCK_DENTRIX_TOKEN']);
  });

  it('every .env.example key is read by the app or the mocks, apart from the three compose keys', () => {
    const keys = exampleKeys();
    expect(new Set(keys).size, 'no key is listed twice').toBe(keys.length);
    const orphans = keys.filter((k) => !appKeys.includes(k) && !mocksKeys.includes(k)).sort();
    expect(orphans).toEqual(COMPOSE_KEYS);
    // The compose keys are read by the production compose file itself.
    const prod = read(PROD);
    for (const key of COMPOSE_KEYS) expect(prod, key).toContain(`\${${key}`);
  });

  it('every value in .env.example is blank, apart from DATA_MODE and INSTALL_PROFILE', () => {
    const lines = exampleLines();
    // Every line is a comment, blank, or KEY=… — nothing else can carry a value past this test.
    expect(lines.filter((l) => isContent(l) && !/^[A-Za-z0-9_]+=/.test(l))).toEqual([]);
    const valued = Object.fromEntries(exampleEntries().filter(([, v]) => v !== ''));
    expect(valued).toEqual(SHIPPED_VALUES);
  });

  it("the mocks service's environment names no app-only key, and the mocks have no env_file", () => {
    expect(appOnlyKeys).toEqual(expect.arrayContaining(['SESSION_SECRET', 'SETTINGS_KEY', 'ADMIN_PASSWORD', 'MOCKS_URL']));
    for (const file of [PROD, LOCAL]) {
      const block = service(file, 'mocks');
      expect(block.length, `${file} has a mocks service`).toBeGreaterThan(0);
      const env = environment(block);
      expect([...env.keys()].filter((k) => appOnlyKeys.includes(k)), `${file}: app-only keys in the mocks' environment`).toEqual([]);
      expect([...env.keys()].filter((k) => !mocksKeys.includes(k)), `${file}: keys the mocks do not read`).toEqual([]);
      // A mocks key is filled from its own name only, never from an app secret: ${SESSION_SECRET} under another key.
      const borrowed = [...env].flatMap(([k, v]) =>
        [...v.matchAll(/\$\{([A-Za-z0-9_]+)/g)].map((m) => m[1]!).filter((ref) => ref !== k && ref !== 'MOCKS_TUNNEL_PORT').map((ref) => `${k} <- ${ref}`),
      );
      expect(borrowed, `${file}: mocks values interpolated from another key`).toEqual([]);
      expect(keyOf(block, 'env_file'), `${file}: the mocks have no env_file`).toBeNull();
    }
  });

  it('compose: the mocks have no labels and no non-loopback port; the app publishes no port', () => {
    for (const file of [PROD, LOCAL]) {
      const mocks = service(file, 'mocks');
      expect(mocks.length, `${file} has a mocks service`).toBeGreaterThan(0);
      expect(keyOf(mocks, 'labels'), `${file}: the mocks have no labels`).toBeNull();
      expect(keyOf(mocks, 'network_mode'), `${file}: the mocks keep compose's networks`).toBeNull();
      const ports = entries(keyOf(mocks, 'ports'));
      expect(ports.length, `${file}: the mocks publish one port`).toBe(1);
      expect(ports.filter((p) => !p.startsWith('127.0.0.1:')), `${file}: mocks ports off loopback`).toEqual([]);
    }

    const prodApp = service(PROD, 'app');
    expect(prodApp.length, `${PROD} has an app service`).toBeGreaterThan(0);
    expect(keyOf(prodApp, 'ports'), 'the production app publishes no port: Traefik is the one way in').toBeNull();
    expect(keyOf(prodApp, 'network_mode')).toBeNull();
    const localApp = service(LOCAL, 'app');
    expect(localApp.length, `${LOCAL} has an app service`).toBeGreaterThan(0);
    expect(entries(keyOf(localApp, 'ports')).filter((p) => !p.startsWith('127.0.0.1:')), 'local app ports off loopback').toEqual([]);

    // The mocks never join Traefik's network. revops-internal is internal; the tunnel network, which exists only because
    // Docker publishes no port for a container on internal networks alone, holds the mocks only and has no NAT.
    expect(networksOf(service(PROD, 'mocks'))).toEqual(['revops-internal', 'revops-tunnel']);
    expect(networksOf(prodApp)).toEqual(['dokploy-network', 'revops-internal']);
    const networks = blockUnder(read(PROD).split('\n'), /^networks:\s*$/) ?? [];
    expect((blockUnder(networks, /^  revops-internal:\s*$/) ?? []).map((l) => l.trim())).toContain('internal: true');
    expect((blockUnder(networks, /^  revops-tunnel:\s*$/) ?? []).map((l) => l.trim())).toContain("com.docker.network.bridge.enable_ip_masquerade: 'false'");
  });

  it('the image runs as node on the tested Node, and its build context leaves out secrets and workspace state', () => {
    const lines = read('Dockerfile').split('\n').map((l) => l.trimEnd());
    const froms = lines.filter((l) => /^FROM\s/i.test(l));
    expect(froms).toEqual(['FROM node:24.22.0-bookworm-slim AS build', 'FROM node:24.22.0-bookworm-slim']);
    // In the runtime stage, the data folders are made node's before the last USER line drops root.
    const runtime = lines.slice(lines.lastIndexOf(froms[1]!));
    const users = runtime.filter((l) => /^USER\s/i.test(l));
    expect(users.at(-1), 'the last USER line').toBe('USER node');
    const chown = runtime.indexOf('RUN mkdir -p /data /mocks-data && chown node:node /data /mocks-data');
    expect(chown, 'the runtime stage makes /data and /mocks-data node\'s').toBeGreaterThan(-1);
    expect(chown, 'before the last USER line').toBeLessThan(runtime.lastIndexOf(users.at(-1)!));
    expect(lines.filter((l) => /^VOLUME\b/i.test(l)), 'no VOLUME line: compose mounts named volumes').toEqual([]);

    const ignored = read('.dockerignore').split('\n').map((l) => l.trim());
    for (const rule of ['**/.env*', '!.env.example', '.git', '.agents', '.claude', '**/data', '**/*.sqlite*']) {
      expect(ignored.filter((l) => l === rule).length, `.dockerignore: ${rule}`).toBe(1);
    }
    // A negation re-includes only what an earlier rule left out, so the example's line comes after the .env rule.
    expect(ignored.indexOf('!.env.example'), '!.env.example after **/.env*').toBeGreaterThan(ignored.indexOf('**/.env*'));
  });

  it('compose: both host routers require their host, and the topology is pinned', () => {
    const app = service(PROD, 'app');
    const labels = entries(keyOf(app, 'labels'));
    const label = (key: string): string | undefined => labels.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
    for (const [router, host] of Object.entries(ROUTERS)) {
      expect(label(`traefik.http.routers.${router}.rule`), router).toBe(`Host(\`\${${host}:?${host} is required}\`)`);
      if (router.endsWith('-http')) {
        expect(label(`traefik.http.routers.${router}.entrypoints`), router).toBe('web');
        expect(label(`traefik.http.routers.${router}.middlewares`), router).toBe('medical-revops-https');
      } else {
        expect(label(`traefik.http.routers.${router}.entrypoints`), router).toBe('websecure');
        expect(label(`traefik.http.routers.${router}.tls`), router).toBe('true');
        expect(label(`traefik.http.routers.${router}.tls.certresolver`), router).toBe('${CERT_RESOLVER:-letsencrypt}');
      }
    }
    // No other router or middleware, and every Host() rule fails at `docker compose config` when its host is missing.
    const named = (kind: string): string[] => [...new Set(labels.flatMap((l) => new RegExp(`^traefik\\.http\\.${kind}\\.([^.=]+)\\.`).exec(l)?.[1] ?? []))].sort();
    expect(named('routers')).toEqual(Object.keys(ROUTERS).sort());
    expect(named('middlewares')).toEqual(['medical-revops-https']);
    expect(label('traefik.http.middlewares.medical-revops-https.redirectscheme.scheme')).toBe('https');
    expect(labels.filter((l) => l.includes('Host(') && !/Host\(`\$\{(PUBLIC_HOST|SITE_HOST):\?/.test(l))).toEqual([]);
    expect(label('traefik.docker.network')).toBe('dokploy-network');

    for (const file of [PROD, LOCAL]) {
      const appEnv = environment(service(file, 'app'));
      for (const [key, value] of Object.entries(APP_PINNED)) expect(appEnv.get(key), `${file}: app ${key}`).toBe(value);
      expect(keyOf(service(file, 'app'), 'env_file'), `${file}: the app reads the one .env`).not.toBeNull();
      const mocksEnv = environment(service(file, 'mocks'));
      for (const [key, value] of Object.entries(MOCKS_PINNED)) expect(mocksEnv.get(key), `${file}: mocks ${key}`).toBe(value);
      expect(mocksEnv.get('MOCKS_PUBLIC_URL'), `${file}: mocks MOCKS_PUBLIC_URL`).toBe(MOCKS_PUBLIC_URL[file]);
      expect(service(file, 'mocks').join('\n'), `${file}: the mocks' command`).toMatch(/^\s+command: \["node", "server\/dist\/mocks\/main\.js"\]$/m);
    }
    const prodVolumes = (file: string, name: string): string[] => entries(keyOf(service(file, name), 'volumes'));
    expect(prodVolumes(PROD, 'app')).toEqual(['medical-revops-data:/data']);
    expect(prodVolumes(PROD, 'mocks')).toEqual(['medical-revops-mocks:/mocks-data']);
  });

  it("compose: the production app's PUBLIC_URL is pinned to https:// and its required PUBLIC_HOST", () => {
    // Left: the app's environment as the compose file under test writes it. Right: the literal above.
    const prodApp = service(PROD, 'app');
    expect(prodApp.length, `${PROD} has an app service`).toBeGreaterThan(0);
    expect(environment(prodApp).get('PUBLIC_URL'), `${PROD}: app PUBLIC_URL`).toBe(PROD_PUBLIC_URL);
    // The pin wins over env_file; every other app key still comes from the one .env.
    expect(prodApp.filter(isContent).map((l) => l.trim()), `${PROD}: the app reads the one .env`).toContain('env_file: .env');

    const localApp = service(LOCAL, 'app');
    expect(localApp.length, `${LOCAL} has an app service`).toBeGreaterThan(0);
    expect(environment(localApp).has('PUBLIC_URL'), `${LOCAL}: the local app reads PUBLIC_URL from .env`).toBe(false);
    expect(localApp.filter(isContent).map((l) => l.trim()), `${LOCAL}: the app reads the one .env`).toContain('env_file: .env');
  });

  it('compose: no merge key, extends: or x- block, and no service but app and mocks', () => {
    // Left: the compose file's own content lines, numbered. Right: the literals above. Each refusal names file:line.
    for (const file of [PROD, LOCAL]) {
      const content = numbered(file);
      expect(content.length, `${file} has content`).toBeGreaterThan(10);

      // An allowlist: each top-level line is a bare `key:` from the three, so x- blocks, include:, name:, anchors and
      // flow forms all fail here. A refusal names its line; a duplicate names the second one.
      const topLevel = content
        .filter(({ line }) => indentOf(line) === 0)
        .map(({ at, line }) => ({ at, key: /^([a-z]+):\s*$/.exec(line)?.[1] }));
      const refusedKeys = topLevel.filter(({ key }) => key === undefined || !TOP_LEVEL_KEYS.includes(key));
      expect(refusedKeys.map(({ at }) => at), `${file}: top-level keys`).toEqual([]);
      const keysTwice = topLevel.filter(({ key }, i) => topLevel.findIndex((t) => t.key === key) !== i);
      expect(keysTwice.map(({ at }) => at), `${file}: no top-level key twice`).toEqual([]);

      // The services, by the first level of the services block: `  app:` and `  mocks:`, each once, nothing else.
      const services = numberedUnder(content, /^services:\s*$/);
      const top = Math.min(...services.map(({ line }) => indentOf(line)));
      const named = services
        .filter(({ line }) => indentOf(line) === top)
        .map(({ at, line }) => ({ at, name: /^\s+([a-z]+):\s*$/.exec(line)?.[1] }));
      const refusedNames = named.filter(({ name }) => name === undefined || !SERVICES.includes(name));
      expect(refusedNames.map(({ at }) => at), `${file}: the services`).toEqual([]);
      const namesTwice = named.filter(({ name }, i) => named.findIndex((s) => s.name === name) !== i);
      expect(namesTwice.map(({ at }) => at), `${file}: no service twice`).toEqual([]);
      expect(named.map(({ name }) => name).sort(), `${file}: both services`).toEqual(SERVICES);

      // A merge key or extends: anywhere, in any spelling a line can carry: plain, quoted, explicit (`? <<`) or flow.
      // An escape or a line fold could spell either name without writing it: the next title refuses every backslash.
      expect(content.filter(({ line }) => line.includes('<<')).map(({ at }) => at), `${file}: YAML merge keys`).toEqual([]);
      expect(content.filter(({ line }) => /\bextends\b/.test(line)).map(({ at }) => at), `${file}: extends`).toEqual([]);
    }
  });

  it('compose: every line is spelled as the titles read it: service keys as bare names, and no anchor, backslash or bare $NAME', () => {
    // Left: the compose file's own content lines, numbered while scanning. Right: the one key spelling `keyOf` reads,
    // and empty lists, written here. Each form below is one compose reads and the titles do not, so an app secret
    // could reach the mocks with every other title green (FD-143's review B1 and m1-m3, PM consult 56).
    for (const file of [PROD, LOCAL]) {
      const content = numbered(file);
      expect(content.length, `${file} has content`).toBeGreaterThan(10);

      // `keyOf` reads `    name:` only. A quoted key ("env_file":), a space before the colon (env_file :) or an
      // explicit `? env_file` is the same key to compose, and title 5 would not see the mocks' env_file.
      const services = numberedUnder(content, /^services:\s*$/);
      for (const name of SERVICES) {
        const block = numberedUnder(services, new RegExp(`^  ${name}:\\s*$`));
        expect(block.length, `${file} has a ${name} service`).toBeGreaterThan(0);
        const top = Math.min(...block.map(({ line }) => indentOf(line)));
        const odd = block.filter(({ line }) => indentOf(line) === top && !/^\s+[a-z_]+:(\s|$)/.test(line)).map(({ at }) => at);
        expect(odd, `${file}: ${name}: service keys not written as a bare name and a colon`).toEqual([]);
      }

      // An anchor lets a later *alias copy a value, an app secret into a mocks key, that title 5's ${…} scan never
      // sees. An alias needs its anchor to parse, so no anchor means no alias. `&&` and a URL's `?a=1&b=2` are not one.
      expect(content.filter(({ line }) => /(^|[\s[{,:-])&[^\s&]/.test(line)).map(({ at }) => at), `${file}: YAML anchors`).toEqual([]);
      // An escape (\x65) or a trailing backslash that folds a double-quoted key can spell any key without writing it.
      expect(content.filter(({ line }) => line.includes('\\')).map(({ at }) => at), `${file}: backslashes`).toEqual([]);
      // Compose reads $NAME as ${NAME}, and title 5 reads only the braced form.
      expect(content.filter(({ line }) => /\$[A-Za-z_]/.test(line)).map(({ at }) => at), `${file}: unbraced interpolation`).toEqual([]);
    }
  });

  it("the database file name in the README is main.ts's", () => {
    // main.ts opens the app's one database under DATA_DIR; the name stays lead-desk.sqlite so an existing data folder is found.
    const names = [...read('server/src/main.ts').matchAll(/['"`]([A-Za-z0-9_-]+\.sqlite)['"`]/g)].map((m) => m[1]!);
    expect(names, 'main.ts names exactly one database file').toHaveLength(1);
    const name = names[0]!;
    // The mocks' own disposable file is the only other name the README may give.
    const problems = (readme: string): string[] => [
      ...sqliteNames(readme).filter((n) => n !== 'mocks.sqlite' && n !== name).map((n) => `names ${n}`),
      ...(readme.includes(`\`${name}\``) ? [] : [`never names ${name}`]),
    ];
    const readme = read('README.md');
    expect(problems(readme)).toEqual([]);
    // The check is sensitive: a README that calls the file something else, or never names it, is a problem.
    expect(problems(readme.replaceAll(name, 'prima.sqlite'))).toEqual(['names prima.sqlite', `never names ${name}`]);
    expect(problems(readme.replaceAll(name, ''))).toEqual([`never names ${name}`]);
  });

  it("no 'Lead Desk' or 'Prima' string in server/src outside tests and migrations", () => {
    const pattern = /lead desk|\bprima\b/i;
    const hits = sourceFiles(join(ROOT, 'server/src')).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (pattern.test(line) ? [`${file.slice(ROOT.length)}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
