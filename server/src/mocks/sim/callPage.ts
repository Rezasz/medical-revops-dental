import type { MockCall } from '../voice/calls.js';
import { shell } from './page.js';

// The pure parts of the simulator's Calls page: what `GET /sim/api/voice/calls` computes from the provider's calls, so
// the page's script only renders it, and the two rules the script itself runs in the browser (`newPracticeTurns` and
// `hearNew`, which the page embeds by source, so the tested function is the one that runs). Names and turn text appear
// in these views because the page shows them (all fictional); they never reach a log line.

/** How often the page asks for the calls: every second while one is live, else every five. */
export const LIVE_POLL_MS = 1_000;
export const IDLE_POLL_MS = 5_000;
/** The route shows this many calls, newest first. */
const MAX_CALLS = 20;

export type ChipTone = 'ring' | 'live' | 'desk' | 'voicemail' | 'ended';
export interface Chip {
  text: string;
  tone: ChipTone;
  /** Only a ringing call pulses. */
  pulse: boolean;
}
export interface AskChoice {
  as: 'person' | 'machine' | 'decline';
  label: string;
}
export interface TurnView {
  id: string;
  /** The practice is on the left, the caller on the right. */
  side: 'practice' | 'caller';
  text: string;
  voicemail: boolean;
  at: string;
}
export interface CallView {
  id: string;
  direction: 'inbound' | 'outbound';
  /** The number at the other end from the practice. */
  party: string;
  patient_name: string | null;
  started_at: string;
  chip: Chip;
  live: boolean;
  /** The caller's side can type: the agent, a person or the voicemail box is listening. */
  can_speak: boolean;
  lang: 'en' | 'es';
  script: string | null;
  turns: TurnView[];
  /** Set on a ringing outbound call that waits for the person at the simulator: the three ways to take it. */
  choices: AskChoice[] | null;
}
export interface CallsView {
  calls: CallView[];
  poll_ms: number;
}
export interface CalleeSetting {
  phone: string;
  mode: string;
  script: string | null;
}
export interface SpokenTurn {
  id: string;
  text: string;
  lang: 'en' | 'es';
}

export const ASK_CHOICES: readonly AskChoice[] = [
  { as: 'person', label: 'Answer as the patient' },
  { as: 'machine', label: 'Let it go to voicemail' },
  { as: 'decline', label: 'Decline' },
];

/** 134 → "2:14". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function callChip(call: Pick<MockCall, 'state' | 'answered_by' | 'duration_s'>): Chip {
  if (call.state === 'ended') return { text: call.duration_s === null ? 'Ended' : `Ended · ${clock(call.duration_s)}`, tone: 'ended', pulse: false };
  if (call.state === 'in_progress' && call.answered_by === 'desk') return { text: 'With the front desk', tone: 'desk', pulse: false };
  if (call.state === 'in_progress' && call.answered_by === 'voicemail') {
    return { text: 'Voicemail — leave a message after the tone', tone: 'voicemail', pulse: false };
  }
  if (call.state === 'in_progress') return { text: 'On the call', tone: 'live', pulse: false };
  return { text: 'Ringing…', tone: 'ring', pulse: true };
}

export function turnSide(speaker: 'agent' | 'caller'): 'practice' | 'caller' {
  return speaker === 'agent' ? 'practice' : 'caller';
}

export function isLiveCall(call: Pick<MockCall, 'state'>): boolean {
  return call.state !== 'ended';
}

/** The three ways to take a call the practice is placing, or null: only a ringing outbound call to a number set to `ask` waits for a person. */
export function askChoices(call: Pick<MockCall, 'direction' | 'state' | 'to'>, callees: readonly CalleeSetting[]): AskChoice[] | null {
  if (call.direction !== 'outbound' || call.state !== 'ringing') return null;
  const mode = callees.find((c) => c.phone === call.to)?.mode ?? 'ask';
  return mode === 'ask' ? [...ASK_CHOICES] : null;
}

export function pollIntervalMs(calls: readonly Pick<MockCall, 'state'>[]): number {
  return calls.some(isLiveCall) ? LIVE_POLL_MS : IDLE_POLL_MS;
}

/**
 * The practice's turns not yet spoken, oldest first within each call. Plain ES5-style code with no outside names: the
 * page embeds this function's source, so it must not use anything from this module.
 */
export function newPracticeTurns(
  calls: readonly { turns: readonly { id: string; side: string; text: string }[]; lang: 'en' | 'es' }[],
  spoken: ReadonlySet<string>,
): SpokenTurn[] {
  const fresh: SpokenTurn[] = [];
  calls.forEach((call) => {
    call.turns.forEach((t) => {
      if (t.side === 'practice' && !spoken.has(t.id)) fresh.push({ id: t.id, text: t.text, lang: call.lang });
    });
  });
  return fresh;
}

/**
 * One poll's turns: every new practice turn is marked spoken, and read aloud only when `speak` is given (speech is on).
 * A turn that arrived while speech was off is therefore never read out later. Embedded in the page by source.
 */
export function hearNew(
  calls: readonly { turns: readonly { id: string; side: string; text: string }[]; lang: 'en' | 'es' }[],
  spoken: Set<string>,
  speak: ((turn: SpokenTurn) => void) | null,
): void {
  newPracticeTurns(calls, spoken).forEach((turn) => {
    spoken.add(turn.id);
    if (speak) speak(turn);
  });
}

const langOf = (script: string | null): 'en' | 'es' => (script !== null && script.endsWith('_es') ? 'es' : 'en');

/** The provider's calls (newest first), shaped for the page. `nameOf` reads a patient's name from the Dentrix record. */
export function shapeCalls(input: {
  calls: readonly MockCall[];
  callees: readonly CalleeSetting[];
  nameOf: (patientId: string) => string | null;
}): CallsView {
  const calls = input.calls.slice(0, MAX_CALLS).map((c): CallView => ({
    id: c.id,
    direction: c.direction,
    party: c.direction === 'inbound' ? c.from : c.to,
    patient_name: c.patient_id === null ? null : input.nameOf(c.patient_id),
    started_at: c.started_at,
    chip: callChip(c),
    live: isLiveCall(c),
    can_speak: c.state === 'in_progress' && (c.answered_by === 'agent' || c.answered_by === 'person' || c.answered_by === 'voicemail'),
    lang: langOf(c.script),
    script: c.script,
    turns: c.turns.map((t) => ({ id: t.id, side: turnSide(t.speaker), text: t.text, voicemail: t.voicemail, at: t.at })),
    choices: askChoices(c, input.callees),
  }));
  return { calls, poll_ms: pollIntervalMs(input.calls) };
}

// ------------------------------------------------------------------------------------------------------- the page

const CALL_CSS = String.raw`
.calls {
  display: grid; grid-template-columns: 360px minmax(0, 1fr); grid-template-areas: "start live" "ring live";
  gap: 16px; align-items: start;
}
.calls > .start { grid-area: start; }
.calls > .ring { grid-area: ring; }
.calls > .live { grid-area: live; }
.panel { padding: 14px; display: grid; gap: 10px; }
.panel h3 { font-size: 13px; color: var(--muted); font-weight: 600; margin-top: 4px; }
.seg { display: inline-flex; border: 1px solid var(--border); border-radius: 999px; overflow: hidden; justify-self: start; }
.seg button { min-height: 36px; padding: 0 16px; border: 0; background: var(--surface); cursor: pointer; font-weight: 600; color: var(--muted); }
.seg button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); }
.plist { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; max-height: 220px; overflow: auto; }
.prow {
  width: 100%; text-align: left; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface); cursor: pointer; display: grid; gap: 1px;
}
.prow[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-50); }
.prow small { color: var(--muted); overflow-wrap: anywhere; }
.who { font-weight: 600; overflow-wrap: anywhere; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.row .grow { flex: 1 1 160px; min-width: 0; }
.lbl { color: var(--muted); font-size: 13px; font-weight: 600; }
select.field { appearance: auto; }
.chip {
  display: inline-flex; align-items: center; gap: 8px; padding: 4px 12px; border-radius: 999px; font-weight: 600; font-size: 13px;
  background: var(--surface-2); color: var(--muted);
}
.chip .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; position: relative; flex: none; }
.chip.pulse .dot::after { content: ''; position: absolute; inset: -4px; border-radius: 50%; border: 2px solid currentColor; animation: ring 1.2s ease-out infinite; }
@keyframes ring { from { transform: scale(0.6); opacity: 0.9; } to { transform: scale(1.8); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .chip.pulse .dot::after { animation: none; opacity: 0.6; } }
.chip.tone-ring { background: var(--warning-50); color: var(--warning); }
.chip.tone-live { background: var(--success-50); color: var(--success); }
.chip.tone-desk { background: var(--accent-50); color: var(--accent-text); }
.chip.tone-voicemail { background: var(--accent-2-50); color: var(--accent-2-text); }
.live { display: grid; grid-template-rows: auto auto auto auto; min-width: 0; }
.live-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 12px 14px; border-bottom: 1px solid var(--border); }
.live-head .left { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-width: 0; }
.tabs { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 14px 0; }
.tab { max-width: 100%; min-height: 32px; padding: 2px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); cursor: pointer; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-50); color: var(--accent-text); font-weight: 600; }
.thread { margin: 10px 14px 0; padding: 14px; display: flex; flex-direction: column; gap: 10px; height: min(52vh, 480px); overflow: auto; background: var(--bg); border-radius: var(--radius-sm); }
.empty { margin: auto; text-align: center; color: var(--muted); max-width: 34ch; }
.msg { max-width: min(82%, 560px); padding: 8px 12px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--surface); overflow-wrap: anywhere; white-space: pre-wrap; }
.msg.practice { align-self: flex-start; }
.msg.caller { align-self: flex-end; background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.msg .meta { display: block; margin-top: 4px; font-size: 12px; opacity: 0.8; white-space: normal; }
.composer { padding: 12px 14px; display: grid; gap: 8px; }
.composer textarea { min-height: 64px; resize: vertical; }
.counter { font-size: 12px; color: var(--muted); }
.counter.over { color: var(--danger); font-weight: 600; }
.ask { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px; display: grid; gap: 8px; background: var(--surface); }
.ask .who { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.settings { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; font-size: 13px; }
.settings li { display: flex; flex-wrap: wrap; gap: 4px 10px; color: var(--muted); }
.settings strong { color: var(--text); font-weight: 600; }
.note { font-size: 13px; color: var(--muted); }
@media (max-width: 767px) {
  .calls { grid-template-columns: minmax(0, 1fr); grid-template-areas: "start" "live" "ring"; }
  .calls.asking { grid-template-areas: "start" "ring" "live"; }
  .plist { max-height: 180px; }
  .thread { height: 46vh; }
  .msg { max-width: 92%; }
}
`;

const CALL_BODY = String.raw`
<main class="page calls" id="calls">
  <section class="card panel start" aria-labelledby="start-h">
    <h2 id="start-h">Call the practice</h2>
    <div class="seg" role="group" aria-label="Who is calling">
      <button type="button" id="who-patient" aria-pressed="true">A patient</button>
      <button type="button" id="who-new" aria-pressed="false">New caller</button>
    </div>
    <div id="patient-box" class="panel" style="padding:0">
      <label class="lbl" for="q">Search by name, phone or email</label>
      <input class="field" id="q" type="search" autocomplete="off" placeholder="Search patients">
      <ul class="plist" id="plist"></ul>
    </div>
    <div class="who" id="who">Pick a patient to call as</div>
    <div class="lbl" id="say-h">What will they say?</div>
    <div class="seg" role="group" aria-labelledby="say-h">
      <button type="button" id="mode-type" aria-pressed="true">Type it myself</button>
      <button type="button" id="mode-script" aria-pressed="false">Use a script</button>
    </div>
    <select class="field" id="script" aria-label="Script" hidden></select>
    <div class="lbl" id="desk-h">Front desk</div>
    <div class="seg" role="group" aria-labelledby="desk-h">
      <button type="button" id="desk-free" aria-pressed="true">Free</button>
      <button type="button" id="desk-busy" aria-pressed="false">Busy</button>
    </div>
    <div class="row">
      <button class="btn primary" id="call" type="button">Call</button>
      <span class="err grow" id="start-err" role="alert"></span>
    </div>
  </section>

  <section class="card panel ring" aria-labelledby="ring-h">
    <h2 id="ring-h">The practice is calling</h2>
    <div id="asking" class="panel" style="padding:0"></div>
    <h3>When the practice calls a number</h3>
    <form id="callee-form" class="panel" style="padding:0" autocomplete="off">
      <input class="field" id="callee-phone" type="text" inputmode="tel" placeholder="+1 602 555 0142" aria-label="Number the practice calls">
      <div class="row">
        <select class="field grow" id="callee-mode" aria-label="What happens"></select>
        <select class="field grow" id="callee-script" aria-label="Script for the person"></select>
      </div>
      <div class="row">
        <button class="btn" type="submit">Set for this number</button>
        <span class="err grow" id="callee-err" role="alert"></span>
      </div>
    </form>
    <ul class="settings" id="callees"></ul>
  </section>

  <section class="card live" aria-labelledby="live-h">
    <div class="live-head">
      <div class="left">
        <h2 id="live-h">Live call</h2>
        <span class="chip" id="chip" hidden><span class="dot" aria-hidden="true"></span><span id="chip-text"></span></span>
      </div>
      <label class="row lbl" id="aloud-label" hidden><input type="checkbox" id="aloud"> Read turns aloud</label>
    </div>
    <div class="tabs" id="tabs" role="group" aria-label="Calls"></div>
    <div class="thread" id="thread" role="log" aria-live="polite"></div>
    <form class="composer" id="composer" autocomplete="off">
      <textarea class="field" id="text" maxlength="1600" placeholder="Say something…" aria-label="Say something" disabled></textarea>
      <div class="row">
        <button class="btn primary" id="send" type="submit" disabled>Send</button>
        <button class="btn" id="hangup" type="button" disabled>Hang up</button>
        <span class="counter" id="counter" hidden></span>
        <span class="err grow" id="say-err" role="alert"></span>
      </div>
    </form>
  </section>
</main>
`;

const CALL_JS = String.raw`
var MAX_TEXT = 1600;
var COUNTER_FROM = 1400;
var MODES = [
  ['ask', 'Ask me'], ['person', 'A person answers'], ['machine', 'The machine answers'],
  ['no_answer', 'No answer'], ['busy', 'Busy'], ['fail', 'The call fails'],
];
var zone = 'America/Phoenix';
var state = {
  who: 'patient', patient: null, mode: 'type', desk: 'free', selected: null, aloud: false,
  scripts: [], callees: [], view: { calls: [], poll_ms: 5000 }, tabsKey: '#', threadKey: '#', askKey: '#', askScript: {},
  started: false, timer: 0, polling: false,
};
var spoken = new Set();

/* The two rules the server's tests pin, embedded by source (see callPage.ts). */
${newPracticeTurns.toString()}
${hearNew.toString()}

function toE164(value) {
  var compact = value.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{6,14}$/.test(compact)) return compact;
  var digits = compact.replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.charAt(0) === '1') return '+' + digits;
  return compact;
}
function stamp(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: zone });
}
function scriptLabel(s) {
  var words = s.key.replace(/_es$/, '').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1) + (s.lang === 'es' ? ' (Spanish)' : '');
}
function modeLabel(mode) {
  for (var i = 0; i < MODES.length; i += 1) if (MODES[i][0] === mode) return MODES[i][1];
  return mode;
}
function pressed(id, on) { $(id).setAttribute('aria-pressed', String(on)); }

/* ---- who is calling, and what they say ---- */
function renderStart() {
  pressed('who-patient', state.who === 'patient');
  pressed('who-new', state.who === 'new');
  pressed('mode-type', state.mode === 'type');
  pressed('mode-script', state.mode === 'script');
  pressed('desk-free', state.desk === 'free');
  pressed('desk-busy', state.desk === 'busy');
  $('patient-box').hidden = state.who !== 'patient';
  $('script').hidden = state.mode !== 'script';
  var who = $('who');
  if (state.who === 'new') who.textContent = 'A new caller, from a number the practice has no record of';
  else if (state.patient) who.textContent = state.patient.name + (state.patient.phone ? ' · ' + state.patient.phone : ' · no phone on file');
  else who.textContent = 'Pick a patient to call as';
}

function choose(patient) {
  state.patient = patient;
  state.who = 'patient';
  $('start-err').textContent = '';
  if (patient.phone && !$('callee-phone').value) $('callee-phone').value = patient.phone;
  highlight();
  renderStart();
}
function highlight() {
  Array.prototype.forEach.call($('plist').querySelectorAll('button'), function (button) {
    button.setAttribute('aria-pressed', String(state.patient !== null && button.dataset.id === state.patient.id));
  });
}
function loadPatients() {
  return api('/patients?q=' + encodeURIComponent($('q').value)).then(function (res) {
    if (!res.ok || !res.data) return;
    var list = $('plist');
    clear(list);
    if (res.data.patients.length === 0) list.appendChild(h('li', { class: 'muted', text: 'No patient matches.' }));
    res.data.patients.forEach(function (p) {
      var detail = [p.phone, p.email].filter(Boolean).join(' · ');
      var button = h('button', { class: 'prow', type: 'button', 'data-id': p.id, 'aria-pressed': 'false', onclick: function () { choose(p); } }, [
        h('strong', { text: p.name }),
        h('small', { text: detail || 'No phone or email on file' }),
      ]);
      list.appendChild(h('li', {}, [button]));
    });
    highlight();
  });
}
function loadScripts() {
  return api('/voice/scripts').then(function (res) {
    if (!res.ok || !res.data) return;
    state.scripts = res.data.scripts;
    var inbound = $('script');
    var outbound = $('callee-script');
    clear(inbound);
    clear(outbound);
    outbound.appendChild(h('option', { value: '', text: 'I type for the person' }));
    state.scripts.forEach(function (s) {
      var option = h('option', { value: s.key, text: scriptLabel(s) });
      if (s.direction === 'inbound') inbound.appendChild(option); else outbound.appendChild(option);
    });
    state.askKey = '#';
    renderAsking();
  });
}
function loadDesk() {
  return api('/voice/desk').then(function (res) {
    if (!res.ok || !res.data) return;
    state.desk = res.data.state;
    renderStart();
  });
}
function setDesk(value) {
  state.desk = value;
  renderStart();
  return api('/voice/desk', { method: 'POST', body: { state: value } });
}

function startError(res) {
  var code = res.data && res.data.error;
  if (res.status === 404) return 'That patient is not in the practice\'s records.';
  if (code === 'no_phone') return 'That patient has no phone number on file. Pick another, or choose New caller.';
  if (code === 'too_many_calls') return 'Too many calls are open. Hang one up first.';
  if (res.status === 400) return 'Not placed. Check the script.';
  return 'Not placed (error ' + res.status + ').';
}
function placeCall() {
  var body = {};
  if (state.who === 'patient') {
    if (!state.patient) { $('start-err').textContent = 'Pick a patient, or choose New caller.'; return; }
    body.patient_id = state.patient.id;
  }
  if (state.mode === 'script') body.script = $('script').value;
  $('call').disabled = true;
  $('start-err').textContent = '';
  setDesk(state.desk).then(function () {
    return api('/voice/inbound', { method: 'POST', body: body });
  }).then(function (res) {
    if (!res.ok) { $('start-err').textContent = startError(res); return; }
    state.selected = res.data.id;
    $('say-err').textContent = '';
    return poll();
  }).catch(function () {
    if (getToken()) $('start-err').textContent = 'Not placed. The mocks could not be reached.';
  }).then(function () { $('call').disabled = false; });
}

/* ---- the live card ---- */
function currentCall() {
  var calls = state.view.calls;
  var found = null;
  calls.forEach(function (c) { if (c.id === state.selected) found = c; });
  if (found) return found;
  for (var i = 0; i < calls.length; i += 1) if (calls[i].live) return calls[i];
  return calls.length ? calls[0] : null;
}
function callName(c) {
  return (c.patient_name || 'New caller') + ' · ' + c.party;
}

function renderTabs(current) {
  var calls = state.view.calls;
  var key = calls.map(function (c) { return c.id + ':' + c.chip.text + ':' + (current && current.id === c.id); }).join('|');
  if (key === state.tabsKey) return;
  state.tabsKey = key;
  var box = $('tabs');
  clear(box);
  calls.forEach(function (c) {
    var label = (c.direction === 'inbound' ? 'In · ' : 'Out · ') + callName(c) + ' · ' + c.chip.text;
    box.appendChild(h('button', { class: 'tab', type: 'button', 'aria-pressed': String(Boolean(current && current.id === c.id)), onclick: function () {
      state.selected = c.id;
      state.threadKey = '#';
      render();
    }, text: label }));
  });
}

function bubble(t) {
  var meta = (t.side === 'practice' ? 'Practice' : (t.voicemail ? 'Caller · message' : 'Caller')) + ' · ' + stamp(t.at);
  return h('div', { class: 'msg ' + t.side }, [t.text, h('span', { class: 'meta', text: meta })]);
}
function renderThread(current) {
  var last = current && current.turns.length ? current.turns[current.turns.length - 1].id : '';
  var key = current ? current.id + ':' + current.turns.length + ':' + last + ':' + current.live : '';
  if (key === state.threadKey) return;
  state.threadKey = key;
  var box = $('thread');
  var pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  clear(box);
  if (!current) box.appendChild(h('div', { class: 'empty', text: 'No call yet. Pick who is calling, then press Call.' }));
  else if (current.turns.length === 0) box.appendChild(h('div', { class: 'empty', text: current.live ? 'Nothing has been said yet.' : 'Nothing was said on this call.' }));
  if (current) current.turns.forEach(function (t) { box.appendChild(bubble(t)); });
  if (pinned || !current || current.turns.length === 0) box.scrollTop = box.scrollHeight;
}

function renderLive(current) {
  var chip = $('chip');
  chip.hidden = !current;
  if (current) {
    chip.className = 'chip tone-' + current.chip.tone + (current.chip.pulse ? ' pulse' : '');
    $('chip-text').textContent = current.chip.text;
  }
  var canSpeak = Boolean(current && current.can_speak);
  $('text').disabled = !canSpeak;
  $('send').disabled = !canSpeak || $('text').value.trim() === '';
  $('hangup').disabled = !(current && current.live);
  $('text').placeholder = canSpeak || !current || !current.live ? 'Say something…' : 'Say something… (the practice is not listening yet)';
  renderTabs(current);
  renderThread(current);
}

function renderAsking() {
  var asking = state.view.calls.filter(function (c) { return c.choices; });
  $('calls').classList.toggle('asking', asking.length > 0);
  var key = asking.map(function (c) { return c.id + ':' + c.script; }).join('|') + '#' + state.scripts.length;
  if (key === state.askKey) return;
  state.askKey = key;
  var box = $('asking');
  clear(box);
  if (asking.length === 0) {
    box.appendChild(h('p', { class: 'note', text: 'Nothing is ringing. When the practice calls a number set to "Ask me", it shows up here.' }));
    return;
  }
  asking.forEach(function (c) {
    var select = null;
    if (state.askScript[c.id] === undefined) state.askScript[c.id] = c.script || '';
    var options = state.scripts.filter(function (s) { return s.direction === 'outbound'; }).map(function (s) {
      return h('option', { value: s.key, text: scriptLabel(s), selected: state.askScript[c.id] === s.key });
    });
    if (!c.script) options.unshift(h('option', { value: '', text: 'I type for the person', selected: state.askScript[c.id] === '' }));
    select = h('select', { class: 'field', 'aria-label': 'Script if you answer', onchange: function () { state.askScript[c.id] = select.value; } }, options);
    var buttons = c.choices.map(function (choice) {
      return h('button', { class: choice.as === 'person' ? 'btn primary' : 'btn', type: 'button', onclick: function () { answer(c, choice.as, state.askScript[c.id]); }, text: choice.label });
    });
    box.appendChild(h('div', { class: 'ask' }, [
      h('div', { class: 'who' }, [h('span', { class: 'chip tone-ring pulse' }, [h('span', { class: 'dot', 'aria-hidden': 'true' }), 'Ringing…']), callName(c)]),
      h('label', { class: 'lbl', text: 'If you answer, the person says' }),
      select,
      h('div', { class: 'row' }, buttons),
      h('div', { class: 'err', role: 'alert', id: 'ask-err-' + c.id }),
    ]));
  });
}
function answer(call, as, script) {
  var body = { as: as };
  if (as === 'person' && script) body.script = script;
  api('/voice/calls/' + call.id + '/answer', { method: 'POST', body: body }).then(function (res) {
    var note = $('ask-err-' + call.id);
    if (res.ok) {
      if (as === 'person' || as === 'machine') { state.selected = call.id; state.threadKey = '#'; }
      return poll();
    }
    if (note) note.textContent = res.status === 409 ? 'Not ready yet, or already answered. Try once more.' : 'Not answered (error ' + res.status + ').';
    return poll();
  }).catch(function () { /* the next poll tries again */ });
}

function render() {
  var current = currentCall();
  renderLive(current);
  renderAsking();
}

/* ---- speaking and hanging up ---- */
function sayError(res) {
  if (res.status === 409) return 'The practice is not listening right now.';
  if (res.status === 404) return 'That call is gone.';
  if (res.status === 400) return 'Not sent. A turn is 1 to 1,600 characters.';
  return 'Not sent (error ' + res.status + ').';
}
function sendTurn(event) {
  if (event) event.preventDefault();
  var current = currentCall();
  var text = $('text').value;
  if (!current || !current.can_speak || text.trim() === '') return;
  $('send').disabled = true;
  $('say-err').textContent = '';
  api('/voice/calls/' + current.id + '/caller', { method: 'POST', body: { text: text } }).then(function (res) {
    if (res.ok) { $('text').value = ''; updateCounter(); } else { $('say-err').textContent = sayError(res); }
    return poll();
  }).catch(function () {
    if (getToken()) $('say-err').textContent = 'Not sent. The mocks could not be reached.';
  });
}
function hangUp() {
  var current = currentCall();
  if (!current || !current.live) return;
  $('hangup').disabled = true;
  api('/voice/calls/' + current.id + '/hangup', { method: 'POST', body: {} }).then(function () { return poll(); }).catch(function () { /* the next poll tries again */ });
}
function updateCounter() {
  var n = $('text').value.length;
  var counter = $('counter');
  counter.hidden = n < COUNTER_FROM;
  counter.textContent = n.toLocaleString('en-US') + ' / ' + MAX_TEXT.toLocaleString('en-US');
  counter.className = 'counter' + (n >= MAX_TEXT ? ' over' : '');
  $('send').disabled = $('text').disabled || $('text').value.trim() === '';
}
function speakTurn(turn) {
  try {
    var utterance = new SpeechSynthesisUtterance(turn.text);
    utterance.lang = turn.lang === 'es' ? 'es-US' : 'en-US';
    window.speechSynthesis.speak(utterance);
  } catch (e) { /* no voice on this device */ }
}

/* ---- numbers the practice calls ---- */
function renderCallees() {
  var list = $('callees');
  clear(list);
  state.callees.forEach(function (c) {
    list.appendChild(h('li', {}, [
      h('strong', { text: c.phone }), modeLabel(c.mode),
      c.script ? scriptLabel({ key: c.script, lang: /_es$/.test(c.script) ? 'es' : 'en' }) : null,
    ]));
  });
}
function loadCallees() {
  return api('/voice/callees').then(function (res) {
    if (!res.ok || !res.data) return;
    state.callees = res.data.callees;
    renderCallees();
  });
}
function setCallee(event) {
  event.preventDefault();
  var body = { phone: toE164($('callee-phone').value), mode: $('callee-mode').value };
  if ($('callee-script').value) body.script = $('callee-script').value;
  $('callee-err').textContent = '';
  api('/voice/callees', { method: 'POST', body: body }).then(function (res) {
    if (res.ok) return loadCallees().then(function () { state.askKey = '#'; return poll(); });
    $('callee-err').textContent = res.status === 400 ? 'Not set. Check the number.' : 'Not set (error ' + res.status + ').';
  }).catch(function () { /* the next try shows the error */ });
}

/* ---- the poll: every second while a call is live, else every five (the server says which) ---- */
function poll() {
  clearTimeout(state.timer);
  if (!getToken()) return Promise.resolve();
  return api('/voice/calls').then(function (res) {
    if (!res.ok || !res.data) { state.timer = setTimeout(poll, 5000); return; }
    state.view = res.data;
    hearNew(state.view.calls, spoken, state.aloud ? speakTurn : null);
    render();
    state.timer = setTimeout(poll, res.data.poll_ms);
  }).catch(function () {
    if (getToken()) state.timer = setTimeout(poll, 5000);
  });
}

function start() {
  if (state.started) { poll(); return; }
  state.started = true;
  MODES.forEach(function (m) { $('callee-mode').appendChild(h('option', { value: m[0], text: m[1] })); });
  var timer = 0;
  $('q').addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(loadPatients, 200); });
  $('who-patient').addEventListener('click', function () { state.who = 'patient'; renderStart(); });
  $('who-new').addEventListener('click', function () { state.who = 'new'; $('start-err').textContent = ''; renderStart(); });
  $('mode-type').addEventListener('click', function () { state.mode = 'type'; renderStart(); });
  $('mode-script').addEventListener('click', function () { state.mode = 'script'; renderStart(); });
  $('desk-free').addEventListener('click', function () { setDesk('free'); });
  $('desk-busy').addEventListener('click', function () { setDesk('busy'); });
  $('call').addEventListener('click', placeCall);
  $('composer').addEventListener('submit', sendTurn);
  $('text').addEventListener('input', updateCounter);
  $('text').addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendTurn(null); }
  });
  $('hangup').addEventListener('click', hangUp);
  $('callee-form').addEventListener('submit', setCallee);
  /* Read turns aloud exists only where the browser can speak. */
  if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
    $('aloud-label').hidden = false;
    $('aloud').addEventListener('change', function () {
      state.aloud = $('aloud').checked;
      if (!state.aloud) window.speechSynthesis.cancel();
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') poll(); });
  renderStart();
  render();
  api('/practice').then(function (res) { if (res.ok && res.data && res.data.time_zone) zone = res.data.time_zone; }).catch(function () { /* the Phoenix default stands */ });
  loadScripts();
  loadDesk();
  loadCallees();
  loadPatients();
  poll();
}

boot(start);
`;

/** `GET /sim/call`. */
export const CALL_PAGE = shell({ title: 'Calls · Medical RevOps', active: 'call', css: CALL_CSS, body: CALL_BODY, script: CALL_JS });
