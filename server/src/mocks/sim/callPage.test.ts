import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { MockCall } from '../voice/calls.js';
import {
  ASK_CHOICES,
  CALL_PAGE,
  IDLE_POLL_MS,
  LIVE_POLL_MS,
  askChoices,
  callChip,
  clock,
  hearNew,
  isLiveCall,
  newPracticeTurns,
  pollIntervalMs,
  shapeCalls,
  turnSide,
  type CallView,
  type SpokenTurn,
} from './callPage.js';
import { SIM_PAGE } from './page.js';

// The pure parts of the Calls page: what the route computes from the provider's calls, and the two rules the page's script
// runs in the browser. Invented numbers and names throughout.

const PATIENT_PHONE = '+16025550142';
const PRACTICE_PHONE = '+16025550100';

function call(over: Partial<MockCall> = {}): MockCall {
  return {
    id: 'call_1',
    direction: 'inbound',
    from: PATIENT_PHONE,
    to: PRACTICE_PHONE,
    state: 'ringing',
    answered_by: null,
    end_reason: null,
    hung_up_by: null,
    desk: 'free',
    script: null,
    patient_id: null,
    client_ref: null,
    opening: null,
    turns: [],
    desk_ms: 0,
    started_at: '2026-11-10T10:00:00.000-07:00',
    answered_at: null,
    ended_at: null,
    duration_s: null,
    due_ms: null,
    ...over,
  };
}

const turn = (id: string, speaker: 'agent' | 'caller', text = `text of ${id}`, voicemail = false): MockCall['turns'][number] => ({
  id,
  speaker,
  text,
  at: '2026-11-10T10:00:05.000-07:00',
  voicemail,
});

describe('the state chip', () => {
  it('writes a call duration as minutes and seconds', () => {
    expect([0, 5, 59, 60, 134, 600, 900].map(clock)).toEqual(['0:00', '0:05', '0:59', '1:00', '2:14', '10:00', '15:00']);
  });

  it('says what each state of a call is, in the contract’s words', () => {
    expect(callChip(call({ state: 'ringing' }))).toEqual({ text: 'Ringing…', tone: 'ring', pulse: true });
    expect(callChip(call({ state: 'queued', direction: 'outbound' }))).toEqual({ text: 'Ringing…', tone: 'ring', pulse: true });
    for (const by of ['agent', 'person', 'machine'] as const) {
      expect(callChip(call({ state: 'in_progress', answered_by: by })), by).toEqual({ text: 'On the call', tone: 'live', pulse: false });
    }
    expect(callChip(call({ state: 'in_progress', answered_by: 'desk' }))).toEqual({ text: 'With the front desk', tone: 'desk', pulse: false });
    expect(callChip(call({ state: 'in_progress', answered_by: 'voicemail' }))).toEqual({
      text: 'Voicemail — leave a message after the tone',
      tone: 'voicemail',
      pulse: false,
    });
    expect(callChip(call({ state: 'ended', duration_s: 134 }))).toEqual({ text: 'Ended · 2:14', tone: 'ended', pulse: false });
    expect(callChip(call({ state: 'ended', duration_s: 0 })).text).toBe('Ended · 0:00');
    expect(callChip(call({ state: 'ended', duration_s: null })).text).toBe('Ended');
  });
});

describe('what a call shows and allows', () => {
  it('puts the practice on the left and the caller on the right', () => {
    expect(turnSide('agent')).toBe('practice');
    expect(turnSide('caller')).toBe('caller');
  });

  it('counts a call as live until it has ended', () => {
    expect((['queued', 'ringing', 'in_progress'] as const).map((state) => isLiveCall({ state }))).toEqual([true, true, true]);
    expect(isLiveCall({ state: 'ended' })).toBe(false);
  });

  it('offers the three choices on a ringing outbound call whose number is set to ask, and on nothing else', () => {
    expect(ASK_CHOICES.map((c) => c.as)).toEqual(['person', 'machine', 'decline']);
    expect(ASK_CHOICES.map((c) => c.label)).toEqual(['Answer as the patient', 'Let it go to voicemail', 'Decline']);
    const ringing = { direction: 'outbound', state: 'ringing', to: PATIENT_PHONE } as const;
    // No setting for the number is "ask", the provider's default.
    expect(askChoices(ringing, [])).toEqual(ASK_CHOICES);
    expect(askChoices(ringing, [{ phone: PATIENT_PHONE, mode: 'ask', script: null }])).toEqual(ASK_CHOICES);
    for (const mode of ['person', 'machine', 'no_answer', 'busy', 'fail']) {
      expect(askChoices(ringing, [{ phone: PATIENT_PHONE, mode, script: null }]), mode).toBeNull();
    }
    // Another number's setting says nothing about this one.
    expect(askChoices(ringing, [{ phone: '+16025550177', mode: 'busy', script: null }])).toEqual(ASK_CHOICES);
    expect(askChoices({ ...ringing, direction: 'inbound' }, [])).toBeNull();
    for (const state of ['queued', 'in_progress', 'ended'] as const) expect(askChoices({ ...ringing, state }, []), state).toBeNull();
  });

  it('polls once a second while any call is live and every five seconds otherwise', () => {
    expect([LIVE_POLL_MS, IDLE_POLL_MS]).toEqual([1000, 5000]);
    expect(pollIntervalMs([])).toBe(5000);
    expect(pollIntervalMs([{ state: 'ended' }, { state: 'ended' }])).toBe(5000);
    for (const state of ['queued', 'ringing', 'in_progress'] as const) {
      expect(pollIntervalMs([{ state }]), state).toBe(1000);
      expect(pollIntervalMs([{ state: 'ended' }, { state }, { state: 'ended' }]), `${state} among ended calls`).toBe(1000);
    }
  });
});

describe('reading turns aloud', () => {
  const view = (id: string, turns: [string, 'practice' | 'caller'][], lang: 'en' | 'es' = 'en'): Pick<CallView, 'turns' | 'lang'> & { id: string } => ({
    id,
    lang,
    turns: turns.map(([tid, side]) => ({ id: tid, side, text: `said ${tid}`, voicemail: false, at: '2026-11-10T10:00:05.000-07:00' })),
  });

  it('picks the practice turns not spoken before, never a caller’s', () => {
    const calls = [view('c1', [['t1', 'practice'], ['t2', 'caller'], ['t3', 'practice']])];
    expect(newPracticeTurns(calls, new Set())).toEqual([
      { id: 't1', text: 'said t1', lang: 'en' },
      { id: 't3', text: 'said t3', lang: 'en' },
    ]);
    expect(newPracticeTurns(calls, new Set(['t1']))).toEqual([{ id: 't3', text: 'said t3', lang: 'en' }]);
    expect(newPracticeTurns(calls, new Set(['t1', 't3']))).toEqual([]);
    // It reads the set and changes nothing.
    const spoken = new Set<string>();
    newPracticeTurns(calls, spoken);
    expect(spoken.size).toBe(0);
  });

  it('carries the call’s language to the voice', () => {
    expect(newPracticeTurns([view('c1', [['t1', 'practice']], 'es')], new Set())).toEqual([{ id: 't1', text: 'said t1', lang: 'es' }]);
  });

  it('speaks each new practice turn once across polls, and never a caller’s', () => {
    const spoke: SpokenTurn[] = [];
    const spoken = new Set<string>();
    const say = (t: SpokenTurn): void => void spoke.push(t);

    hearNew([view('c1', [['t1', 'practice']])], spoken, say);
    expect(spoke.map((t) => t.id)).toEqual(['t1']);
    // The next poll still holds that turn: it is not spoken again. The caller's new turn is not spoken at all.
    hearNew([view('c1', [['t1', 'practice'], ['t2', 'caller']])], spoken, say);
    expect(spoke.map((t) => t.id)).toEqual(['t1']);
    hearNew([view('c1', [['t1', 'practice'], ['t2', 'caller'], ['t3', 'practice']])], spoken, say);
    expect(spoke.map((t) => t.id)).toEqual(['t1', 't3']);
    hearNew([view('c1', [['t1', 'practice'], ['t2', 'caller'], ['t3', 'practice']])], spoken, say);
    expect(spoke.map((t) => t.id)).toEqual(['t1', 't3']);
    // A second call's turns are its own.
    hearNew([view('c2', [['u1', 'practice']]), view('c1', [['t1', 'practice'], ['t3', 'practice']])], spoken, say);
    expect(spoke.map((t) => t.id)).toEqual(['t1', 't3', 'u1']);
  });

  it('with speech off it speaks nothing, and turns that came meanwhile are not read when it is switched on', () => {
    const spoke: SpokenTurn[] = [];
    const spoken = new Set<string>();
    hearNew([view('c1', [['t1', 'practice']])], spoken, null);
    expect(spoke).toEqual([]);
    hearNew([view('c1', [['t1', 'practice'], ['t2', 'practice']])], spoken, (t) => void spoke.push(t));
    expect(spoke.map((t) => t.id)).toEqual(['t2']);
  });
});

describe('the calls the route returns', () => {
  const none = (): null => null;

  it('shapes an inbound call for the page', () => {
    const shaped = shapeCalls({
      calls: [
        call({
          id: 'call_9',
          state: 'in_progress',
          answered_by: 'agent',
          patient_id: 'pat_1',
          script: 'reschedule_es',
          turns: [turn('t1', 'agent', 'Hello, Atlantic Dental.'), turn('t2', 'caller', 'Hola.')],
        }),
      ],
      callees: [],
      nameOf: (id) => (id === 'pat_1' ? 'Tessa Brandt' : null),
    });
    expect(shaped.poll_ms).toBe(1000);
    expect(shaped.calls).toHaveLength(1);
    expect(shaped.calls[0]).toEqual({
      id: 'call_9',
      direction: 'inbound',
      party: PATIENT_PHONE,
      patient_name: 'Tessa Brandt',
      started_at: '2026-11-10T10:00:00.000-07:00',
      chip: { text: 'On the call', tone: 'live', pulse: false },
      live: true,
      can_speak: true,
      lang: 'es',
      script: 'reschedule_es',
      turns: [
        { id: 't1', side: 'practice', text: 'Hello, Atlantic Dental.', voicemail: false, at: '2026-11-10T10:00:05.000-07:00' },
        { id: 't2', side: 'caller', text: 'Hola.', voicemail: false, at: '2026-11-10T10:00:05.000-07:00' },
      ],
      choices: null,
    });
  });

  it('names the other end of a call, and who may speak on it', () => {
    const outbound = call({ id: 'o1', direction: 'outbound', from: PRACTICE_PHONE, to: PATIENT_PHONE, state: 'ringing' });
    const shaped = shapeCalls({
      calls: [
        outbound,
        call({ id: 'a', state: 'in_progress', answered_by: 'agent' }),
        call({ id: 'b', state: 'in_progress', answered_by: 'person', direction: 'outbound', from: PRACTICE_PHONE, to: PATIENT_PHONE }),
        call({ id: 'c', state: 'in_progress', answered_by: 'voicemail' }),
        call({ id: 'd', state: 'in_progress', answered_by: 'machine', direction: 'outbound', from: PRACTICE_PHONE, to: PATIENT_PHONE }),
        call({ id: 'e', state: 'in_progress', answered_by: 'desk' }),
        call({ id: 'f', state: 'ringing' }),
        call({ id: 'g', state: 'ended', duration_s: 71 }),
      ],
      callees: [],
      nameOf: none,
    });
    const byId = Object.fromEntries(shaped.calls.map((c) => [c.id, c]));
    expect(byId.o1).toMatchObject({ party: PATIENT_PHONE, patient_name: null, lang: 'en', script: null });
    expect(byId.a).toMatchObject({ party: PATIENT_PHONE });
    expect(shaped.calls.map((c) => [c.id, c.can_speak])).toEqual([
      ['o1', false],
      ['a', true],
      ['b', true],
      ['c', true],
      ['d', false],
      ['e', false],
      ['f', false],
      ['g', false],
    ]);
    expect(shaped.calls.map((c) => [c.id, c.live])).toEqual([['o1', true], ['a', true], ['b', true], ['c', true], ['d', true], ['e', true], ['f', true], ['g', false]]);
    expect(byId.g?.chip.text).toBe('Ended · 1:11');
  });

  it('carries the three choices only on a ringing outbound call set to ask', () => {
    const calls = [
      call({ id: 'ask', direction: 'outbound', from: PRACTICE_PHONE, to: PATIENT_PHONE, state: 'ringing' }),
      call({ id: 'other', direction: 'outbound', from: PRACTICE_PHONE, to: '+16025550177', state: 'ringing' }),
      call({ id: 'in', state: 'ringing' }),
    ];
    const shaped = shapeCalls({ calls, callees: [{ phone: '+16025550177', mode: 'busy', script: null }], nameOf: none });
    expect(shaped.calls.map((c) => [c.id, c.choices === null ? null : c.choices.map((x) => x.as)])).toEqual([
      ['ask', ['person', 'machine', 'decline']],
      ['other', null],
      ['in', null],
    ]);
  });

  it('polls slowly when nothing is live, and shows at most the newest twenty calls in the order given', () => {
    expect(shapeCalls({ calls: [], callees: [], nameOf: none })).toEqual({ calls: [], poll_ms: 5000 });
    const many = Array.from({ length: 25 }, (_, i) => call({ id: `c${i}`, state: 'ended', duration_s: i }));
    const shaped = shapeCalls({ calls: many, callees: [], nameOf: none });
    expect(shaped.poll_ms).toBe(5000);
    expect(shaped.calls.map((c) => c.id)).toEqual(many.slice(0, 20).map((c) => c.id));
  });
});

describe('the page', () => {
  it('uses the contract’s words, the app’s tokens and no other origin', () => {
    const html = CALL_PAGE;
    for (const words of [
      'Call the practice',
      'New caller',
      'Type it myself',
      'Front desk',
      '>Free<',
      '>Busy<',
      '>Call<',
      'Say something…',
      'Hang up',
      'Read turns aloud',
      'The practice is calling',
    ]) {
      expect(html, words).toContain(words);
    }
    // The nav keeps both other pages and marks this one.
    expect(html).toContain('<a href="/sim">Patient simulator</a>');
    expect(html).toContain('<a href="/sim/book">Dentrix appointment book</a>');
    expect(html).toContain('<a href="/sim/call" aria-current="page">Calls</a>');
    // The same look as the other pages: both colour schemes, the phone width, one column below 768 px.
    expect(html).toContain('--accent: #1769c4');
    expect(html).toContain('--accent: #2a74d9');
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('[hidden] { display: none !important; }');
    expect(html).toContain('@media (max-width: 767px)');
    // No outside origin, no markup built from text a caller wrote.
    expect(html).not.toMatch(/https?:/i);
    expect(html.match(/<link\b[^>]*>/gi)).toEqual(['<link rel="icon" href="data:,">']);
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    // The page keeps no recording: nothing is stored or sent but the calls the simulator makes.
    expect(html).not.toMatch(/MediaRecorder|getUserMedia|localStorage|indexedDB|navigator\.sendBeacon|WebSocket/);
  });

  // The page's script runs here against a small stand-in for the browser: enough of a DOM to run its start-up and its poll.
  interface Node {
    id: string;
    attrs: Record<string, string>;
    children: Node[];
    listeners: Record<string, ((event: unknown) => void)[]>;
    textContent: string;
    value: string;
    [key: string]: unknown;
  }
  interface Run {
    context: vm.Context;
    requests: { path: string; method: string; authorization: string | undefined; body: unknown }[];
    delays: number[];
    spoken: { text: string; lang: string }[];
    cancelled: number;
    node(id: string): Node;
    flush(): Promise<void>;
    poll(): Promise<void>;
  }
  function runPage(opts: { token: string | null; speech?: boolean; calls?: () => unknown; page?: string; answer?: (path: string, url: string) => unknown }): Run {
    const page = opts.page ?? CALL_PAGE;
    const nodes = new Map<string, Node>();
    const make = (id: string): Node => {
      const node: Node = {
        id,
        attrs: {},
        children: [],
        listeners: {},
        textContent: '',
        value: '',
        // Whatever the page's HTML says is hidden starts hidden.
        hidden: new RegExp(`id="${id}"[^>]*\\bhidden`).test(page),
        disabled: new RegExp(`id="${id}"[^>]*\\bdisabled`).test(page),
        checked: new RegExp(`id="${id}"[^>]*\\bchecked`).test(page),
        dataset: {},
        get firstChild() {
          return node.children[0] ?? null;
        },
        scrollHeight: 0,
        scrollTop: 0,
        clientHeight: 0,
        classList: { toggle: () => undefined },
        className: '',
        setAttribute(name: string, value: string) {
          node.attrs[name] = value;
        },
        appendChild(kid: Node) {
          node.children.push(kid);
          return kid;
        },
        removeChild(kid: Node) {
          node.children.splice(node.children.indexOf(kid), 1);
          return kid;
        },
        addEventListener(type: string, fn: (event: unknown) => void) {
          (node.listeners[type] ??= []).push(fn);
        },
        querySelectorAll: () => [],
        focus: () => undefined,
      };
      return node;
    };
    const run: Run = {
      context: {} as vm.Context,
      requests: [],
      delays: [],
      spoken: [],
      cancelled: 0,
      node: (id) => {
        let node = nodes.get(id);
        if (!node) nodes.set(id, (node = make(id)));
        return node;
      },
      flush: async () => {
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
      },
      poll: async () => {
        expect(vm.runInContext('typeof poll', run.context), 'the page defines its poll').toBe('function');
        await vm.runInContext('poll()', run.context);
        await run.flush();
      },
    };
    const answers: Record<string, () => unknown> = {
      '/sim/api/voice/calls': opts.calls ?? (() => ({ calls: [], poll_ms: 5000 })),
      '/sim/api/voice/scripts': () => ({ scripts: [{ key: 'reschedule', direction: 'inbound', lang: 'en' }, { key: 'recall_yes', direction: 'outbound', lang: 'en' }] }),
      '/sim/api/voice/desk': () => ({ state: 'free' }),
      '/sim/api/voice/callees': () => ({ callees: [] }),
      '/sim/api/patients': () => ({ patients: [] }),
      '/sim/api/practice': () => ({ name: 'Test Dental', time_zone: 'America/Phoenix' }),
    };
    const window: Record<string, unknown> = {};
    if (opts.speech === true) {
      window.speechSynthesis = { speak: (u: { text: string; lang: string }) => run.spoken.push({ text: u.text, lang: u.lang }), cancel: () => void (run.cancelled += 1) };
      window.SpeechSynthesisUtterance = class {
        lang = '';
        constructor(readonly text: string) {}
      };
    }
    const sandbox = {
      window,
      document: {
        getElementById: (id: string) => (id === 'gate' ? null : run.node(id)),
        createElement: () => make('created'),
        createTextNode: (text: string) => ({ text }),
        addEventListener: () => undefined,
        visibilityState: 'visible',
        body: make('body'),
      },
      location: { hash: '', pathname: '/sim/call', search: '' },
      history: { replaceState: () => undefined },
      sessionStorage: { getItem: () => opts.token, setItem: () => undefined, removeItem: () => undefined },
      fetch: async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => {
        const path = url.split('?')[0] as string;
        run.requests.push({ path: url, method: init.method ?? 'GET', authorization: init.headers?.authorization, body: init.body === undefined ? undefined : JSON.parse(init.body) });
        const body = JSON.stringify(opts.answer?.(path, url) ?? answers[path]?.() ?? {});
        return { status: 200, ok: true, text: async () => body };
      },
      setTimeout: (_fn: unknown, ms: number) => run.delays.push(ms),
      setInterval: () => 0,
      clearTimeout: () => undefined,
      Set, Array, Object, String, Number, Boolean, JSON, Promise, RegExp, Date, Error, encodeURIComponent, decodeURIComponent,
    };
    Object.assign(window, sandbox);
    // In a browser the window's own members are globals too.
    Object.assign(sandbox, window);
    run.context = vm.createContext(sandbox);
    const script = /<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? '';
    vm.runInContext(script, run.context);
    return run;
  }

  const view = (turns: [string, 'practice' | 'caller'][], over: Partial<CallView> = {}): CallView => ({
    id: 'call_1',
    direction: 'inbound',
    party: PATIENT_PHONE,
    patient_name: null,
    started_at: '2026-11-10T10:00:00.000-07:00',
    chip: { text: 'On the call', tone: 'live', pulse: false },
    live: true,
    can_speak: true,
    lang: 'en',
    script: null,
    turns: turns.map(([id, side]) => ({ id, side, text: `said ${id}`, voicemail: false, at: '2026-11-10T10:00:05.000-07:00' })),
    choices: null,
    ...over,
  });

  it('asks for the sign-in token before it calls the simulator, and sends the token on every call', async () => {
    const withoutToken = runPage({ token: null, speech: true, calls: () => ({ calls: [], poll_ms: 5000 }) });
    await withoutToken.flush();
    expect(withoutToken.requests).toEqual([]);

    const run = runPage({ token: 'tok', speech: true, calls: () => ({ calls: [], poll_ms: 5000 }) });
    await run.flush();
    expect(run.requests.map((r) => r.path.split('?')[0]).sort()).toEqual(
      ['/sim/api/patients', '/sim/api/practice', '/sim/api/voice/calls', '/sim/api/voice/callees', '/sim/api/voice/desk', '/sim/api/voice/scripts'].sort(),
    );
    expect(run.requests.every((r) => r.authorization === 'Bearer tok')).toBe(true);
    expect(run.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('polls at the interval the route returns: a second while a call is live, five otherwise', async () => {
    let live = true;
    const run = runPage({ token: 'tok', speech: false, calls: () => (live ? { calls: [view([])], poll_ms: 1000 } : { calls: [view([], { live: false, can_speak: false, chip: { text: 'Ended · 0:04', tone: 'ended', pulse: false } })], poll_ms: 5000 }) });
    await run.flush();
    expect(run.delays.at(-1)).toBe(1000);
    live = false;
    await run.poll();
    expect(run.delays.at(-1)).toBe(5000);
    // The chip shows what the route said.
    expect(run.node('chip-text').textContent).toBe('Ended · 0:04');
    expect(run.node('hangup').disabled).toBe(true);
    expect(run.node('text').disabled).toBe(true);
  });

  it('shows the transcript as bubbles, the practice left and the caller right', async () => {
    const run = runPage({ token: 'tok', speech: false, calls: () => ({ calls: [view([['t1', 'practice'], ['t2', 'caller']])], poll_ms: 1000 }) });
    await run.flush();
    expect(run.node('thread').children.map((b) => b.attrs.class)).toEqual(['msg practice', 'msg caller']);
    expect(run.node('chip-text').textContent).toBe('On the call');
    expect(run.node('text').disabled).toBe(false);
    expect(run.node('hangup').disabled).toBe(false);
  });

  it('hides Read turns aloud where the browser cannot speak, and shows it where it can', async () => {
    const quiet = runPage({ token: 'tok', speech: false, calls: () => ({ calls: [], poll_ms: 5000 }) });
    await quiet.flush();
    expect(quiet.node('aloud-label').hidden).toBe(true);
    const loud = runPage({ token: 'tok', speech: true, calls: () => ({ calls: [], poll_ms: 5000 }) });
    await loud.flush();
    expect(loud.node('aloud-label').hidden).toBe(false);
  });

  it('reads each new practice turn aloud once, never a caller’s, and nothing while it is off', async () => {
    let turns: [string, 'practice' | 'caller'][] = [['t1', 'practice'], ['t2', 'caller']];
    const run = runPage({ token: 'tok', speech: true, calls: () => ({ calls: [view(turns)], poll_ms: 1000 }) });
    await run.flush();
    // Off: the first poll read nothing, and its turns are not read when it is switched on.
    expect(run.spoken).toEqual([]);
    const aloud = run.node('aloud');
    aloud.checked = true;
    aloud.listeners.change?.forEach((fn) => fn({}));
    await run.poll();
    expect(run.spoken).toEqual([]);

    turns = [['t1', 'practice'], ['t2', 'caller'], ['t3', 'practice'], ['t4', 'caller']];
    await run.poll();
    expect(run.spoken).toEqual([{ text: 'said t3', lang: 'en-US' }]);
    // The same poll again, and a poll that adds only a caller's turn, speak nothing more.
    await run.poll();
    turns = [...turns, ['t5', 'caller']];
    await run.poll();
    expect(run.spoken).toEqual([{ text: 'said t3', lang: 'en-US' }]);
    // Switched off, it cancels what is being said.
    aloud.checked = false;
    aloud.listeners.change?.forEach((fn) => fn({}));
    expect(run.cancelled).toBe(1);
  });

  it('answers a ringing call through the three choices, and sends nothing the page was not asked for', async () => {
    const ringing = view([], {
      id: 'call_7',
      direction: 'outbound',
      chip: { text: 'Ringing…', tone: 'ring', pulse: true },
      can_speak: false,
      choices: [...ASK_CHOICES],
    });
    const run = runPage({ token: 'tok', speech: false, calls: () => ({ calls: [ringing], poll_ms: 1000 }) });
    await run.flush();
    const ask = run.node('asking').children[0];
    expect(ask).toBeDefined();
    // The card's last row holds the buttons: person, machine, decline, in that order.
    const buttons = (ask as Node).children.find((k) => k.children.length === 3)?.children ?? [];
    expect(buttons.map((b) => b.textContent)).toEqual(['Answer as the patient', 'Let it go to voicemail', 'Decline']);
    buttons[2]?.listeners.click?.forEach((fn) => fn({}));
    await run.flush();
    expect(run.requests.filter((r) => r.method === 'POST').map((r) => [r.path, r.body])).toEqual([['/sim/api/voice/calls/call_7/answer', { as: 'decline' }]]);
  });

  it('the patient simulator clears the email subject when another patient is picked (FD-17’s re-review, minor 1), so it refills from that patient’s thread', async () => {
    const mail = (subject: string): unknown[] => [
      { id: 'm1', direction: 'inbound', status: 'received', subject, body: 'Hello.', message_id: `<${subject.length}@example.com>`, at: '2026-11-10T10:00:00.000-07:00' },
    ];
    const threads: Record<string, unknown[]> = {
      'ann.aldrin@example.com': mail('Question about my bill'),
      'ben.okafor@example.com': mail('Hours on Friday'),
    };
    const run = runPage({
      page: SIM_PAGE,
      token: 'tok',
      answer: (path, url) => {
        if (path === '/sim/api/thread') return { messages: threads[decodeURIComponent(/party=([^&]*)/.exec(url)?.[1] ?? '')] ?? [] };
        if (path === '/sim/api/patients') return { patients: [] };
        return undefined;
      },
    });
    await run.flush();
    const pick = async (patient: { id: string; name: string; phone: string; email: string }): Promise<void> => {
      (vm.runInContext('choose', run.context) as (p: unknown) => void)(patient);
      await run.flush();
    };
    const email = async (): Promise<void> => {
      run.node('ch-email').listeners.click?.forEach((fn) => fn({}));
      await run.flush();
    };
    const ann = { id: 'pat_a', name: 'Ann Aldrin', phone: '+16025550142', email: 'ann.aldrin@example.com' };
    const ben = { id: 'pat_b', name: 'Ben Okafor', phone: '+16025550177', email: 'ben.okafor@example.com' };

    await pick(ann);
    await email();
    expect(run.node('subject').value).toBe('Re: Question about my bill');
    // Another patient: the box is empty, not Ann's.
    await pick(ben);
    expect(run.node('subject').value).toBe('');
    // And on Email it fills from Ben's own thread.
    await email();
    expect(run.node('subject').value).toBe('Re: Hours on Friday');
  });
});
