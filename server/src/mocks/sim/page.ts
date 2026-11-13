// The patient simulator page (spec 6.2) and what it shares with the appointment book: the colour tokens, the token
// gate and the small DOM helpers. Each page is one HTML string with inline CSS and script, so the server build is
// plain tsc with nothing to copy. The page loads nothing from another origin and builds every piece of patient text
// with textContent, never as markup.

/** The app's brand tokens, copied from web/src/styles.css (FD-4): light on :root, dark on the attribute and on the system preference. */
const TOKENS = String.raw`
:root {
  --bg: #f7f8fc;
  --surface: #ffffff;
  --surface-2: #f1f3f9;
  --border: #e1e5ee;
  --text: #0f172a;
  --muted: #566079;
  --accent: #1769c4;
  --accent-2: #0e8a96;
  --accent-50: #e7f0fb;
  --accent-2-50: #e0f3f4;
  --accent-text: #1458a8;
  --accent-2-text: #0a6872;
  --on-accent: #ffffff;
  --danger: #b42318;
  --danger-50: #fdecea;
  --warning: #a24f06;
  --warning-50: #fdf1de;
  --success: #17784a;
  --success-50: #e3f2ea;
  --focus: #2b7de9;
  --radius: 14px;
  --radius-sm: 10px;
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 4px 16px rgba(15, 23, 42, 0.05);
  --font-body: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --bg: #0a0a0b;
  --surface: #111113;
  --surface-2: #19191c;
  --border: #29292e;
  --text: #f2f4f8;
  --muted: #9ba2b3;
  --accent: #2a74d9;
  --accent-2: #1aa3b3;
  --accent-50: #12233f;
  --accent-2-50: #0e2b30;
  --accent-text: #8bbcff;
  --accent-2-text: #5fd0dc;
  --on-accent: #ffffff;
  --danger: #f0766b;
  --danger-50: #2f1714;
  --warning: #e3a24d;
  --warning-50: #2c2111;
  --success: #4cc38a;
  --success-50: #11291d;
  --focus: #5b9bff;
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
  color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #0a0a0b;
    --surface: #111113;
    --surface-2: #19191c;
    --border: #29292e;
    --text: #f2f4f8;
    --muted: #9ba2b3;
    --accent: #2a74d9;
    --accent-2: #1aa3b3;
    --accent-50: #12233f;
    --accent-2-50: #0e2b30;
    --accent-text: #8bbcff;
    --accent-2-text: #5fd0dc;
    --on-accent: #ffffff;
    --danger: #f0766b;
    --danger-50: #2f1714;
    --warning: #e3a24d;
    --warning-50: #2c2111;
    --success: #4cc38a;
    --success-50: #11291d;
    --focus: #5b9bff;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
    color-scheme: dark;
  }
}
`;

const BASE_CSS = String.raw`
* { box-sizing: border-box; }
/* Author display rules (.row, .card) would otherwise beat the browser's own hidden rule. */
[hidden] { display: none !important; }
html, body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-body);
  font-size: 15px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
button, input, textarea { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
h1, h2, h3 { margin: 0; line-height: 1.25; }
h2 { font-size: 15px; }
.top {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 20px;
  padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border);
}
.brand { font-weight: 700; font-size: 16px; }
.brand small { color: var(--muted); font-weight: 500; font-size: 13px; margin-left: 6px; }
/* Six pages: on a phone the links wrap to a second line rather than push the page sideways. */
.nav { display: flex; flex-wrap: wrap; gap: 4px; }
.nav a {
  display: inline-flex; align-items: center; min-height: 36px; padding: 0 12px; border-radius: 999px;
  color: var(--muted); text-decoration: none; font-weight: 600;
}
.nav a[aria-current="page"] { background: var(--accent-50); color: var(--accent-text); }
.demo { margin-left: auto; color: var(--muted); font-size: 12px; }
.page { max-width: 1280px; margin: 0 auto; padding: 16px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); }
.btn {
  min-height: 40px; padding: 0 16px; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface-2); font-weight: 600; cursor: pointer;
}
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.btn:disabled { opacity: 0.55; cursor: not-allowed; }
.field {
  width: 100%; min-height: 40px; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface); color: var(--text);
}
.muted { color: var(--muted); }
.err { color: var(--danger); min-height: 1.4em; font-size: 13px; }
.pill {
  display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600;
  background: var(--surface-2); color: var(--muted); white-space: nowrap;
}
.gate-back {
  position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px;
  background: rgba(15, 23, 42, 0.45); z-index: 10;
}
.gate { width: 100%; max-width: 420px; padding: 20px; display: grid; gap: 12px; }
.gate label { font-weight: 600; }
`;

const SHARED_JS = String.raw`
var TOKEN_KEY = 'mocks-simulator-token';
var memoryToken = '';
var onReady = null;

function getToken() {
  try { return sessionStorage.getItem(TOKEN_KEY) || memoryToken; } catch (e) { return memoryToken; }
}
function setToken(value) {
  memoryToken = value;
  try { sessionStorage.setItem(TOKEN_KEY, value); } catch (e) { /* the token then lives in this tab's memory only */ }
}
function clearToken() {
  memoryToken = '';
  try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* nothing stored */ }
}

/* A token in the address fragment is taken once and removed from the address bar. */
function takeFragmentToken() {
  var found = /(?:^|[#&])token=([^&]*)/.exec(location.hash || '');
  if (!found) return;
  try { setToken(decodeURIComponent(found[1])); } catch (e) { /* a malformed fragment is ignored */ }
  history.replaceState(null, '', location.pathname + location.search);
}

/* Builds an element; text goes in as text nodes, so nothing a patient writes is ever read as markup. */
function h(tag, attrs, kids) {
  var node = document.createElement(tag);
  Object.keys(attrs || {}).forEach(function (name) {
    var value = attrs[name];
    if (name.indexOf('on') === 0) node.addEventListener(name.slice(2), value);
    else if (name === 'text') node.textContent = value;
    else if (value !== false && value !== null && value !== undefined) node.setAttribute(name, value === true ? '' : String(value));
  });
  (kids || []).forEach(function (kid) {
    if (kid === null || kid === undefined || kid === false) return;
    node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
  });
  return node;
}
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
function $(id) { return document.getElementById(id); }

function showGate(message) {
  if ($('gate')) { $('gate-note').textContent = message || ''; return; }
  var input = h('input', { class: 'field', id: 'gate-token', type: 'password', autocomplete: 'off', required: true });
  var note = h('div', { class: 'err', id: 'gate-note', role: 'alert', text: message || '' });
  var form = h('form', { class: 'gate card', onsubmit: function (event) {
    event.preventDefault();
    var value = input.value.trim();
    if (!value) return;
    setToken(value);
    var back = $('gate');
    if (back) back.parentNode.removeChild(back);
    if (onReady) onReady();
  } }, [
    h('h2', { text: 'Simulator token' }),
    h('p', { class: 'muted', text: 'These pages drive a demo with fictional patients. Enter the mocks simulator token (MOCKS_SIMULATOR_TOKEN) to continue. It stays in this tab only.' }),
    h('label', { for: 'gate-token', text: 'Token' }),
    input,
    note,
    h('button', { class: 'btn primary', type: 'submit', text: 'Continue' }),
  ]);
  document.body.appendChild(h('div', { class: 'gate-back', id: 'gate' }, [form]));
  input.focus();
}

/* Every call to the simulator API carries the token. A refused token clears it and asks again. */
function api(path, options) {
  var opts = options || {};
  var headers = { authorization: 'Bearer ' + getToken() };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return fetch('/sim/api' + path, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  }).then(function (res) {
    if (res.status === 401) {
      clearToken();
      showGate('That token was not accepted.');
      throw new Error('unauthorized');
    }
    return res.text().then(function (text) {
      var data = null;
      try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
      return { status: res.status, ok: res.ok, data: data };
    });
  });
}

function boot(start) {
  onReady = start;
  takeFragmentToken();
  if (getToken()) start(); else showGate('');
}

function time12(hhmm) {
  var parts = hhmm.split(':');
  var hour = Number(parts[0]);
  return (hour % 12 || 12) + ':' + parts[1] + ' ' + (hour >= 12 ? 'pm' : 'am');
}
`;

export interface PageParts {
  title: string;
  active: 'sim' | 'book' | 'call' | 'reviews' | 'social' | 'ads';
  css: string;
  body: string;
  script: string;
}

/** The whole document: head with the viewport and both colour schemes, the top bar and navigation, then the page. */
export function shell(parts: PageParts): string {
  const link = (href: string, key: PageParts['active'], text: string): string =>
    `<a href="${href}"${parts.active === key ? ' aria-current="page"' : ''}>${text}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<title>${parts.title}</title>
<style>${TOKENS}${BASE_CSS}${parts.css}</style>
</head>
<body>
<header class="top">
  <div class="brand">Medical RevOps<small>Atlantic Dental demo</small></div>
  <nav class="nav" aria-label="Demo pages">${link('/sim', 'sim', 'Patient simulator')}${link('/sim/book', 'book', 'Dentrix appointment book')}${link('/sim/call', 'call', 'Calls')}${link('/sim/reviews', 'reviews', 'Reviews')}${link('/sim/social', 'social', 'Social')}${link('/sim/ads', 'ads', 'Ad lead')}</nav>
  <div class="demo">Fictional patients only</div>
</header>
${parts.body}
<script>${SHARED_JS}${parts.script}</script>
</body>
</html>
`;
}

const SIM_CSS = String.raw`
.sim { display: grid; grid-template-columns: 340px minmax(0, 1fr); gap: 16px; align-items: start; }
.picker { padding: 14px; display: grid; gap: 10px; }
.plist { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; max-height: 420px; overflow: auto; }
.prow {
  width: 100%; text-align: left; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface); cursor: pointer; display: grid; gap: 1px;
}
.prow[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-50); }
.prow small { color: var(--muted); overflow-wrap: anywhere; }
.convo { display: grid; grid-template-rows: auto auto auto; min-width: 0; }
.convo-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 12px 14px; border-bottom: 1px solid var(--border); }
.who { font-weight: 600; overflow-wrap: anywhere; }
.seg { display: inline-flex; border: 1px solid var(--border); border-radius: 999px; overflow: hidden; }
.seg button { min-height: 36px; padding: 0 16px; border: 0; background: var(--surface); cursor: pointer; font-weight: 600; color: var(--muted); }
.seg button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); }
.thread { padding: 14px; display: flex; flex-direction: column; gap: 10px; height: min(56vh, 520px); overflow: auto; background: var(--bg); }
.empty { margin: auto; text-align: center; color: var(--muted); max-width: 32ch; }
.msg { max-width: min(82%, 560px); padding: 8px 12px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--surface); overflow-wrap: anywhere; white-space: pre-wrap; }
.msg.from-patient { align-self: flex-end; background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.msg.from-practice { align-self: flex-start; }
.msg .subject { font-weight: 700; margin-bottom: 2px; }
.msg .meta { display: block; margin-top: 4px; font-size: 12px; opacity: 0.8; white-space: normal; }
.msg.bad { border-color: var(--danger); background: var(--danger-50); color: var(--text); }
.composer { padding: 12px 14px; display: grid; gap: 8px; border-top: 1px solid var(--border); }
.composer textarea { min-height: 84px; resize: vertical; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.row .grow { flex: 1 1 200px; }
@media (max-width: 760px) {
  .sim { grid-template-columns: 1fr; }
  .plist { max-height: 200px; }
  .thread { height: 52vh; }
  .msg { max-width: 92%; }
}
`;

const SIM_BODY = String.raw`
<main class="page sim">
  <section class="card picker" aria-labelledby="pick-h">
    <h2 id="pick-h">Who is writing?</h2>
    <label class="muted" for="q">Search by name, phone or email</label>
    <input class="field" id="q" type="search" autocomplete="off" placeholder="Search patients">
    <ul class="plist" id="plist"></ul>
    <button class="btn" id="new-party" type="button" aria-pressed="false">New number / new email</button>
  </section>
  <section class="card convo" aria-labelledby="who">
    <div class="convo-head">
      <div class="who" id="who">Pick a patient to start</div>
      <div class="seg" role="group" aria-label="Channel">
        <button type="button" id="ch-sms" aria-pressed="true">SMS</button>
        <button type="button" id="ch-email" aria-pressed="false">Email</button>
      </div>
      <div class="row">
        <button class="btn" id="photo-consent" type="button" disabled>Sign photo consent</button>
        <span class="muted" id="consent-note" role="status"></span>
      </div>
    </div>
    <div class="thread" id="thread" role="log" aria-live="polite"></div>
    <form class="composer" id="composer" autocomplete="off">
      <div class="row" id="party-row" hidden>
        <label class="muted" for="party" id="party-label">Phone number</label>
        <input class="field grow" id="party" type="text" inputmode="tel" placeholder="+1 602 555 0142">
      </div>
      <div id="email-fields" hidden>
        <input class="field" id="subject" type="text" maxlength="200" placeholder="Subject" aria-label="Subject">
        <label class="row muted"><input type="checkbox" id="reply" checked> Reply in the existing thread</label>
      </div>
      <textarea class="field" id="text" placeholder="Write as the patient" aria-label="Message"></textarea>
      <div class="row">
        <button class="btn primary" id="send" type="submit">Send</button>
        <span class="err grow" id="err" role="alert"></span>
      </div>
    </form>
  </section>
</main>
`;

const SIM_JS = String.raw`
var practice = null;
var zone = 'America/Phoenix'; /* until /practice answers with the zone the book uses */
var state = { patient: null, custom: false, channel: 'sms', shown: '', ticket: 0, fillSubject: false };

function partyFor() {
  if (state.custom) {
    var typed = $('party').value.trim();
    return state.channel === 'sms' ? toE164(typed) : typed;
  }
  if (!state.patient) return '';
  return (state.channel === 'sms' ? state.patient.phone : state.patient.email) || '';
}

/* A typed number may be written the way people write it; the server still checks the result. */
function toE164(value) {
  var compact = value.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{6,14}$/.test(compact)) return compact;
  var digits = compact.replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.charAt(0) === '1') return '+' + digits;
  return compact;
}

function stamp(iso) {
  var when = new Date(iso);
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: zone }) + ', ' +
    when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
}

function renderWho() {
  var who = $('who');
  var party = partyFor();
  if (state.custom) who.textContent = 'New ' + (state.channel === 'sms' ? 'number' : 'address') + (party ? ': ' + party : '');
  else if (state.patient) who.textContent = state.patient.name + (party ? ' · ' + party : ' · nothing on file for this channel');
  else who.textContent = 'Pick a patient to start';
  $('party-row').hidden = !state.custom;
  $('party-label').textContent = state.channel === 'sms' ? 'Phone number' : 'Email address';
  $('party').placeholder = state.channel === 'sms' ? '+1 602 555 0142' : 'name@example.com';
  $('text').placeholder = composerPlaceholder();
  $('email-fields').hidden = state.channel !== 'email';
  $('ch-sms').setAttribute('aria-pressed', String(state.channel === 'sms'));
  $('ch-email').setAttribute('aria-pressed', String(state.channel === 'email'));
  $('new-party').setAttribute('aria-pressed', String(state.custom));
  $('photo-consent').disabled = state.custom || !state.patient;
  var ready = state.custom ? true : Boolean(party);
  $('send').disabled = !ready;
  $('text').disabled = !ready;
}

function composerPlaceholder() {
  if (!practice) return 'Write as the patient';
  return 'Write as the patient to ' + practice.name + ' (' + (state.channel === 'sms' ? practice.sms_number : practice.email) + ')';
}

function messageNode(message) {
  var fromPatient = message.direction === 'inbound';
  var bad = message.status === 'failed' || message.status === 'bounced';
  var kids = [];
  if (message.subject) kids.push(h('div', { class: 'subject', text: message.subject }));
  kids.push(message.body);
  var status = fromPatient ? '' : ' · ' + message.status;
  kids.push(h('span', { class: 'meta', text: (fromPatient ? 'Patient' : 'Practice') + ' · ' + stamp(message.at) + status }));
  return h('div', { class: 'msg ' + (fromPatient ? 'from-patient' : 'from-practice') + (bad ? ' bad' : '') }, kids);
}

var lastMessages = [];
function renderThread(messages) {
  var key = messages.map(function (m) { return m.id + ':' + m.status; }).join('|');
  if (key === state.shown) return;
  state.shown = key;
  lastMessages = messages;
  var box = $('thread');
  var pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  clear(box);
  if (messages.length === 0) box.appendChild(h('div', { class: 'empty', text: 'No messages yet. Write as the patient below, then watch what the practice sends back.' }));
  messages.forEach(function (m) { box.appendChild(messageNode(m)); });
  if (pinned || messages.length === 0) box.scrollTop = box.scrollHeight;
}

function loadThread() {
  var party = partyFor();
  if (!party) { renderThread([]); return Promise.resolve(); }
  var ticket = ++state.ticket;
  return api('/thread?channel=' + state.channel + '&party=' + encodeURIComponent(party)).then(function (res) {
    if (ticket !== state.ticket || !res.ok || !res.data) return;
    renderThread(res.data.messages);
    /* Once per switch to Email, from this thread's last email, so a reply keeps its subject. */
    if (state.fillSubject && state.channel === 'email') {
      state.fillSubject = false;
      fillSubject();
    }
  });
}

function fillSubject() {
  if (!$('reply').checked || $('subject').value) return;
  var parent = lastWithId();
  if (parent && parent.subject) $('subject').value = /^re:/i.test(parent.subject) ? parent.subject : 'Re: ' + parent.subject;
}

function resetThread() {
  state.shown = '#';
  state.ticket += 1;
  $('err').textContent = '';
  renderWho();
  loadThread();
}

function choose(patient) {
  state.patient = patient;
  state.custom = false;
  state.channel = patient.phone ? 'sms' : 'email';
  state.fillSubject = state.channel === 'email';
  $('subject').value = ''; /* the last patient's subject is not this one's */
  $('consent-note').textContent = '';
  highlight();
  resetThread();
}

function highlight() {
  Array.prototype.forEach.call($('plist').querySelectorAll('button'), function (button) {
    button.setAttribute('aria-pressed', String(!state.custom && state.patient !== null && button.dataset.id === state.patient.id));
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

function fieldLabel(name) {
  var labels = { from: state.channel === 'sms' ? 'number' : 'address', body: 'message', text: 'message', subject: 'subject', in_reply_to: 'reply link' };
  return labels[name] || 'message';
}

function lastWithId() {
  for (var i = lastMessages.length - 1; i >= 0; i -= 1) if (lastMessages[i].message_id) return lastMessages[i];
  return null;
}

function send(event) {
  event.preventDefault();
  var party = partyFor();
  var text = $('text').value;
  var payload;
  if (state.channel === 'sms') {
    payload = { from: party, body: text };
  } else {
    payload = { from: party, subject: $('subject').value, text: text };
    var parent = $('reply').checked ? lastWithId() : null;
    if (parent) payload.in_reply_to = parent.message_id;
  }
  $('send').disabled = true;
  $('err').textContent = '';
  api('/' + state.channel, { method: 'POST', body: payload }).then(function (res) {
    if (res.ok) {
      $('text').value = '';
      if (state.channel === 'email' && payload.in_reply_to === undefined) $('subject').value = '';
      return loadThread();
    }
    if (res.status === 400 && res.data && res.data.fields) $('err').textContent = 'Not sent. Check the ' + res.data.fields.map(fieldLabel).join(' and ') + '.';
    else $('err').textContent = 'Not sent (error ' + res.status + ').';
  }).catch(function () {
    if (getToken()) $('err').textContent = 'Not sent. The mocks could not be reached.';
  }).then(function () { renderWho(); });
}

/* The patient signs the practice's photo and marketing consent today, as the form at the desk would (FD-75). */
function signPhotoConsent() {
  if (!state.patient || state.custom) return;
  var who = state.patient;
  $('photo-consent').disabled = true;
  $('consent-note').textContent = '';
  api('/patients/' + encodeURIComponent(who.id) + '/photo-consent', { method: 'POST' }).then(function (res) {
    if (state.patient !== who) return;
    $('consent-note').textContent = res.ok ? 'Photo consent signed today.' : 'Not signed (error ' + res.status + ').';
  }).catch(function () {
    if (getToken()) $('consent-note').textContent = 'Not signed. The mocks could not be reached.';
  }).then(function () { renderWho(); });
}

function setChannel(channel) {
  state.channel = channel;
  state.fillSubject = channel === 'email';
  resetThread();
}

function start() {
  var timer = 0;
  $('q').addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(loadPatients, 200);
  });
  $('ch-sms').addEventListener('click', function () { setChannel('sms'); });
  $('ch-email').addEventListener('click', function () { setChannel('email'); });
  $('new-party').addEventListener('click', function () {
    state.custom = true;
    state.patient = null;
    highlight();
    resetThread();
    $('party').focus();
  });
  $('party').addEventListener('change', resetThread);
  $('composer').addEventListener('submit', send);
  $('photo-consent').addEventListener('click', signPhotoConsent);
  renderWho();
  renderThread([]);
  api('/practice').then(function (res) {
    if (!res.ok || !res.data) return;
    practice = res.data;
    if (practice.time_zone) zone = practice.time_zone;
    renderWho();
    state.shown = '#';
    renderThread(lastMessages);
  });
  loadPatients();
  /* The thread refreshes every 2 seconds while the page is visible. */
  setInterval(function () {
    if (document.visibilityState === 'visible' && getToken()) loadThread().catch(function () { /* the next tick tries again */ });
  }, 2000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && getToken()) loadThread().catch(function () { /* the next tick tries again */ });
  });
}

boot(start);
`;

/** `GET /sim`. */
export const SIM_PAGE = shell({ title: 'Patient simulator · Medical RevOps', active: 'sim', css: SIM_CSS, body: SIM_BODY, script: SIM_JS });
