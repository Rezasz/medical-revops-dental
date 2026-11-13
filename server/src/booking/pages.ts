// The online booking page, the lead form pages and the embed (FD-69, spec §6.9, D8), on the site host.
//
// `/book` and `/forms/:key` are FD-67's frame around a tool their script fills from the public APIs (same origin, no
// cookies). With `?embed=1` they are the tool alone, for an iframe on a listed site; `host` is read only when it is one
// of `site_embed_origins`, and it is the one origin the page posts `{ type: 'mr:size', height }` to. These pages, and
// the widget, send `frame-ancestors 'self'` plus that list; every other page keeps `'none'`.
//
// `/embed.js` (at most 4 KB, `Cross-Origin-Resource-Policy: cross-origin`) runs on the other site: a chat bubble that
// opens the widget, `[data-mr-book]` opening /book in an overlay, and `<div data-mr-form="key">` holding that form. It
// carries the host page's UTM and click id into each frame, and takes a height only from the site's own origin, for
// the frame that sent it.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppDeps } from '../deps.js';
import { FIELD_LABELS, FORM_KEY, MESSAGE_HINT } from '../forms/fields.js';
import { formByKey } from '../forms/store.js';
import { readablePhone } from '../lib/phone.js';
import { getPracticeProfile } from '../practice/profile.js';
import { siteOrigin } from '../site/host.js';
import { renderToolPage } from '../site/html.js';
import { ASSETS_VERSION, PAGE_CSP, pageHeaders, sendSiteNotFound } from '../site/routes.js';
import { getSiteTheme, navOf } from '../site/store.js';
import { embedHost, framedBy, getEmbedOrigins } from './embed.js';

const PAGE_LIMIT = { max: 300, timeWindow: '1 minute' };
const ASSET_CACHE = 'public, max-age=86400';
/** The embed's script is fetched by other sites' pages: an hour, so a change reaches them the same day. */
const EMBED_CACHE = 'public, max-age=3600';
const RED_FLAG = 'Swelling that affects breathing or swallowing, heavy bleeding, or a high fever? Call 911 or go to the nearest emergency room.';

/** Posts the page's height to the listed host that framed it, and to nobody else. */
const SIZE_JS = String.raw`
  function postSize(root) {
    var host = root.getAttribute('data-host');
    if (!host || window.parent === window) return;
    var send = function () { window.parent.postMessage({ type: 'mr:size', height: Math.ceil(document.documentElement.scrollHeight) }, host); };
    if (window.ResizeObserver) new ResizeObserver(send).observe(document.body);
    send();
  }`;

const HELPERS_JS = String.raw`
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function attribution() {
    var v = {};
    var q = new URLSearchParams(window.location.search);
    ['utm_source', 'utm_medium', 'utm_campaign', 'click_id'].forEach(function (k) { var x = q.get(k); if (x && /^[A-Za-z0-9_.:-]{1,64}$/.test(x)) v[k] = x; });
    return v;
  }
  function api(method, url, body) {
    return fetch(url, { method: method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; }); });
  }`;

/** /book: type cards, a week strip with times, the person's fields, then the hold's countdown and its answer. */
export const BOOK_JS = String.raw`(function () {
  'use strict';
  var root = document.querySelector('[data-tool="book"]');
  if (!root) return;
  var practice = root.getAttribute('data-practice') || '';
  var phone = root.getAttribute('data-phone-label') || '';
  var RED_FLAG = ${JSON.stringify(RED_FLAG)};
  ${HELPERS_JS}
  ${SIZE_JS}
  var LABELS = { first_name: 'First name', last_name: 'Last name', date_of_birth: 'Date of birth', phone: 'Mobile phone', email: 'Email (optional)', consent: 'Consent' };
  var poll = null;
  function clear() {
    if (poll) clearTimeout(poll);
    poll = null;
    root.textContent = '';
    // Each step starts at the top of the tool, not where the last one was scrolled to (the site's header is sticky).
    if (!document.body.classList.contains('embedded')) window.scrollTo(0, 0);
  }
  function note(text, cls) { var p = el('p', { class: cls || 'tool-note' }, text); root.appendChild(p); return p; }
  function callLine() { note("Didn't get a text? Call " + phone + '.', 'tool-call'); }
  function fail(r) {
    if (r.status === 429) return (r.body && r.body.message) || ('Too many requests — please call ' + phone + '.');
    return 'Something went wrong. Please call ' + phone + '.';
  }

  function types() {
    clear();
    note('Loading…');
    api('GET', '/api/public/booking/types').then(function (r) {
      clear();
      if (r.status !== 200 || !r.body.types || r.body.types.length === 0) { note('Online booking is not open right now. Please call ' + phone + '.'); return; }
      root.appendChild(el('h2', {}, 'What kind of visit?'));
      var list = el('div', { class: 'tool-cards', role: 'list' });
      r.body.types.forEach(function (t) {
        var b = el('button', { type: 'button', class: 'tool-card', role: 'listitem' });
        b.appendChild(el('strong', {}, t.label));
        b.appendChild(el('span', {}, t.minutes + ' min'));
        b.addEventListener('click', function () { slots(t, null); });
        list.appendChild(b);
      });
      root.appendChild(list);
    }, function () { clear(); note(fail({ status: 0 })); });
  }

  function dayAfter(d) { return new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10); }

  function slots(type, from) {
    clear();
    note('Finding times…');
    api('POST', '/api/public/booking/slots', from ? { type: type.type, from: from } : { type: type.type }).then(function (r) {
      clear();
      root.appendChild(el('h2', {}, type.label));
      if (type.emergency) note(RED_FLAG, 'tool-alert');
      var list = (r.body && r.body.slots) || [];
      if (r.status !== 200) { note(fail(r)); return; }
      if (list.length === 0) { note('No open times in the next two weeks. Please call ' + phone + '.'); return; }
      var days = [];
      list.forEach(function (s) { if (days.indexOf(s.date) < 0) days.push(s.date); });
      var strip = el('div', { class: 'tool-days', role: 'group', 'aria-label': 'Days' });
      var times = el('div', { class: 'tool-times', role: 'group', 'aria-label': 'Times' });
      function show(day) {
        Array.prototype.forEach.call(strip.children, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-day') === day ? 'true' : 'false'); });
        times.textContent = '';
        list.filter(function (s) { return s.date === day; }).forEach(function (s) {
          var b = el('button', { type: 'button', class: 'tool-time' }, s.label.split(' at ')[1] || s.label);
          b.setAttribute('aria-label', s.label);
          b.addEventListener('click', function () { person(type, s); });
          times.appendChild(b);
        });
      }
      days.forEach(function (d) {
        var first = list.filter(function (s) { return s.date === d; })[0];
        var b = el('button', { type: 'button', class: 'tool-day', 'data-day': d }, first.label.split(' at ')[0]);
        b.addEventListener('click', function () { show(d); });
        strip.appendChild(b);
      });
      root.appendChild(strip);
      root.appendChild(times);
      show(days[0]);
      var later = el('button', { type: 'button', class: 'btn btn-ghost' }, 'Later dates');
      later.addEventListener('click', function () { slots(type, dayAfter(days[days.length - 1])); });
      var back = el('button', { type: 'button', class: 'btn btn-ghost' }, 'Another visit type');
      back.addEventListener('click', types);
      var row = el('div', { class: 'tool-row' });
      row.appendChild(later);
      row.appendChild(back);
      root.appendChild(row);
    }, function () { clear(); note(fail({ status: 0 })); });
  }

  function field(form, name, type, attrs) {
    var id = 'b-' + name;
    var wrap = el('div', { class: 'tool-field' });
    wrap.appendChild(el('label', { for: id }, LABELS[name]));
    var input = el('input', Object.assign({ id: id, name: name, type: type }, attrs || {}));
    wrap.appendChild(input);
    form.appendChild(wrap);
    return input;
  }

  function person(type, slot) {
    clear();
    root.appendChild(el('h2', {}, slot.label));
    var form = el('form', { class: 'tool-form', novalidate: '' });
    field(form, 'first_name', 'text', { required: '', maxlength: '40', autocomplete: 'given-name' });
    field(form, 'last_name', 'text', { required: '', maxlength: '40', autocomplete: 'family-name' });
    field(form, 'date_of_birth', 'date', { required: '', autocomplete: 'bday' });
    field(form, 'phone', 'tel', { required: '', autocomplete: 'tel', inputmode: 'tel' });
    field(form, 'email', 'email', { autocomplete: 'email', maxlength: '254' });
    var trap = el('div', { class: 'visually-hidden', 'aria-hidden': 'true' });
    trap.appendChild(el('label', { for: 'b-website' }, 'Website'));
    trap.appendChild(el('input', { id: 'b-website', name: 'website', type: 'text', tabindex: '-1', autocomplete: 'off' }));
    form.appendChild(trap);
    var consent = el('label', { class: 'tool-consent' });
    var box = el('input', { type: 'checkbox', name: 'consent', required: '' });
    consent.appendChild(box);
    consent.appendChild(document.createTextNode(' I agree to texts from ' + practice + ' about this visit. Msg & data rates may apply. Reply STOP to opt out.'));
    form.appendChild(consent);
    var err = el('p', { class: 'tool-error', role: 'alert' });
    form.appendChild(err);
    var send = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Hold this time');
    form.appendChild(send);
    var back = el('button', { type: 'button', class: 'btn btn-ghost' }, 'Pick another time');
    back.addEventListener('click', function () { slots(type, null); });
    form.appendChild(back);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = {};
      ['first_name', 'last_name', 'date_of_birth', 'phone', 'email', 'website'].forEach(function (k) { var x = form.elements[k].value.trim(); if (x !== '') v[k] = x; });
      if (!box.checked) { err.textContent = 'Please tick the box to agree to texts.'; return; }
      v.slot_token = slot.slot_token;
      v.consent = true;
      v.utm = attribution();
      send.disabled = true;
      api('POST', '/api/public/booking/holds', v).then(function (r) {
        send.disabled = false;
        if (r.status === 200) return held(type, slot, r.body);
        if (r.status === 400 && r.body.error === 'invalid') {
          err.textContent = 'Please check: ' + String(r.body.message || '').split(', ').map(function (k) { return LABELS[k] || k; }).join(', ') + '.';
        } else if (r.status === 409) err.textContent = 'Sorry — that time was just taken. Please pick another.';
        else if (r.status === 410) err.textContent = 'That time is no longer open. Please pick again.';
        else err.textContent = fail(r);
      }, function () { send.disabled = false; err.textContent = fail({ status: 0 }); });
    });
    root.appendChild(form);
  }

  function held(type, slot, h) {
    clear();
    root.appendChild(el('h2', {}, slot.label));
    note("We've texted " + h.masked_phone + '. Reply YES within 10 minutes to confirm.', 'tool-held');
    var left = note('', 'tool-countdown');
    left.setAttribute('aria-live', 'off');
    var started = performance.now();
    function tick() {
      var s = Math.max(0, 600 - Math.floor((performance.now() - started) / 1000));
      left.textContent = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2) + ' left';
    }
    callLine();
    function check() {
      tick();
      api('GET', '/api/public/booking/holds/' + encodeURIComponent(h.hold)).then(function (r) {
        var state = r.body && r.body.state;
        if (state === 'done') { clear(); root.appendChild(el('h2', {}, slot.label)); note('Thanks — check your texts.', 'tool-done'); callLine(); return; }
        if (state === 'expired') {
          clear();
          note('That hold has ended.', 'tool-held');
          var again = el('button', { type: 'button', class: 'btn btn-primary' }, 'Start again');
          again.addEventListener('click', types);
          root.appendChild(again);
          return;
        }
        poll = setTimeout(check, 3000);
      }, function () { poll = setTimeout(check, 3000); });
    }
    check();
  }

  postSize(root);
  types();
})();
`;

/** /forms/:key: the form's own fields, its consent line, a honeypot; the answer is one line. */
export const FORM_JS = String.raw`(function () {
  'use strict';
  var root = document.querySelector('[data-tool="form"]');
  if (!root) return;
  var key = root.getAttribute('data-form') || '';
  var phone = root.getAttribute('data-phone-label') || '';
  var LABELS = ${JSON.stringify(FIELD_LABELS)};
  var HINT = ${JSON.stringify(MESSAGE_HINT)};
  ${HELPERS_JS}
  ${SIZE_JS}
  var token = null;
  function fetchToken() {
    return api('GET', '/api/public/forms/' + encodeURIComponent(key)).then(function (r) { if (r.status === 200) token = r.body.form_token; return r; });
  }
  function input(spec) {
    var id = 'f-' + spec.field;
    var wrap = el('div', { class: 'tool-field' });
    wrap.appendChild(el('label', { for: id }, LABELS[spec.field] + (spec.required ? '' : ' (optional)')));
    var x;
    if (spec.field === 'message') {
      x = el('textarea', { id: id, name: spec.field, maxlength: '300', rows: '4', 'aria-describedby': id + '-hint' });
      wrap.appendChild(x);
      wrap.appendChild(el('p', { id: id + '-hint', class: 'tool-hint' }, HINT + '.'));
    } else if (spec.field === 'preferred_time' || spec.field === 'new_patient') {
      x = el('select', { id: id, name: spec.field });
      x.appendChild(el('option', { value: '' }, 'Choose…'));
      (spec.field === 'preferred_time' ? [['morning', 'Morning'], ['afternoon', 'Afternoon'], ['any', 'Any time']] : [['yes', 'Yes'], ['no', 'No']])
        .forEach(function (o) { x.appendChild(el('option', { value: o[0] }, o[1])); });
      wrap.appendChild(x);
    } else {
      var type = spec.field === 'phone' ? 'tel' : spec.field === 'email' ? 'email' : 'text';
      x = el('input', { id: id, name: spec.field, type: type, maxlength: spec.field === 'insurance_carrier' ? '60' : spec.field === 'email' ? '254' : '40' });
      wrap.appendChild(x);
    }
    if (spec.required) x.setAttribute('required', '');
    return wrap;
  }
  fetchToken().then(function (r) {
    root.textContent = '';
    if (r.status !== 200) { root.appendChild(el('p', { class: 'tool-note' }, 'This form is not open right now. Please call ' + phone + '.')); return; }
    var form = el('form', { class: 'tool-form', novalidate: '' });
    r.body.fields.forEach(function (f) { form.appendChild(input(f)); });
    var trap = el('div', { class: 'visually-hidden', 'aria-hidden': 'true' });
    trap.appendChild(el('label', { for: 'f-website' }, 'Website'));
    trap.appendChild(el('input', { id: 'f-website', name: 'website', type: 'text', tabindex: '-1', autocomplete: 'off' }));
    form.appendChild(trap);
    var consent = el('label', { class: 'tool-consent' });
    var box = el('input', { type: 'checkbox', name: 'consent' });
    consent.appendChild(box);
    consent.appendChild(document.createTextNode(' ' + r.body.consent_text));
    form.appendChild(consent);
    var err = el('p', { class: 'tool-error', role: 'alert' });
    form.appendChild(err);
    var send = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Send');
    form.appendChild(send);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = { form_token: token, consent: box.checked, utm: attribution() };
      var page = new URLSearchParams(window.location.search).get('page');
      if (page && /^[a-z0-9_]{1,40}$/.test(page)) v.page = page;
      r.body.fields.forEach(function (f) { var x = form.elements[f.field].value.trim(); if (x !== '') v[f.field] = x; });
      if (form.elements.website.value !== '') v.website = form.elements.website.value;
      send.disabled = true;
      api('POST', '/api/public/forms/' + encodeURIComponent(key), v).then(function (res) {
        send.disabled = false;
        if (res.status === 200) {
          root.textContent = '';
          root.appendChild(el('p', { class: 'tool-done' }, "Thanks — we got it. We'll be in touch shortly."));
          return;
        }
        var code = res.body && res.body.error;
        if (code === 'consent_required') err.textContent = 'Please tick the box to agree to texts, or leave the phone out.';
        else if (code === 'invalid') err.textContent = 'Please check: ' + String(res.body.message || '').split(', ').map(function (k) { return LABELS[k] || k; }).join(', ') + '.';
        else if (res.status === 410) { err.textContent = 'Please send it again.'; fetchToken(); }
        else if (res.status === 429) err.textContent = (res.body && res.body.message) || ('Too many requests — please call ' + phone + '.');
        else err.textContent = 'Something went wrong. Please call ' + phone + '.';
      }, function () { send.disabled = false; err.textContent = 'Something went wrong. Please call ' + phone + '.'; });
    });
    root.appendChild(form);
  }, function () { root.textContent = 'Something went wrong. Please call ' + phone + '.'; });
  postSize(root);
})();
`;

/** The script another site loads: the bubble, the book buttons, the forms. No storage, no cookies; at most 4 KB. */
export const EMBED_JS = String.raw`(function () {
  'use strict';
  var me = document.currentScript;
  if (!me) return;
  var site = new URL(me.src).origin;
  var q = new URLSearchParams(location.search), keep = [];
  ['utm_source', 'utm_medium', 'utm_campaign', 'click_id'].forEach(function (k) { var v = q.get(k); if (v && /^[A-Za-z0-9_.:-]{1,64}$/.test(v)) keep.push([k, v]); });
  var frames = [];
  function src(path, extra) {
    var u = new URL(path, site);
    u.searchParams.set('embed', '1');
    u.searchParams.set('host', location.origin);
    (extra || []).concat(keep).forEach(function (p) { u.searchParams.set(p[0], p[1]); });
    return u.href;
  }
  function frame(url, title, css) {
    var f = document.createElement('iframe');
    f.src = url;
    f.title = title;
    f.style.cssText = 'border:0;width:100%;' + css;
    frames.push(f);
    return f;
  }
  document.querySelectorAll('[data-mr-form]').forEach(function (d) {
    var k = d.getAttribute('data-mr-form');
    if (/^[a-z0-9][a-z0-9_-]{0,39}$/.test(k)) d.appendChild(frame(src('/forms/' + k), 'Contact form', 'height:560px'));
  });
  var overlay = null;
  function closeBook() { if (overlay) { overlay.remove(); overlay = null; } }
  function openBook() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:12px';
    var box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Book a visit');
    box.style.cssText = 'background:#fff;border-radius:16px;width:100%;max-width:640px;max-height:92vh;overflow:auto;position:relative';
    var x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', 'Close');
    x.style.cssText = 'position:absolute;top:6px;right:8px;font-size:24px;border:0;background:none;cursor:pointer';
    x.onclick = closeBook;
    box.appendChild(x);
    box.appendChild(frame(src('/book'), 'Book a visit', 'height:640px'));
    overlay.appendChild(box);
    overlay.onclick = function (e) { if (e.target === overlay) closeBook(); };
    document.body.appendChild(overlay);
    x.focus();
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeBook(); });
  document.querySelectorAll('[data-mr-book]').forEach(function (b) {
    if (!b.textContent.trim()) b.textContent = 'Book online';
    if (b.tagName !== 'BUTTON' && b.tagName !== 'A') { b.setAttribute('role', 'button'); b.tabIndex = 0; }
    b.addEventListener('click', function (e) { e.preventDefault(); openBook(); });
    b.addEventListener('keydown', function (e) { if (e.key === 'Enter') openBook(); });
  });
  var chat = null;
  var bubble = document.createElement('button');
  bubble.type = 'button';
  bubble.textContent = 'Chat with us';
  bubble.setAttribute('aria-expanded', 'false');
  bubble.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483645;border:0;border-radius:999px;padding:12px 18px;font:600 15px system-ui,sans-serif;background:#0f766e;color:#fff;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)';
  bubble.onclick = function () {
    if (!chat) {
      chat = frame(src('/widget', [['page', 'embed']]), 'Chat', 'position:fixed;right:16px;bottom:72px;z-index:2147483645;width:min(380px,calc(100vw - 32px));height:min(560px,calc(100vh - 96px));border-radius:16px;box-shadow:0 8px 32px rgba(0,0,0,.25);background:#fff');
      document.body.appendChild(chat);
    } else chat.hidden = !chat.hidden;
    bubble.setAttribute('aria-expanded', chat.hidden ? 'false' : 'true');
  };
  document.body.appendChild(bubble);
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.origin !== site || !d || d.type !== 'mr:size' || typeof d.height !== 'number') return;
    frames.forEach(function (f) { if (f.contentWindow === e.source) f.style.height = Math.min(Math.max(d.height, 240), 4000) + 'px'; });
  });
})();
`;

export const BOOKING_CSS = `
.tool { padding: 32px 0 48px; }
.tool h1 { margin: 0 0 12px; }
.tool h2 { font-size: 20px; margin: 8px 0 14px; }
.embedded .tool { padding: 16px 0; }
.tool-body { display: grid; gap: 14px; max-width: 640px; }
.tool-note, .tool-hint, .tool-call { color: var(--muted); margin: 0; }
.tool-alert { border: 2px solid #b42318; color: #b42318; background: transparent; border-radius: var(--radius-sm); padding: 12px 14px; margin: 0; font-weight: 600; }
.tool-cards { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
.tool-card { display: grid; gap: 4px; text-align: left; padding: 16px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text); font: inherit; cursor: pointer; min-height: 44px; }
.tool-card span { color: var(--muted); font-size: 14px; }
.tool-days, .tool-times, .tool-row { display: flex; flex-wrap: wrap; gap: 8px; }
.tool-day, .tool-time { min-height: 44px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--text); font: inherit; cursor: pointer; }
.tool-day[aria-pressed="true"] { background: var(--primary); color: var(--on-primary); border-color: var(--primary); }
.tool-form { display: grid; gap: 12px; }
.tool-field { display: grid; gap: 4px; }
.tool-field label { font-weight: 600; }
.tool-field input, .tool-field select, .tool-field textarea { font: inherit; min-height: 44px; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg); color: var(--text); }
.tool-consent { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; }
.tool-consent input { width: 20px; height: 20px; margin-top: 2px; flex: none; }
.tool-error { color: #b42318; margin: 0; min-height: 1em; }
.tool-held, .tool-done { font-size: 18px; font-weight: 700; margin: 0; }
.tool-countdown { font-variant-numeric: tabular-nums; margin: 0; }
.tool button:focus-visible, .tool input:focus-visible, .tool select:focus-visible, .tool textarea:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
@media (prefers-color-scheme: dark) { .tool-alert, .tool-error { color: #ff8a80; border-color: #ff8a80; } }
`;

const QUERY = { type: 'object', properties: { embed: { type: 'string' }, host: { type: 'string', maxLength: 200 } } };

export async function bookingPageRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const fictional = env.DATA_MODE === 'fictional';
  const pageRoute = { constraints: { siteHost: 'site' }, schema: { querystring: QUERY }, config: { host: 'site' as const, rateLimit: PAGE_LIMIT } };

  const tool = (reply: FastifyReply, q: { embed?: string; host?: string }, p: { title: string; heading: string; tool: 'book' | 'form'; script: string; style: string; data?: Record<string, string> }) => {
    const profile = getPracticeProfile(db, log);
    const html = renderToolPage({
      ...p,
      data: { practice: profile.name, 'phone-label': readablePhone(profile.phone), ...(p.data ?? {}) },
      embedded: q.embed === '1',
      host: embedHost(db, q.host),
      nav: navOf(db),
      profile,
      theme: getSiteTheme(db),
      assetsVersion: ASSETS_VERSION,
      fictional,
      origin: siteOrigin(env),
    });
    // The page names its host, so it is never shared between hosts: no-cache, as the 404 page.
    return pageHeaders(reply, framedBy(PAGE_CSP, getEmbedOrigins(db)), fictional).header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(html);
  };

  app.get<{ Querystring: { embed?: string; host?: string } }>('/book', pageRoute, async (req, reply) =>
    tool(reply, req.query, { title: 'Book a visit', heading: 'Book a visit', tool: 'book', script: '/assets/site/book.js', style: '/assets/site/booking.css' }),
  );

  app.get<{ Params: { key: string }; Querystring: { embed?: string; host?: string } }>('/forms/:key', pageRoute, async (req, reply) => {
    const form = FORM_KEY.test(req.params.key) ? formByKey(db, req.params.key) : null;
    if (!form?.enabled) return sendSiteNotFound(deps, reply);
    return tool(reply, req.query, { title: form.name, heading: form.name, tool: 'form', script: '/assets/site/form.js', style: '/assets/site/booking.css', data: { form: form.key } });
  });

  const asset = (reply: FastifyReply, type: string, body: string, cache = ASSET_CACHE) =>
    reply.header('cache-control', cache).header('x-content-type-options', 'nosniff').type(type).send(body);
  app.get('/assets/site/book.js', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) => asset(reply, 'text/javascript; charset=utf-8', BOOK_JS));
  app.get('/assets/site/form.js', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) => asset(reply, 'text/javascript; charset=utf-8', FORM_JS));
  app.get('/assets/site/booking.css', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) => asset(reply, 'text/css; charset=utf-8', BOOKING_CSS));
  app.get('/embed.js', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) =>
    asset(reply.header('cross-origin-resource-policy', 'cross-origin'), 'text/javascript; charset=utf-8', EMBED_JS, EMBED_CACHE),
  );
}
