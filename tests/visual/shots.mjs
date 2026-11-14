#!/usr/bin/env node
// The visual sweep (plan FD-86): drives a Chrome through the DevTools protocol, opens every SCREENS entry in light, dark
// and (on three screens) the system's dark preference at 1440, 834 and 390 px, saves a PNG of each, runs sweep.js in the
// page, and prints and writes a results table. Run by hand, never by `pnpm -r test`.
//
//   node visual/shots.mjs --base http://127.0.0.1:3986 --out /abs/path/screens/p1 [--scratch /abs/dir]
//        [--only today,/inbox] [--themes light,dark] [--widths 1440,390] [--checklist /abs/checklist.md] [--marks marks.json]
//        [--append extra.md] [--list]
//   node visual/shots.mjs --rewrite /abs/screens/dir --checklist /abs/checklist.md [--marks marks.json] [--append extra.md]
//   node visual/shots.mjs --compare /abs/dirA /abs/dirB          the differing pixels of each PNG pair, and their box
//
// Environment: SHOTS_ADMIN_EMAIL, SHOTS_STAFF_EMAIL and SHOTS_PASSWORD (invented staff, never the owner), and CHROME_PATH
// (else the macOS and Linux default paths). It never prints a credential, a cookie, or any text of a page: only paths,
// counts, ratios and selectors made of tag names, ids and classes.
//
// No dependency: Node's own WebSocket, fetch and zlib. It speaks the protocol itself.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const HERE = new URL('.', import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const die = (line) => {
  console.error(`shots: ${line}`);
  process.exit(1);
};

// ───────── arguments ─────────
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    if (a === '--list' || a === '--help') args[a.slice(2)] = true;
    else if (a === '--compare') {
      args.compare = [argv[++i], argv[++i]];
    } else if (a.startsWith('--')) args[a.slice(2)] = argv[++i];
    else args._.push(a);
  }
  return args;
}

// ───────── PNG: just enough to compare two screenshots, with zlib ─────────
function decodePng(buf) {
  if (buf.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('not a png');
  let offset = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  const data = [];
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const chunk = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      depth = chunk[8];
      colorType = chunk[9];
      if (chunk[12] !== 0) throw new Error('interlaced png');
    } else if (type === 'IDAT') data.push(chunk);
    offset += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (depth !== 8 || channels === undefined) throw new Error('unsupported png');
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = (line[x] + add) & 255;
    }
  }
  return { width, height, channels, pixels };
}

/** The count of differing pixels of two PNG files, and the box that holds them. */
function pngDiff(fileA, fileB) {
  const a = decodePng(readFileSync(fileA));
  const b = decodePng(readFileSync(fileB));
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) return { sizeDiffers: true, a: `${a.width}x${a.height}`, b: `${b.width}x${b.height}` };
  let count = 0;
  let box = null;
  let maxDelta = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const at = (y * a.width + x) * a.channels;
      let same = true;
      for (let c = 0; c < a.channels; c++) {
        const delta = Math.abs(a.pixels[at + c] - b.pixels[at + c]);
        if (delta !== 0) same = false;
        maxDelta = Math.max(maxDelta, delta);
      }
      if (same) continue;
      count += 1;
      box = box === null ? { x0: x, y0: y, x1: x, y1: y } : { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) };
    }
  }
  return { sizeDiffers: false, count, box, maxDelta };
}

function compareDirs(dirA, dirB) {
  for (const dir of [dirA, dirB]) if (!dir || !isAbsolute(dir) || !existsSync(dir)) die(`--compare takes two absolute folders that exist, got ${dir}`);
  const list = (dir) => new Set(readdirSync(dir).filter((f) => f.endsWith('.png')));
  const a = list(dirA);
  const b = list(dirB);
  let same = 0;
  let differ = 0;
  for (const name of [...a].sort()) {
    if (!b.has(name)) {
      console.log(`${name}  only in A`);
      continue;
    }
    const d = pngDiff(join(dirA, name), join(dirB, name));
    if (d.sizeDiffers) {
      differ += 1;
      console.log(`${name}  size ${d.a} vs ${d.b}`);
    } else if (d.count === 0) same += 1;
    else {
      differ += 1;
      console.log(`${name}  ${d.count} px differ (largest step ${d.maxDelta} of 255), box x ${d.box.x0}-${d.box.x1} y ${d.box.y0}-${d.box.y1}`);
    }
  }
  for (const name of [...b].sort()) if (!a.has(name)) console.log(`${name}  only in B`);
  console.log(`compared ${a.size} and ${b.size} files: ${same} identical, ${differ} differ`);
}

// ───────── the browser ─────────
function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) die('no Chrome found: set CHROME_PATH to a Chrome or Chromium binary');
  return found;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else for (const fn of this.listeners) fn(msg);
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

async function launch(scratch) {
  const profile = mkdtempSync(join(scratch, 'chrome-profile-'));
  const flags = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions'];
  if (process.env.SHOTS_NO_SANDBOX === '1') flags.push('--no-sandbox');
  const child = spawn(findChrome(), flags, { stdio: 'ignore' });
  let exited = false;
  child.on('exit', () => (exited = true));
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) {
    if (exited) die('Chrome exited at start-up (SHOTS_NO_SANDBOX=1 if it needs the sandbox off)');
    await sleep(100);
  }
  if (!existsSync(portFile)) die('Chrome did not open its debugging port');
  const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('the debugging socket did not open')), { once: true });
  });
  const cdp = new Cdp(ws);
  const close = async () => {
    try {
      ws.close();
    } catch {
      // already closed
    }
    child.kill('SIGKILL');
    await sleep(200);
    rmSync(profile, { recursive: true, force: true });
  };
  return { cdp, close };
}

// ───────── one signed-in browser context per role ─────────
async function signIn(base, email) {
  const res = await fetch(`${base}/api/auth/staff/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: process.env.SHOTS_PASSWORD }) });
  if (res.status !== 200) die(`sign-in answered ${res.status} (is the rig seeded, and are SHOTS_* set?)`);
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).find((c) => c.includes('='));
  if (!cookie) die('sign-in set no session cookie');
  return cookie;
}

async function openContext(cdp, base, role) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  let cookie = null;
  if (role !== 'none') {
    cookie = await signIn(base, role === 'admin' ? process.env.SHOTS_ADMIN_EMAIL : process.env.SHOTS_STAFF_EMAIL);
    const [name, ...rest] = cookie.split('=');
    await send('Network.enable');
    await send('Network.setCookie', { name, value: rest.join('='), url: base, path: '/' });
  }
  for (const domain of ['Page', 'Network', 'Runtime', 'Log']) await send(`${domain}.enable`);
  const api = {
    async get(path) {
      const res = await fetch(`${base}${path}`, { headers: cookie ? { cookie } : {} });
      return res.ok ? res.json() : null;
    },
  };
  const ctx = { role, send, api, sessionId, inflight: new Map(), lastActivity: Date.now(), console: [], events: [], onceLoad: null };
  cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    const p = msg.params ?? {};
    if (msg.method === 'Network.requestWillBeSent') {
      if (p.type === 'EventSource' || p.type === 'WebSocket') return;
      ctx.inflight.set(p.requestId, safePath(p.request?.url ?? ''));
      ctx.lastActivity = Date.now();
    } else if (msg.method === 'Network.loadingFinished' || msg.method === 'Network.loadingFailed' || msg.method === 'Network.requestServedFromCache') {
      ctx.inflight.delete(p.requestId);
      ctx.lastActivity = Date.now();
    } else if (msg.method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'warning' || p.type === 'assert')) {
      // The words stay out: the type, and the error class when the first argument is an Error.
      ctx.console.push({ kind: `console.${p.type}`, errorClass: p.args?.[0]?.className ?? null });
    } else if (msg.method === 'Runtime.exceptionThrown') {
      ctx.console.push({ kind: 'exception', errorClass: p.exceptionDetails?.exception?.className ?? null });
    } else if (msg.method === 'Log.entryAdded' && (p.entry.level === 'error' || p.entry.level === 'warning')) {
      // Only the browser's own resource-failure sentence is kept, with the path's digits masked; any other text is dropped.
      const status = /^Failed to load resource: the server responded with a status of (\d{3})/.exec(p.entry.text ?? '');
      const path = p.entry.url ? safePath(p.entry.url) : null;
      ctx.console.push({ kind: `log.${p.entry.level}`, source: p.entry.source, status: status ? status[1] : null, path });
    } else if (msg.method === 'Page.loadEventFired' || msg.method === 'Page.domContentEventFired') ctx.events.push(msg.method);
    else if (msg.method === 'Fetch.requestPaused') handlePaused(ctx, p);
  });
  return ctx;
}

function safePath(url) {
  try {
    return new URL(url).pathname.replace(/\d+/g, ':n');
  } catch {
    return null;
  }
}

function handlePaused(ctx, p) {
  const path = (() => {
    try {
      return new URL(p.request.url).pathname;
    } catch {
      return '';
    }
  })();
  // A `stub` answers one method and path with a fixed status and JSON body (an invented reset, a 503 `resetting`).
  const stub = ctx.stubs?.find((st) => path === st.path && (st.method ?? 'GET') === p.request.method);
  if (stub) {
    ctx.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: stub.status ?? 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(stub.body ?? {})).toString('base64') }).catch(() => {});
    return;
  }
  const hit = ctx.failPaths?.some((f) => path === f || path.startsWith(`${f}/`) || path.startsWith(f));
  const reply = hit
    ? ctx.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 500, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from('{"error":"internal"}').toString('base64') })
    : ctx.send('Fetch.continueRequest', { requestId: p.requestId });
  reply.catch(() => {});
}

// ───────── a capture ─────────
const HEIGHT = { 1440: 900, 834: 1112, 390: 844 };

const slugOf = (entry) => {
  const base = entry.name ?? (entry.pattern === '/' ? 'root' : entry.pattern.slice(1).replace(/:/g, '').replace(/\//g, '-'));
  return `${base}${entry.role === 'staff' ? '.staff' : ''}${entry.state ? `~${entry.state}` : ''}`;
};

async function waitFor(ctx, predicate, ms, step = 50) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await predicate()) return true;
    await sleep(step);
  }
  return false;
}

const evaluate = async (ctx, expression) => {
  const r = await ctx.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`evaluate threw ${r.exceptionDetails.exception?.className ?? 'an error'}`);
  return r.result.value;
};

/** No request in flight for 500 ms, capped at 15 s. Returns false, or the paths still in flight when the cap was hit. */
async function networkIdle(ctx) {
  const start = Date.now();
  while (Date.now() - start < 15_000) {
    if (ctx.inflight.size === 0 && Date.now() - ctx.lastActivity >= 500) return false;
    await sleep(50);
  }
  return [...new Set(ctx.inflight.values())].join(',') || 'still active';
}

async function loaded(ctx, event = 'Page.loadEventFired') {
  const ok = await waitFor(ctx, () => ctx.events.includes(event), 30_000, 25);
  if (!ok) throw new Error(`${event} did not fire`);
}

async function runStep(ctx, step, notes) {
  if (step.wait !== undefined) return sleep(step.wait);
  if (step.waitFor !== undefined) {
    const ok = await waitFor(ctx, () => evaluate(ctx, `document.querySelector(${JSON.stringify(step.waitFor)}) !== null`), 8000);
    if (!ok) notes.push(`waitFor ${step.waitFor} timed out`);
    return;
  }
  if (step.shotNow !== undefined) {
    // A frame at this moment, for an animation (the count-up): the shot's name plus the tag, beside the end-of-steps one.
    const shot = await ctx.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(ctx.shotDir, `${ctx.shotName}.${step.shotNow}.png`), Buffer.from(shot.data, 'base64'));
    return;
  }
  if (step.scroll !== undefined) {
    const ok = await evaluate(ctx, `(() => { const el = document.querySelector(${JSON.stringify(step.scroll)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); return true; })()`);
    if (!ok) notes.push(`scroll ${step.scroll} found nothing`);
    return;
  }
  if (step.click !== undefined) {
    const ok = await evaluate(
      ctx,
      `(() => { const all = [...document.querySelectorAll(${JSON.stringify(step.click)})]; const el = ${step.text === undefined ? 'all[0]' : `all.find((e) => (e.textContent || '').includes(${JSON.stringify(step.text)}))`}; if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`,
    );
    if (!ok) notes.push(`click ${step.click} found nothing`);
    return;
  }
  if (step.measure !== undefined) {
    // Numbers only, in px, into the row's notes: the bottom of the last match, the top of the first, a height.
    const m = step.measure;
    const out = await evaluate(
      ctx,
      `(() => { const q = (s) => [...document.querySelectorAll(s)]; const r = {}; ` +
        `${m.bottomOfLast ? `const a = q(${JSON.stringify(m.bottomOfLast)}).at(-1); r.bottomOfLast = a ? Math.round(a.getBoundingClientRect().bottom * 10) / 10 : null;` : ''} ` +
        `${m.topOf ? `const b = q(${JSON.stringify(m.topOf)})[0]; r.topOf = b ? Math.round(b.getBoundingClientRect().top * 10) / 10 : null;` : ''} ` +
        `${m.heightOf ? `const c = q(${JSON.stringify(m.heightOf)})[0]; r.heightOf = c ? Math.round(c.getBoundingClientRect().height * 10) / 10 : null;` : ''} return r; })()`,
    );
    notes.push(`measure ${m.bottomOfLast ? `bottom(${m.bottomOfLast})=${out.bottomOfLast}` : ''}${m.topOf ? ` top(${m.topOf})=${out.topOf}` : ''}${m.heightOf ? ` height(${m.heightOf})=${out.heightOf}` : ''}`.trimEnd());
    return;
  }
  if (step.setValue !== undefined) {
    // A date input takes no typed text: set it the way React hears it, with the native setter and an input event.
    const ok = await evaluate(ctx, `(() => { const el = [...document.querySelectorAll(${JSON.stringify(step.setValue.sel)})][${step.setValue.nth ?? 0}]; if (!el) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(step.setValue.value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    if (!ok) notes.push(`setValue ${step.setValue.sel} found nothing`);
    return;
  }
  if (step.focusEach !== undefined) {
    // Each link in turn, from the top of the scroll, as a tab press would reach it: how far its bottom lies below the
    // card's top (a number over 0 means the card covers it). Reports the last link's, the worst's, and how many are covered.
    const { links, card } = step.focusEach;
    const out = await evaluate(
      ctx,
      `(async () => { const wait = (ms) => new Promise((done) => setTimeout(done, ms)); const all = [...document.querySelectorAll(${JSON.stringify(links)})]; const cardEl = document.querySelector(${JSON.stringify(card)}); if (!cardEl || all.length === 0) return null; ` +
        `let top = 0; let max = 0; let worst = -1e9; let at = -1; let covered = 0; let last = 0; let i = 0; for (const el of all) { const box = el.closest('.sidebar'); box.scrollTop = 0; await wait(60); el.focus(); await wait(250); const d = el.getBoundingClientRect().bottom - cardEl.getBoundingClientRect().top; if (d > worst) { worst = d; at = i; top = box.scrollTop; max = box.scrollHeight - box.clientHeight; } if (d > 0.5) covered += 1; last = d; i += 1; } ` +
        `const r = (n) => Math.round(n * 10) / 10; return { count: all.length, last: r(last), worst: r(worst), at, covered, top: r(top), max: r(max) }; })()`,
    );
    notes.push(out === null ? `focusEach ${links} found nothing` : `focusEach ${out.count} links: last link bottom minus card top ${out.last}; worst ${out.worst} (link ${out.at + 1}, scrolled ${out.top} of ${out.max}); covered ${out.covered}`);
    return;
  }
  if (step.key !== undefined) {
    const code = `Key${step.key.toUpperCase()}`;
    const base = { key: step.key, code, windowsVirtualKeyCode: step.key.toUpperCase().charCodeAt(0), modifiers: step.meta ? 4 : 0 };
    await ctx.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await ctx.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    return;
  }
  if (step.type !== undefined) {
    const ok = await evaluate(ctx, `(() => { const el = document.querySelector(${JSON.stringify(step.type.sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); if (typeof el.select === 'function') el.select(); return true; })()`);
    if (!ok) {
      notes.push(`type ${step.type.sel} found nothing`);
      return;
    }
    await ctx.send('Input.insertText', { text: step.type.text });
    return;
  }
  // `fail` is applied before the page loads, not here.
}

async function capture(ctx, entry, path, theme, width, outDir, sweepSource) {
  const slug = slugOf(entry);
  const name = `${slug}.${theme}.${width}`;
  const notes = [];
  const send = ctx.send;
  ctx.console = [];
  ctx.events = [];
  ctx.inflight.clear();
  ctx.failPaths = (entry.steps ?? []).filter((s) => s.fail !== undefined).map((s) => s.fail);
  ctx.stubs = (entry.steps ?? []).filter((s) => s.stub !== undefined).map((s) => s.stub);
  ctx.shotName = name;
  ctx.shotDir = outDir;
  const mobile = width === 390;
  const height = entry.height ?? HEIGHT[width];
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile, screenWidth: width, screenHeight: height });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await send('Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-reduced-motion', value: entry.motion ? 'no-preference' : 'reduce' }, { name: 'prefers-color-scheme', value: theme === 'system' ? 'dark' : 'light' }] });
  const stored = theme === 'system' ? "localStorage.removeItem('revops.theme')" : `localStorage.setItem('revops.theme', ${JSON.stringify(theme)})`;
  const early = `(() => { try { ${stored}; } catch (e) {} document.addEventListener('DOMContentLoaded', () => { window.__themeAtDCL = document.documentElement.dataset.theme || ''; }, { once: true }); })()`;
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: early });
  if (ctx.failPaths.length > 0 || ctx.stubs.length > 0) await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  try {
    // The last capture's reload leaves requests that never report an end; a blank page first lets them go, and the
    // in-flight set starts empty for this page (F86-12: 38 of 379 captures ran to the 15 s cap without it).
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    ctx.inflight.clear();
    ctx.events = [];
    await send('Page.navigate', { url: `${ctx.base}${path}` });
    await loaded(ctx);
    const capped = [await networkIdle(ctx)];
    await evaluate(ctx, 'document.fonts.ready.then(() => true)');
    for (const step of (entry.steps ?? []).filter((s) => s.fail === undefined && s.stub === undefined)) {
      await runStep(ctx, step, notes);
      await sleep(80);
    }
    if ((entry.steps ?? []).some((s) => s.fail === undefined && s.stub === undefined)) capped.push(await networkIdle(ctx));
    await sleep(150);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outDir, `${name}.png`), Buffer.from(shot.data, 'base64'));
    const effective = theme === 'system' ? 'dark' : theme;
    const sweep = await evaluate(ctx, `(${sweepSource})(${JSON.stringify({ theme: effective, width })})`);
    const consoleNow = ctx.console.slice();
    // Check 7: after a reload, the page's own early script has set data-theme by DOMContentLoaded.
    ctx.events = [];
    await send('Page.reload');
    await loaded(ctx, 'Page.domContentEventFired');
    await sleep(100);
    const atDcl = await evaluate(ctx, 'window.__themeAtDCL === undefined ? null : window.__themeAtDCL');
    const want = theme === 'system' ? '' : theme;
    return { name, slug, role: entry.role, theme, width, pattern: entry.pattern, state: entry.state ?? null, capped: capped.find(Boolean) ?? false, notes, sweep, console: consoleNow, check7: atDcl === want ? 'ok' : `stored ${want || '(none)'}, DOMContentLoaded read ${atDcl === null ? 'nothing' : atDcl || '(none)'}`, expectedFailures: [...ctx.failPaths, ...ctx.stubs.filter((st) => (st.status ?? 200) >= 400).map((st) => st.path)] };
  } finally {
    if (ctx.failPaths.length > 0 || ctx.stubs.length > 0) await send('Fetch.disable').catch(() => {});
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
  }
}

// ───────── the table ─────────
const BOUND = { overflow: 0, text: '4.5 (3 large)', target: '44x44 at 390' };

function rowCells(r) {
  const s = r.sweep;
  const low = s.lowContrast.length ? Math.min(...s.lowContrast.map((x) => x.ratio)) : null;
  const small = s.smallTargets.length ? s.smallTargets.reduce((m, t) => (t.w * t.h < m.w * m.h ? t : m)) : null;
  const unexpected = r.console.filter((c) => !((c.status === '500' || c.status === '503') && r.expectedFailures.some((f) => c.path?.startsWith(f.replace(/\d+/g, ':n')))));
  return {
    shot: `${r.name}`,
    c1: `${s.overflowX}`,
    c2: `${s.lowContrastCount}/${s.checked.text}${low === null ? '' : ` worst ${low}`}`,
    c4: r.width === 390 ? `${s.smallTargetCount}/${s.checked.targets}${small ? ` smallest ${small.w}x${small.h}` : ''}` : 'n/a',
    c5: `${s.lightIslandCount}`,
    c7: r.check7,
    c8: `${s.truncatedCount}`,
    c9: `${s.literalPaintCount}`,
    ground: `${s.unknownGround}`,
    idle: r.capped ? `CAPPED (${r.capped})` : 'ok',
    console: `${unexpected.length}`,
    notes: r.notes.join('; '),
  };
}

function table(rows) {
  const cols = ['shot', 'c1', 'c2', 'c4', 'c5', 'c7', 'c8', 'c9', 'ground', 'idle', 'console', 'notes'];
  const head = '| shot | 1 overflow | 2 low/checked | 4 targets (390) | 5 islands | 7 reload | 8 truncated | 9 literal | unknown ground | idle | console | notes |';
  const body = rows.map((r) => `| ${cols.map((c) => String(rowCells(r)[c]).replace(/\|/g, '/')).join(' | ')} |`);
  return [head, `|${' --- |'.repeat(cols.length)}`, ...body].join('\n');
}

function checklist(rows, system, marks, append, base) {
  const lines = [
    '# FD-86 checklist: one row per screen x theme x width',
    '',
    `Written by \`node visual/shots.mjs --checklist\` from ${rows.length} captures of ${base}. Bounds: 1 \`scrollWidth - innerWidth\` = 0; 2 text >= 4.5:1 (3:1 at 24 px, or 18.66 px bold);`,
    '3 non-text >= 3:1 (computed from the tokens, below); 4 targets >= 44x44 at 390; 5 no light island in dark (or dark in light); 6 system-dark = dark, pixel for pixel;',
    '7 `data-theme` set at DOMContentLoaded after a reload; 8 no truncation without an ellipsis and a `title`; 9 chart marks from tokens.',
    'Cells for 2 and 4 read `failing/checked`. Cells for 5, 8 and 9 are by eye: `looked`, `sweep-only` (not opened, nothing flagged), `flagged n` (the sweep flagged n and no one has opened it), or a finding id.',
    '',
    '| shot | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const eye = (r, n, count) => marks[r.name]?.[n] ?? (count > 0 ? `flagged ${count}` : 'sweep-only');
  const six = (r) => (r.theme === 'light' ? '-' : system.find((x) => x.name === r.name.replace(/\.(dark|system)\./, '.system.'))?.verdict ?? '-');
  for (const r of rows) {
    const c = rowCells(r);
    const s = r.sweep;
    lines.push(`| ${c.shot} | ${c.c1} | ${c.c2} | tokens | ${c.c4} | ${eye(r, 5, s.lightIslandCount)} | ${six(r)} | ${c.c7} | ${eye(r, 8, s.truncatedCount)} | ${eye(r, 9, s.literalPaintCount)} | ${marks[r.name]?.note ?? ''} |`);
  }
  if (append) lines.push('', readFileSync(append, 'utf8'));
  return `${lines.join('\n')}\n`;
}

// ───────── main ─────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('usage: node visual/shots.mjs --base URL --out /abs/dir [--scratch /abs/dir] [--only a,b] [--themes light,dark] [--widths 1440,390] [--checklist /abs/file] [--marks file] [--append file] [--list]\n       node visual/shots.mjs --compare /abs/dirA /abs/dirB');
    return;
  }
  if (args.compare) return compareDirs(...args.compare);
  if (args.rewrite) {
    // Writes the checklist again from a finished run's results.json, with new marks: no browser, no rig.
    if (!args.checklist || !isAbsolute(args.checklist)) die('--rewrite needs --checklist with an absolute path');
    const saved = JSON.parse(readFileSync(join(args.rewrite, 'results.json'), 'utf8'));
    const marks = args.marks && existsSync(args.marks) ? JSON.parse(readFileSync(args.marks, 'utf8')) : {};
    writeFileSync(args.checklist, checklist(saved.rows, saved.system, marks, args.append, saved.base));
    writeFileSync(join(args.rewrite, 'results.md'), `${table(saved.rows)}\n\nCheck 6, system-dark against dark:\n${saved.system.map((x) => `- ${x.name}: ${x.verdict}`).join('\n') || '- none captured'}\n`);
    console.log(`wrote ${args.checklist} and results.md from ${saved.rows.length} rows`);
    return;
  }
  if (!args.base) die('--base is required, for example --base http://127.0.0.1:3986');
  if (!args.out || !isAbsolute(args.out)) die('--out is required and must be an absolute path');
  const { SCREENS, SYSTEM_DARK } = await import(new URL('screens.mjs', HERE).href);
  const sweepSource = readFileSync(new URL('sweep.js', HERE), 'utf8');
  const onlys = (args.only ?? '').split(',').filter(Boolean);
  const themes = (args.themes ?? 'light,dark').split(',');
  const widths = args.widths ? args.widths.split(',').map(Number) : null;
  const entries = SCREENS.filter((e) => onlys.length === 0 || onlys.some((o) => e.pattern.includes(o) || slugOf(e).includes(o)));
  const slugs = entries.map(slugOf);
  const dup = slugs.find((s, i) => slugs.indexOf(s) !== i);
  if (dup) die(`two SCREENS entries share the slug ${dup}: give one a name`);
  const plan = [];
  for (const entry of entries) {
    const w = (entry.widths ?? [1440, 834, 390]).filter((x) => !widths || widths.includes(x));
    const isSystem = SYSTEM_DARK.includes(entry.pattern) && entry.role === 'admin' && !entry.state && !entry.name;
    for (const theme of [...themes, ...(isSystem && themes.includes('dark') ? ['system'] : [])]) for (const width of w) plan.push({ entry, theme, width });
  }
  if (plan.length === 0) die('no capture matches --only, --themes and --widths');
  if (args.list) {
    console.log(`${plan.length} captures of ${entries.length} entries`);
    for (const p of plan) console.log(`${slugOf(p.entry)}.${p.theme}.${p.width}`);
    return;
  }
  for (const v of ['SHOTS_ADMIN_EMAIL', 'SHOTS_STAFF_EMAIL', 'SHOTS_PASSWORD']) if (!process.env[v]) die(`${v} is not set`);
  const base = args.base.replace(/\/$/, '');
  mkdirSync(args.out, { recursive: true });
  const scratch = args.scratch ?? tmpdir();
  mkdirSync(scratch, { recursive: true });

  const { cdp, close } = await launch(scratch);
  const rows = [];
  const failures = [];
  let unmatched = null;
  const started = Date.now();
  try {
    const contexts = {};
    for (const role of [...new Set(plan.map((p) => p.entry.role))]) {
      contexts[role] = await openContext(cdp, base, role);
      contexts[role].base = base;
    }
    const resolved = new Map();
    let n = 0;
    for (const { entry, theme, width } of plan) {
      n += 1;
      const ctx = contexts[entry.role];
      let path = entry.path;
      try {
        if (typeof path === 'function') {
          if (!resolved.has(entry)) resolved.set(entry, await path(ctx.api));
          path = resolved.get(entry);
        }
        const row = await capture(ctx, entry, path, theme, width, args.out, sweepSource);
        rows.push(row);
        const c = rowCells(row);
        console.log(`[${n}/${plan.length}] ${c.shot} overflow=${c.c1} text=${c.c2} targets=${c.c4} islands=${c.c5} trunc=${c.c8} literal=${c.c9} reload=${c.c7 === 'ok' ? 'ok' : 'MISMATCH'} idle=${c.idle} console=${c.console}${c.notes ? ` notes=${c.notes}` : ''}`);
        const set = new Set(row.sweep.unmatchedSelectors);
        unmatched = unmatched === null ? set : new Set([...unmatched].filter((s) => set.has(s)));
      } catch (err) {
        failures.push(`${slugOf(entry)}.${theme}.${width}: ${err.message}`);
        console.log(`[${n}/${plan.length}] ${slugOf(entry)}.${theme}.${width} FAILED ${err.message}`);
      }
    }
  } finally {
    await close();
  }

  // Check 6: system-dark against dark, pixel for pixel.
  const system = [];
  for (const row of rows.filter((r) => r.theme === 'system')) {
    const dark = row.name.replace('.system.', '.dark.');
    if (!existsSync(join(args.out, `${dark}.png`))) continue;
    const d = pngDiff(join(args.out, `${dark}.png`), join(args.out, `${row.name}.png`));
    system.push({ name: row.name, verdict: d.sizeDiffers ? 'size differs' : d.count === 0 ? 'identical' : `${d.count} px differ (largest step ${d.maxDelta} of 255), box ${d.box.x0},${d.box.y0}-${d.box.x1},${d.box.y1}` });
  }
  // Drop the heavy per-capture selector list from the saved rows; the intersection is saved once.
  const slim = rows.map((r) => ({ ...r, sweep: { ...r.sweep, unmatchedSelectors: undefined, unmatchedCount: r.sweep.unmatchedSelectors.length } }));
  writeFileSync(join(args.out, 'results.json'), JSON.stringify({ base, captured: rows.length, failures, system, rows: slim }, null, 1));
  writeFileSync(join(args.out, 'unmatched.json'), JSON.stringify([...(unmatched ?? [])].sort(), null, 1));
  const md = `${table(rows)}\n\nCheck 6, system-dark against dark:\n${system.map((x) => `- ${x.name}: ${x.verdict}`).join('\n') || '- none captured'}\n`;
  writeFileSync(join(args.out, 'results.md'), md);
  if (args.checklist) {
    const marks = args.marks && existsSync(args.marks) ? JSON.parse(readFileSync(args.marks, 'utf8')) : {};
    writeFileSync(args.checklist, checklist(rows, system, marks, args.append, base));
  }
  const capped = rows.filter((r) => r.capped).map((r) => r.name);
  console.log(`\n${rows.length} captures, ${failures.length} failed, ${capped.length} capped waits${capped.length ? `: ${capped.join(', ')}` : ''}, ${Math.round((Date.now() - started) / 1000)} s`);
  console.log(`unmatched on every capture: ${unmatched ? unmatched.size : 0} selectors; wrote ${join(args.out, 'results.md')}, results.json, unmatched.json`);
  for (const f of failures) console.log(`failed: ${f}`);
  if (rows.length === 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
