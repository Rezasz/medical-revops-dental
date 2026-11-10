import { shell } from './page.js';

// The Dentrix appointment book page (spec 6.2): a day view with one column per provider, the blocks shaded by kind,
// held emergency reserves with their release time, visits tagged by who booked them, and the day's incomplete notes
// with a Sign button (a mocks-only action: the app itself only ever asks staff to sign in Dentrix). Patient names are
// fictional and appear on this page only; they are built with textContent.

const BOOK_CSS = String.raw`
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-bottom: 12px; }
.bar h1 { font-size: 18px; margin-right: auto; }
.bar .btn { min-height: 40px; padding: 0 12px; }
.bar input[type="date"] { width: auto; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 0 0 12px; padding: 0; list-style: none; font-size: 13px; color: var(--muted); }
.legend li { display: inline-flex; align-items: center; gap: 6px; }
.swatch { width: 14px; height: 14px; border-radius: 4px; border: 1px solid var(--border); }
.notice { padding: 10px 14px; margin-bottom: 12px; color: var(--muted); }
.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; align-items: start; }
.col { overflow: hidden; }
.col header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--border); }
.col header span { color: var(--muted); font-size: 13px; }
.grid { position: relative; margin: 0 8px 8px 0; }
.hr { position: absolute; left: 0; right: 0; border-top: 1px solid var(--border); }
.hr span { position: absolute; top: 2px; left: 6px; font-size: 11px; color: var(--muted); }
.blk { position: absolute; left: 48px; right: 0; border-radius: 6px; border: 1px solid transparent; padding: 3px 6px; overflow: hidden; font-size: 12px; font-weight: 600; }
.blk .lbl { display: block; max-width: 38%; line-height: 1.25; }
.blk .hold { display: block; font-weight: 500; }
.k-major_production { background: var(--accent-50); color: var(--accent-text); border-color: var(--accent); }
.k-restorative { background: var(--accent-2-50); color: var(--accent-2-text); border-color: var(--accent-2); }
.k-emergency_reserve { background: var(--warning-50); color: var(--warning); border-color: var(--warning); }
.k-hygiene { background: var(--success-50); color: var(--success); border-color: var(--success); }
.k-lunch { background: var(--surface-2); color: var(--muted); border-color: var(--border); }
.blk.released { border-style: dashed; }
.appt {
  position: absolute; border-radius: 6px; padding: 2px 6px; overflow: hidden; font-size: 12px; line-height: 1.25;
  background: var(--surface); border: 1px solid var(--text); box-shadow: var(--shadow);
}
.appt b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.appt .sub { display: flex; gap: 4px; align-items: center; color: var(--muted); white-space: nowrap; overflow: hidden; }
.appt.cancelled { opacity: 0.7; border-style: dashed; border-color: var(--muted); }
.appt.cancelled b, .appt.cancelled .sub .what { text-decoration: line-through; }
.appt.no_show { border-color: var(--danger); }
.appt.completed { border-color: var(--border); }
.tag { font-size: 10px; font-weight: 700; padding: 0 6px; border-radius: 999px; }
.tag.assistant { background: var(--accent-2); color: var(--on-accent); }
.tag.online { background: var(--accent); color: var(--on-accent); }
.now { position: absolute; left: 40px; right: 0; border-top: 2px solid var(--danger); z-index: 2; }
.now::before { content: ""; position: absolute; left: -5px; top: -5px; width: 8px; height: 8px; border-radius: 50%; background: var(--danger); }
.notes { margin-top: 20px; padding: 14px; }
.notes ul { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
.notes li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); }
.notes li .who { flex: 1 1 220px; }
.notes .note { color: var(--muted); font-size: 13px; }
@media (max-width: 760px) {
  .cols { grid-template-columns: 1fr; }
  .bar h1 { flex: 1 1 100%; }
}
`;

const BOOK_BODY = String.raw`
<main class="page">
  <div class="bar">
    <h1 id="day-title">Appointment book</h1>
    <button class="btn" id="prev" type="button" aria-label="Previous day">&lsaquo;</button>
    <input class="field" id="date" type="date" aria-label="Day">
    <button class="btn" id="next" type="button" aria-label="Next day">&rsaquo;</button>
    <button class="btn" id="today" type="button">Today</button>
  </div>
  <ul class="legend" id="legend" aria-label="Block kinds"></ul>
  <div class="card notice" id="notice" hidden></div>
  <div class="cols" id="cols"></div>
  <section class="card notes" aria-labelledby="notes-h">
    <h2 id="notes-h">Incomplete notes</h2>
    <p class="muted" id="notes-help">Signing is a Dentrix action. The assistant and the app never sign; they only ask staff to sign in Dentrix.</p>
    <div class="err" id="notes-err" role="alert"></div>
    <ul id="notes"></ul>
  </section>
</main>
`;

const BOOK_JS = String.raw`
var KINDS = [
  ['major_production', 'Major production'],
  ['restorative', 'Restorative'],
  ['emergency_reserve', 'Emergency reserve'],
  ['hygiene', 'Hygiene'],
  ['lunch', 'Lunch'],
];
var KIND_LABEL = {};
KINDS.forEach(function (k) { KIND_LABEL[k[0]] = k[1]; });
var STATUS_LABEL = { scheduled: 'Scheduled', confirmed: 'Confirmed', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No show' };
var PX_PER_MIN = 1.4;
var state = { date: null, shown: '', ticket: 0 };

function minutes(hhmm) { var p = hhmm.split(':'); return Number(p[0]) * 60 + Number(p[1]); }

function addDay(date, n) {
  var d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function longDate(date) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
function shortDate(date) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
function words(text) { var s = text.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); }

function hourLabel(hour) { return (hour % 12 || 12) + ' ' + (hour >= 12 ? 'pm' : 'am'); }

/* Visits that overlap in time share the width of the lane instead of covering each other. */
function lanes(appointments) {
  var ends = [];
  var placed = appointments.map(function (a) {
    var start = minutes(a.start);
    var lane = 0;
    while (lane < ends.length && ends[lane] > start) lane += 1;
    ends[lane] = minutes(a.end);
    return { appt: a, lane: lane };
  });
  return { placed: placed, count: Math.max(1, ends.length) };
}

function blockNode(b, top, height) {
  var label = h('span', { class: 'lbl', text: KIND_LABEL[b.kind] + ' ' + time12(b.start) + '-' + time12(b.end) });
  var kids = [label];
  var released = b.kind === 'emergency_reserve' && !b.held;
  if (b.kind === 'emergency_reserve' && b.hold_until) kids.push(h('span', { class: 'lbl hold', text: b.held ? 'Held until ' + time12(b.hold_until) : 'Released' }));
  var node = h('div', { class: 'blk k-' + b.kind + (released ? ' released' : ''), title: KIND_LABEL[b.kind] }, kids);
  node.style.top = top + 'px';
  node.style.height = height + 'px';
  return node;
}

function apptNode(a, top, height, lane, count) {
  var tag = a.booked_by === 'assistant' ? 'by assistant' : a.booked_by === 'online' ? 'online' : '';
  var sub = [h('span', { class: 'what', text: words(a.type) }), h('span', { text: STATUS_LABEL[a.status] || a.status })];
  if (tag) sub.push(h('span', { class: 'tag ' + a.booked_by, text: tag }));
  var node = h('div', { class: 'appt ' + a.status }, [h('b', { text: time12(a.start) + ' ' + a.patient_name }), h('div', { class: 'sub' }, sub)]);
  /* Visits sit in the right 60% of the day, beside the blocks' labels; overlapping ones split that width. */
  node.style.top = top + 'px';
  node.style.height = Math.max(height - 1, 18) + 'px';
  node.style.left = 'calc(48px + (100% - 48px) * (0.4 + 0.6 * ' + (lane / count) + '))';
  node.style.width = 'calc((100% - 48px) * 0.6 / ' + count + ' - 3px)';
  return node;
}

function column(day, provider, lo, hi) {
  var grid = h('div', { class: 'grid' });
  grid.style.height = (hi - lo) * PX_PER_MIN + 'px';
  for (var m = lo; m < hi; m += 60) {
    var line = h('div', { class: 'hr' }, [h('span', { text: hourLabel(m / 60) })]);
    line.style.top = (m - lo) * PX_PER_MIN + 'px';
    grid.appendChild(line);
  }
  provider.blocks.forEach(function (b) {
    grid.appendChild(blockNode(b, (minutes(b.start) - lo) * PX_PER_MIN, (minutes(b.end) - minutes(b.start)) * PX_PER_MIN));
  });
  var laid = lanes(provider.appointments);
  laid.placed.forEach(function (p) {
    grid.appendChild(apptNode(p.appt, (minutes(p.appt.start) - lo) * PX_PER_MIN, (minutes(p.appt.end) - minutes(p.appt.start)) * PX_PER_MIN, p.lane, laid.count));
  });
  if (day.now_local && minutes(day.now_local) >= lo && minutes(day.now_local) <= hi) {
    var now = h('div', { class: 'now', title: 'Now, ' + time12(day.now_local) });
    now.style.top = (minutes(day.now_local) - lo) * PX_PER_MIN + 'px';
    grid.appendChild(now);
  }
  return h('section', { class: 'card col', 'aria-label': provider.name }, [
    h('header', {}, [h('h2', { text: provider.name }), h('span', { text: provider.kind === 'dentist' ? 'Dentist' : 'Hygienist' })]),
    grid,
  ]);
}

function render(day) {
  state.date = day.date;
  $('date').value = day.date;
  $('day-title').textContent = longDate(day.date);

  var all = [];
  day.providers.forEach(function (p) {
    p.blocks.forEach(function (b) { all.push(minutes(b.start), minutes(b.end)); });
    p.appointments.forEach(function (a) { all.push(minutes(a.start), minutes(a.end)); });
  });
  var lo = Math.min(7 * 60, all.length ? Math.floor(Math.min.apply(null, all) / 60) * 60 : 7 * 60);
  var hi = Math.max(17 * 60, all.length ? Math.ceil(Math.max.apply(null, all) / 60) * 60 : 17 * 60);

  var visits = day.providers.reduce(function (n, p) { return n + p.appointments.length; }, 0);
  var blocks = day.providers.reduce(function (n, p) { return n + p.blocks.length; }, 0);
  var notice = $('notice');
  notice.hidden = blocks > 0;
  if (blocks === 0) notice.textContent = visits > 0 ? 'The practice is closed this day, so there are no blocks. The visits Dentrix has on file are shown.' : 'The practice is closed this day. Nothing is scheduled.';

  var cols = $('cols');
  clear(cols);
  day.providers.forEach(function (p) { cols.appendChild(column(day, p, lo, hi)); });

  var names = {};
  day.providers.forEach(function (p) { names[p.id] = p.name; });
  var list = $('notes');
  clear(list);
  if (day.incomplete_notes.length === 0) list.appendChild(h('li', { class: 'muted', text: 'Every note is complete.' }));
  day.incomplete_notes.forEach(function (n) {
    var button = h('button', { class: 'btn primary', type: 'button', text: 'Sign', 'aria-label': 'Sign the note for ' + n.patient_name, onclick: function () { sign(n.id, button); } });
    list.appendChild(h('li', {}, [
      h('div', { class: 'who' }, [h('strong', { text: n.patient_name }), h('div', { class: 'note', text: (names[n.provider_id] || 'Provider') + ' · visit ' + shortDate(n.appointment_date) })]),
      h('span', { class: 'pill', text: n.kind === 'signature' ? 'Missing signature' : 'Missing procedure note' }),
      button,
    ]));
  });
}

function load() {
  var ticket = ++state.ticket;
  var query = state.date ? '?date=' + encodeURIComponent(state.date) : '';
  return api('/book' + query).then(function (res) {
    if (ticket !== state.ticket) return;
    if (!res.ok || !res.data) { $('notice').hidden = false; $('notice').textContent = 'The book could not be loaded (error ' + res.status + ').'; return; }
    /* Only a changed day is drawn again, so a refresh never moves the page under the reader. */
    var key = JSON.stringify(res.data);
    if (key === state.shown) return;
    state.shown = key;
    render(res.data);
  });
}

function go(date) {
  state.date = date;
  state.shown = '';
  load();
}

function sign(id, button) {
  button.disabled = true;
  $('notes-err').textContent = '';
  api('/notes/' + encodeURIComponent(id) + '/sign', { method: 'POST' }).then(function (res) {
    if (!res.ok && res.status !== 404) $('notes-err').textContent = 'The note could not be signed (error ' + res.status + ').';
    state.shown = '';
    return load();
  }).catch(function () { button.disabled = false; });
}

function start() {
  var legend = $('legend');
  KINDS.forEach(function (k) {
    var swatch = h('span', { class: 'swatch k-' + k[0] });
    legend.appendChild(h('li', {}, [swatch, k[1]]));
  });
  legend.appendChild(h('li', {}, [h('span', { class: 'tag assistant', text: 'by assistant' }), 'booked by the assistant']));
  legend.appendChild(h('li', {}, [h('span', { class: 'tag online', text: 'online' }), 'booked online']));
  $('date').addEventListener('change', function () { if ($('date').value) go($('date').value); });
  $('prev').addEventListener('click', function () { if (state.date) go(addDay(state.date, -1)); });
  $('next').addEventListener('click', function () { if (state.date) go(addDay(state.date, 1)); });
  $('today').addEventListener('click', function () { go(null); });
  load();
  /* The book refreshes every 3 seconds while the page is visible, so a booking the assistant makes shows up. */
  setInterval(function () {
    if (document.visibilityState === 'visible' && getToken()) load().catch(function () { /* the next tick tries again */ });
  }, 3000);
}

boot(start);
`;

/** `GET /sim/book`. */
export const BOOK_PAGE = shell({ title: 'Appointment book · Medical RevOps', active: 'book', css: BOOK_CSS, body: BOOK_BODY, script: BOOK_JS });
