// The site's two scripts (FD-67), served as files from the site's own origin (routes.ts): pages carry no inline script.
// site.js: one view beacon per page load, the UTM values and our click id kept in sessionStorage for the tab, and the
// chat bubble that opens the widget in a panel. widget.js: the chat itself, and a live-chat trigger's teaser (FD-69):
// page copy shown once per tab after its delay, whose id the first message carries. Text from the server is set with
// textContent only, never as HTML. The token lives in sessionStorage and travels in the x-chat-token header, never in
// a URL. Neither script loads anything from another origin.

/** site.js, loaded by every live page. */
export const SITE_JS = String.raw`(function () {
  'use strict';
  var body = document.body;
  var page = body.getAttribute('data-page') || '';
  var KEYS = ['utm_source', 'utm_medium', 'utm_campaign'];
  var VALUE = /^[A-Za-z0-9_.:-]{1,64}$/;
  var store = null;
  try { store = window.sessionStorage; } catch (e) { store = null; }

  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function readAttr() {
    try { var v = JSON.parse((store && store.getItem('mr_attr')) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
  }

  // Attribution: this tab's UTM values (kept only on the pattern) and our click id, made on landing.
  var attr = readAttr();
  var query = new URLSearchParams(window.location.search);
  KEYS.forEach(function (k) { var v = query.get(k); if (v && VALUE.test(v)) attr[k] = v; });
  if (!attr.click_id && window.crypto && window.crypto.getRandomValues) {
    var raw = new Uint8Array(16);
    window.crypto.getRandomValues(raw);
    attr.click_id = 'mrc_' + b64url(raw);
  }
  try { if (store) store.setItem('mr_attr', JSON.stringify(attr)); } catch (e) { /* storage off: no attribution */ }

  // One view beacon per page load; no cookie, nothing about the visitor in it. A page without a key (the 404 page)
  // counts no view.
  if (page) {
    var view = JSON.stringify({ page: page });
    var sent = false;
    try { sent = !!(navigator.sendBeacon && navigator.sendBeacon('/api/public/site/view', new Blob([view], { type: 'application/json' }))); } catch (e) { sent = false; }
    if (!sent && window.fetch) {
      fetch('/api/public/site/view', { method: 'POST', keepalive: true, credentials: 'omit', headers: { 'content-type': 'application/json' }, body: view }).catch(function () {});
    }
  }

  // The chat: every [data-chat] link opens the widget in a panel; without this script it opens as a page.
  var panel = null;
  var opener = null;
  function close() {
    if (!panel) return;
    panel.hidden = true;
    if (opener) opener.focus();
  }
  function open(from) {
    opener = from;
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'chat-panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Chat');
      var frame = document.createElement('iframe');
      frame.src = '/widget?page=' + encodeURIComponent(page);
      frame.title = 'Chat';
      panel.appendChild(frame);
      body.appendChild(panel);
    }
    panel.hidden = false;
    var f = panel.querySelector('iframe');
    if (f) f.focus();
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var link = t && t.closest ? t.closest('[data-chat]') : null;
    if (!link) return;
    ev.preventDefault();
    if (panel && !panel.hidden) close(); else open(link);
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') close(); });
  window.addEventListener('message', function (ev) {
    if (ev.origin === window.location.origin && ev.data === 'chat:close') close();
  });
})();
`;

/** widget.js, loaded by /widget (in the panel, or as a page of its own). */
export const WIDGET_JS = String.raw`(function () {
  'use strict';
  var body = document.body;
  var page = body.getAttribute('data-page') || 'home';
  function q(sel) { return document.querySelector(sel); }
  var copy = q('[data-copy]'), log = q('[data-log]'), typing = q('[data-typing]'), note = q('[data-note]');
  var form = q('[data-form]'), input = q('#w-text'), closeBtn = q('[data-close]');
  var store = null;
  try { store = window.sessionStorage; } catch (e) { store = null; }
  function get(k) { try { return store ? store.getItem(k) : null; } catch (e) { return null; } }
  function set(k, v) { try { if (store) { if (v === null) store.removeItem(k); else store.setItem(k, v); } } catch (e) { /* storage off */ } }

  var token = get('mr_chat_token');
  // In an embed (FD-69) the host page's UTM values and click id come in the URL; nothing is posted to the host.
  var embedded = /(?:^|[?&])embed=1(?:&|$)/.test(window.location.search);
  var triggerId = null;
  var lastId = 0;
  var seen = {};
  var fastUntil = 0;
  var timer = null;
  var pending = null;

  if (window.parent !== window && !embedded && closeBtn) {
    closeBtn.hidden = false;
    closeBtn.addEventListener('click', function () { window.parent.postMessage('chat:close', window.location.origin); });
  }

  function say(text) {
    note.textContent = text;
    note.hidden = !text;
  }
  function para(text, cls) {
    var p = document.createElement('p');
    if (cls) p.className = cls;
    p.textContent = text;
    copy.appendChild(p);
  }
  var WHO = { visitor: 'You', assistant: 'Assistant', team: 'Team' };
  function show(messages) {
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (seen[m.id]) continue;
      seen[m.id] = true;
      if (m.id > lastId) lastId = m.id;
      var li = document.createElement('li');
      li.className = 'w-msg w-from-' + (WHO[m.from] ? m.from : 'team');
      var who = document.createElement('span');
      who.className = 'w-who';
      who.textContent = WHO[m.from] || 'Team';
      var text = document.createElement('p');
      text.textContent = m.text;
      li.appendChild(who);
      li.appendChild(text);
      log.appendChild(li);
    }
    if (messages.length) log.scrollIntoView({ block: 'end' });
  }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    var h = '';
    for (var i = 0; i < 16; i++) h += (b[i] + 256).toString(16).slice(1);
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function attribution() {
    var v = {};
    try { v = JSON.parse(get('mr_attr') || '{}'); if (!v || typeof v !== 'object') v = {}; } catch (e) { v = {}; }
    var query = new URLSearchParams(window.location.search);
    ['utm_source', 'utm_medium', 'utm_campaign', 'click_id'].forEach(function (k) { var x = query.get(k); if (x && /^[A-Za-z0-9_.:-]{1,64}$/.test(x)) v[k] = x; });
    return v;
  }

  // Polling: every 2 s for 60 s after the visitor sends, then every 10 s; none while the page is hidden.
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!token || document.hidden) return;
    timer = setTimeout(poll, performance.now() < fastUntil ? 2000 : 10000);
  }
  function poll() {
    timer = null;
    if (!token) return;
    fetch('/api/public/chat/messages?after=' + lastId, { credentials: 'omit', headers: { accept: 'application/json', 'x-chat-token': token } })
      .then(function (res) {
        if (res.status === 401) { token = null; set('mr_chat_token', null); return null; }
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data) { show(data.messages || []); typing.hidden = !data.typing; }
        schedule();
      })
      .catch(function () { schedule(); });
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); else schedule(); });

  function send(text, clientId, again) {
    var post = { client_id: clientId, text: text, page: page, utm: attribution() };
    if (token) post.token = token;
    else if (triggerId) post.trigger_id = triggerId;
    return fetch('/api/public/chat/messages', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(post),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        if (res.status === 401 && !again) { token = null; set('mr_chat_token', null); return send(text, clientId, true); }
        var err = new Error(data.error || 'chat_failed');
        err.line = data.error === 'chat_busy' && data.message ? data.message : res.status === 429 ? 'Please wait a moment, then try again.' : "Couldn't send. Please try again.";
        throw err;
      });
    });
  }
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var text = input.value.trim();
    if (!text || text.length > 1000) return;
    // A retry of the same text keeps its client id, so a post that did arrive is not sent twice.
    if (!pending || pending.text !== text) pending = { text: text, id: uuid() };
    var button = form.querySelector('button');
    button.disabled = true;
    say('');
    send(text, pending.id, false)
      .then(function (data) {
        token = data.token;
        set('mr_chat_token', token);
        pending = null;
        input.value = '';
        show(data.messages || []);
        fastUntil = performance.now() + 60000;
        schedule();
      })
      .catch(function (err) { say(err.line || "Couldn't send. Please try again."); })
      .then(function () { button.disabled = false; input.focus(); });
  });
  input.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit')); }
  });

  fetch('/api/public/chat/config?page=' + encodeURIComponent(page), { credentials: 'omit', headers: { accept: 'application/json' } })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (cfg) {
      if (!cfg) return;
      para(cfg.greeting, 'w-greeting');
      if (cfg.after_hours) para(cfg.after_hours, 'w-after');
      // A trigger's teaser: page copy, once per tab, after its delay; never a message.
      var tr = cfg.trigger;
      // The first message counts for it only once the visitor has seen it, here or earlier in the tab.
      if (tr && typeof tr.id === 'number') {
        if (get('mr_teaser') === String(tr.id)) triggerId = tr.id;
        else setTimeout(function () { para(tr.message, 'w-teaser'); set('mr_teaser', String(tr.id)); triggerId = tr.id; }, Math.min(Math.max(tr.delay_s, 0), 120) * 1000);
      }
    })
    .catch(function () {});
  if (token) poll();
})();
`;
