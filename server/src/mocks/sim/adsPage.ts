import { shell } from './page.js';

// The simulator's Ad lead tab (FD-73): fill in a campaign's lead form as an invented person would, and watch the lead
// go to the app. Every call goes to /sim/api/ads with the simulator token; text is set with textContent only, never as
// HTML.

const ADS_CSS = String.raw`
.al { display: grid; grid-template-columns: 380px minmax(0, 1fr); gap: 16px; align-items: start; }
.al-form { padding: 14px; display: grid; gap: 10px; }
.al-form label { font-weight: 600; font-size: 13px; }
.al-form label small { color: var(--muted); font-weight: 500; }
.al-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.al-pair > div { display: grid; gap: 6px; min-width: 0; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.row .grow { flex: 1 1 200px; }
.al-list { padding: 14px; display: grid; gap: 10px; }
.al-item { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px 12px; display: grid; gap: 4px; }
.al-meta { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.al-camp { overflow-wrap: anywhere; }
.pill.ok { background: var(--success-50); color: var(--success); }
.pill.wait { background: var(--warning-50); color: var(--warning); }
.pill.dead { background: var(--danger-50); color: var(--danger); }
textarea.field { min-height: 76px; resize: vertical; }
@media (max-width: 760px) { .al { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 420px) { .al-pair { grid-template-columns: minmax(0, 1fr); } }
`;

const ADS_BODY = String.raw`
<main class="page al">
  <section class="card al-form" aria-labelledby="al-h">
    <h2 id="al-h">Send an ad lead</h2>
    <p class="muted" style="margin:0">Fill in a campaign's lead form as an invented person. The platform sends it to the app, which texts back within a minute.</p>
    <form id="al-form" autocomplete="off" class="al-form" style="padding:0">
      <label for="al-campaign">Campaign</label>
      <select class="field" id="al-campaign" required></select>
      <div class="al-pair">
        <div><label for="al-first">First name</label><input class="field" id="al-first" type="text" maxlength="40" required placeholder="Ysolde"></div>
        <div><label for="al-last">Last name <small>optional</small></label><input class="field" id="al-last" type="text" maxlength="40" placeholder="Marchetti"></div>
      </div>
      <label for="al-phone">Mobile <small>E.164, optional</small></label>
      <input class="field" id="al-phone" type="tel" maxlength="16" placeholder="+16235550188">
      <label for="al-email">Email <small>optional</small></label>
      <input class="field" id="al-email" type="email" maxlength="254" placeholder="ysolde@example.com">
      <label for="al-message">Message <small>optional</small></label>
      <textarea class="field" id="al-message" maxlength="300" placeholder="Do you see new patients on Fridays?"></textarea>
      <label for="al-locale">Language</label>
      <select class="field" id="al-locale">
        <option value="en">English</option><option value="es">Español</option>
      </select>
      <p class="muted" style="margin:0;font-size:13px">With neither a mobile nor an email, the app files the lead and sends no text.</p>
      <div class="row">
        <button class="btn primary" id="al-send" type="submit">Send lead</button>
        <span class="err grow" id="al-err" role="alert"></span>
      </div>
    </form>
  </section>
  <section class="card al-list" aria-labelledby="al-recent-h">
    <h2 id="al-recent-h">Recent leads</h2>
    <div id="al-items" role="list" aria-live="polite"></div>
  </section>
</main>
`;

const ADS_JS = String.raw`
var DELIVERY = {
  pending: { text: 'Waiting to deliver', cls: 'wait' },
  delivered: { text: 'Delivered to the app', cls: 'ok' },
  dead: { text: 'Not delivered', cls: 'dead' },
};
var FIELD_NAMES = { campaign_id: 'campaign', first_name: 'first name', last_name: 'last name', phone: 'mobile, with its country code (+1 602 555 0123)', email: 'email', message: 'message', locale: 'language' };
function when(iso) { return new Date(iso).toLocaleString(); }
function renderCampaigns(campaigns) {
  var select = $('al-campaign');
  if (select.options.length) return;
  campaigns.forEach(function (c) {
    select.appendChild(h('option', { value: c.id, text: c.platform_name + ' · ' + c.name + (c.status === 'off' ? ' (off)' : '') }));
  });
}
function renderLeads(leads) {
  var box = $('al-items');
  clear(box);
  if (!leads.length) { box.appendChild(h('p', { class: 'muted', text: 'No leads yet.' })); return; }
  leads.forEach(function (l) {
    var d = DELIVERY[l.delivery] || DELIVERY.pending;
    box.appendChild(h('div', { class: 'al-item', role: 'listitem' }, [
      h('div', { class: 'al-meta' }, [
        h('strong', { text: l.first_name + (l.last_name ? ' ' + l.last_name : '') }),
        h('span', { class: 'pill', text: l.platform_name }),
        h('span', { class: 'pill ' + d.cls, text: d.text }),
      ]),
      h('div', { class: 'al-camp', text: l.campaign_name }),
      h('div', { class: 'muted', text: when(l.created_at) }),
    ]));
  });
}
function load() {
  return api('/ads').then(function (res) {
    if (!res.ok) { $('al-err').textContent = res.status === 503 ? 'The ad platforms are not running.' : 'Could not load the campaigns.'; return; }
    renderCampaigns(res.data.campaigns);
    renderLeads(res.data.leads);
  });
}
function optional(id) { var v = $(id).value.trim(); return v === '' ? undefined : v; }
function start() {
  load();
  setInterval(load, 3000);
  $('al-form').onsubmit = function (event) {
    event.preventDefault();
    $('al-err').textContent = '';
    var body = {
      campaign_id: $('al-campaign').value,
      first_name: $('al-first').value,
      last_name: optional('al-last'),
      phone: optional('al-phone'),
      email: optional('al-email'),
      message: optional('al-message'),
      locale: $('al-locale').value,
    };
    $('al-send').disabled = true;
    api('/ads/lead', { method: 'POST', body: body }).then(function (res) {
      $('al-send').disabled = false;
      if (res.status === 404) { $('al-err').textContent = 'That campaign is not on the account.'; return; }
      if (res.status === 400) {
        var fields = (res.data && res.data.fields) || [];
        $('al-err').textContent = 'Check the ' + fields.map(function (f) { return FIELD_NAMES[f] || 'form'; }).join(', ') + '.';
        return;
      }
      if (!res.ok) { $('al-err').textContent = 'The lead was not sent.'; return; }
      ['al-first', 'al-last', 'al-phone', 'al-email', 'al-message'].forEach(function (id) { $(id).value = ''; });
      load();
    }, function () { $('al-send').disabled = false; });
  };
}
boot(start);
`;

export const ADS_PAGE = shell({ title: 'Ad lead · Medical RevOps', active: 'ads', css: ADS_CSS, body: ADS_BODY, script: ADS_JS });
