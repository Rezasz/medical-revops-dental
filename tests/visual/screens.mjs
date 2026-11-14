// The screens the visual sweep (shots.mjs) opens: every route pattern as the admin, four as a staff member, and the
// states a person meets. `web/src/css-hygiene.test.ts` keeps it whole: every pattern of ADMIN_ROUTES and STAFF_ROUTES is here.
//
//   pattern   a route pattern of web/src/app/routes.tsx (a state shares its screen's pattern)
//   path      the URL path, or an async function of the signed-in API helper for a route that needs an id. Never a
//             hard-coded database id: the rig's ids are not the next rig's.
//   role      'admin' | 'staff' | 'none' (signed out)
//   state     what is open on top of the page: 'drawer' | 'sheet' | 'palette' | 'toast' | 'empty' | 'error' | 'signin'
//   steps     { click: sel, text? } | { key, meta? } | { type: { sel, text } } | { fail: '/api/…' } | { wait: ms }
//             | { waitFor: sel } | { focusEach: { links, card } } | { setValue: { sel, nth?, value } } | { measure: { bottomOfLast?, topOf?, heightOf? } } (numbers into the notes).
//             | { scroll: sel } | { shotNow: tag } (a frame now, beside the final shot, named `<shot>.<tag>.png`) | { stub: { method?, path, status?, body } } (answers that one request with a fixed JSON body, from before the page loads).
//             `text` picks the first match of `sel` whose words hold it. Typed text is invented.
//             A `fail` step answers every request to that path with a 500, from before the page loads.
//   widths    limits an entry (the drawer runs at 834 only); default 1440, 834 and 390
//   height    the viewport height, when an entry needs another than the width's (900, 1112, 844)
//   motion    true leaves animations on (the count-up); every other entry is captured with reduced motion
//   name      the file slug when the pattern and state alone would repeat (a tab of a page)
//
// The API helper is { get(path) → parsed JSON, or null when the call fails }.

/** The first value under `key` in the first array of objects found in `data`, breadth first; null when there is none. */
function firstOf(data, key) {
  const queue = [data];
  while (queue.length > 0) {
    const node = queue.shift();
    if (Array.isArray(node)) {
      for (const item of node) if (item && typeof item === 'object' && item[key] !== undefined) return String(item[key]);
      queue.push(...node.filter((x) => x && typeof x === 'object'));
    } else if (node && typeof node === 'object') queue.push(...Object.values(node));
  }
  return null;
}

const need = (value, what) => {
  if (value === null) throw new Error(`no ${what} on this rig`);
  return value;
};

const inboxId = async (api) => `/inbox/${need(firstOf(await api.get('/api/inbox?limit=5'), 'id'), 'inbox thread')}`;
const patientId = async (api) => `/patients/${need(firstOf(await api.get('/api/patients?limit=5'), 'id'), 'patient')}`;
const workflowKey = async (api) => `/workflows/${encodeURIComponent(need(firstOf(await api.get('/api/workflows'), 'key'), 'workflow'))}`;
const knowledgeId = async (api) => `/assistant/knowledge/${need(firstOf(await api.get('/api/knowledge'), 'id'), 'knowledge document')}`;
const scenarioKey = async (api) => `/assistant/scenarios/${encodeURIComponent(need(firstOf(await api.get('/api/scenarios'), 'key'), 'scenario'))}`;

/** An invented reset, three steps in (the contract's DemoResetView). */
const RESET_RUNNING = { reset: { state: 'running', step: 'mocks', history: true, started_at: '2026-11-14T14:00:00.000Z', finished_at: null, cleared: null, error_code: null } };

/** The phone width for entries that only make sense on a phone. */
const PHONE = [390];

export const SCREENS = [
  // ───────── every pattern, as the admin ─────────
  { pattern: '/today', path: '/today', role: 'admin' },
  { pattern: '/inbox', path: '/inbox', role: 'admin' },
  { pattern: '/inbox/:id', path: inboxId, role: 'admin' },
  { pattern: '/calls', path: '/calls', role: 'admin' },
  { pattern: '/patients', path: '/patients', role: 'admin' },
  { pattern: '/patients/:id', path: patientId, role: 'admin' },
  { pattern: '/assistant', path: '/assistant', role: 'admin' },
  { pattern: '/staff', path: '/staff', role: 'admin' },
  { pattern: '/settings', path: '/settings', role: 'admin' },
  { pattern: '/settings/schedule', path: '/settings/schedule', role: 'admin' },
  { pattern: '/settings/inbox', path: '/settings/inbox', role: 'admin' },
  { pattern: '/settings/integrations', path: '/settings/integrations', role: 'admin' },
  { pattern: '/audit', path: '/audit', role: 'admin' },
  { pattern: '/assistant/setup', path: '/assistant/setup', role: 'admin' },
  { pattern: '/assistant/guardrails', path: '/assistant/guardrails', role: 'admin' },
  { pattern: '/playground', path: '/playground', role: 'admin' },
  { pattern: '/assistant/tests', path: '/assistant/tests', role: 'admin' },
  { pattern: '/assistant/knowledge', path: '/assistant/knowledge', role: 'admin' },
  { pattern: '/assistant/knowledge/:id', path: knowledgeId, role: 'admin' },
  { pattern: '/assistant/scenarios', path: '/assistant/scenarios', role: 'admin' },
  { pattern: '/assistant/scenarios/:key', path: scenarioKey, role: 'admin' },
  { pattern: '/workflows', path: '/workflows', role: 'admin' },
  { pattern: '/workflows/:key', path: workflowKey, role: 'admin' },
  { pattern: '/website', path: '/website', role: 'admin' },
  { pattern: '/reputation', path: '/reputation', role: 'admin' },
  { pattern: '/reputation/:tab', path: '/reputation/requests', role: 'admin' },
  { pattern: '/reputation/:tab', path: '/reputation/platforms', role: 'admin', name: 'reputation-platforms' },
  { pattern: '/content', path: '/content', role: 'admin' },
  { pattern: '/content/:tab', path: '/content/calendar', role: 'admin' },
  { pattern: '/campaigns', path: '/campaigns', role: 'admin' },
  { pattern: '/campaigns/:tab', path: '/campaigns/sms', role: 'admin' },
  { pattern: '/reports', path: '/reports', role: 'admin' },
  { pattern: '/more', path: '/more', role: 'admin' },
  { pattern: '/setup', path: '/setup', role: 'admin' },
  { pattern: '/help', path: '/help', role: 'admin' },
  { pattern: '/help/:slug', path: '/help/guardrails', role: 'admin' },

  // ───────── tabs and parts of a page that the sample names ─────────
  { pattern: '/reports', path: '/reports', role: 'admin', name: 'reports-kpis', steps: [{ click: '.rpt-tabs .segmented button:nth-child(2)' }, { wait: 800 }] },
  { pattern: '/campaigns/:tab', path: '/campaigns/live_chat', role: 'admin', name: 'campaigns-live-chat' },
  { pattern: '/campaigns/:tab', path: '/campaigns/seo', role: 'admin', name: 'campaigns-seo' },
  { pattern: '/campaigns/:tab', path: '/campaigns/paid_ads', role: 'admin', name: 'campaigns-paid-ads' },
  { pattern: '/content/:tab', path: '/content/library', role: 'admin', name: 'content-library' },
  { pattern: '/content/:tab', path: '/content/automations', role: 'admin', name: 'content-automations' },
  { pattern: '/reputation/:tab', path: '/reputation/reviews', role: 'admin', name: 'reputation-reviews' },
  { pattern: '/website', path: '/website', role: 'admin', name: 'website-second-tab', steps: [{ click: '.website-tabs .segmented button:nth-child(2)' }, { wait: 800 }] },

  // ───────── as a staff member ─────────
  { pattern: '/today', path: '/today', role: 'staff' },
  { pattern: '/inbox', path: '/inbox', role: 'staff' },
  { pattern: '/more', path: '/more', role: 'staff' },
  { pattern: '/settings', path: '/settings', role: 'staff' },

  // ───────── states ─────────
  // The drawer, opened from the menu button (it is the page's menu below 1024 px).
  { pattern: '/today', path: '/today', role: 'admin', state: 'drawer', widths: [834], steps: [{ click: '.topbar__menu' }, { wait: 500 }] },
  // An open sheet: FD-103's Log a call.
  { pattern: '/calls', path: '/calls', role: 'admin', state: 'sheet', steps: [{ click: 'button', text: 'Log a call' }, { waitFor: '.calls-log' }, { wait: 400 }] },
  // The ⌘K palette.
  { pattern: '/today', path: '/today', role: 'admin', state: 'palette', steps: [{ key: 'k', meta: true }, { waitFor: '.ask-pal__box' }, { wait: 400 }] },
  // The calls toast: a call logged for the first patient the search finds, at the phone width (it sits above the bar).
  {
    pattern: '/calls',
    path: '/calls',
    role: 'admin',
    state: 'toast',
    widths: PHONE,
    steps: [
      { click: 'button', text: 'Log a call' },
      { waitFor: '.calls-log' },
      { type: { sel: '.calls-log__search input', text: 'an' } },
      { waitFor: '.calls-log__result' },
      { click: '.calls-log__result' },
      { click: '.calls-log button[type="submit"]' },
      { waitFor: '.toast' },
      { wait: 300 },
    ],
  },
  // One other .toast: the schedule rules saved after one edit. The switch flips each time, so Save is never a no-op (a typed value saved once is clean the next time).
  {
    pattern: '/settings/schedule',
    path: '/settings/schedule',
    role: 'admin',
    state: 'toast',
    steps: [{ click: '.schedule__field .toggle input' }, { click: 'button', text: 'Save' }, { waitFor: '.toast' }, { wait: 300 }],
  },
  // FD-86 Part 2, item 8: every nav link, focused from the top of the scroll, against the setup card (numbers in the notes).
  // 1440 x 900 is the brief's check; 1440 x 640 is the same with the sidebar scrolling further, where a covered row shows.
  { pattern: '/today', path: '/today', role: 'admin', name: 'sidebar-focus', widths: [1440], steps: [{ measure: { heightOf: '.spc' } }, { focusEach: { links: '.sidebar .nav-item', card: '.spc' } }] },
  { pattern: '/today', path: '/today', role: 'admin', name: 'sidebar-focus-short', widths: [1440], height: 640, steps: [{ focusEach: { links: '.sidebar .nav-item', card: '.spc' } }] },
  // FD-86 Part 2, item 11: the inbox ends at or above the bottom bar's top.
  { pattern: '/inbox', path: '/inbox', role: 'admin', name: 'inbox-bar-gap', widths: PHONE, steps: [{ measure: { bottomOfLast: '.inbox', topOf: '.bottom-bar' } }] },
  // FD-86 Part 2, item 7: Reports over a range that holds no conversation (a week in January).
  { pattern: '/reports', path: '/reports', role: 'admin', name: 'reports-empty', steps: [{ click: '.rpt-range button', text: 'Custom' }, { setValue: { sel: '.rpt-range__pop input[type="date"]', nth: 0, value: '2026-01-05' } }, { setValue: { sel: '.rpt-range__pop input[type="date"]', nth: 1, value: '2026-01-11' } }, { click: '.rpt-range__actions button', text: 'Apply' }, { waitFor: '.rpt-card .empty' }, { wait: 300 }] },
  // FD-87's screens, as the admin, on /settings (inside phone Settings at 390). The reset is invented by `stub`: the rig's own reset would
  // change its data, and the progress lasts seconds. RESET_RUNNING is the server's DemoResetView, step `clearing`.
  { pattern: '/settings', path: '/settings', role: 'admin', name: 'demo-card', steps: [{ waitFor: '.demo-data__actions' }, { scroll: '.demo-data' }, { wait: 200 }] },
  {
    pattern: '/settings',
    path: '/settings',
    role: 'admin',
    name: 'demo-reset-dialog',
    steps: [{ waitFor: '.demo-data__actions' }, { click: '.demo-data__actions button', text: 'Reset demo' }, { waitFor: '.reset-dialog' }, { wait: 400 }],
  },
  {
    pattern: '/settings',
    path: '/settings',
    role: 'admin',
    name: 'demo-reset-typed',
    steps: [
      { waitFor: '.demo-data__actions' },
      { click: '.demo-data__actions button', text: 'Reset demo' },
      { waitFor: '.reset-dialog' },
      { type: { sel: '.reset-dialog input:not([type="checkbox"])', text: 'RESET' } },
      { wait: 400 },
    ],
  },
  {
    pattern: '/settings',
    path: '/settings',
    role: 'admin',
    name: 'demo-reset-progress',
    steps: [{ stub: { path: '/api/demo/reset', body: RESET_RUNNING } }, { waitFor: '.reset-steps' }, { scroll: '.demo-data' }, { wait: 300 }],
  },
  // The maintenance screen over another page: a request answered 503 `resetting`, and the reset asked as running.
  {
    pattern: '/today',
    path: '/today',
    role: 'admin',
    name: 'maintenance',
    steps: [{ stub: { path: '/api/demo/reset', body: RESET_RUNNING } }, { stub: { path: '/api/today', status: 503, body: { error: 'resetting' } } }, { waitFor: '.maintenance' }, { wait: 400 }],
  },
  // FD-86 Part 3, item 9: the sparkline's end dot at 1280 and 390 (the KPIs hero card, and the bookings line under the visitors chart).
  { pattern: '/reports', path: '/reports', role: 'admin', name: 'reports-kpis-hero', widths: [1280, 390], height: 800, steps: [{ click: '.rpt-tabs .segmented button:nth-child(2)' }, { waitFor: '.rpt-kpi-card__value' }, { wait: 800 }] },
  { pattern: '/reports', path: '/reports', role: 'admin', name: 'reports-kpis-bookings', widths: [1280, 390], height: 800, steps: [{ click: '.rpt-tabs .segmented button:nth-child(2)' }, { waitFor: '.rpt-kpi-multiple' }, { wait: 800 }, { scroll: '.rpt-kpi-multiple' }, { wait: 300 }] },
  // Item 12, the count-up, by eye with motion on: a frame 250 ms after the KPIs tab opens (figures part way), and four frames, 150 to 750 ms after a
  // range change (a replay shows part-way figures once the data is in; none shows the final ones at once).
  {
    pattern: '/reports',
    path: '/reports',
    role: 'admin',
    name: 'reports-countup',
    widths: [1440],
    motion: true,
    steps: [
      { click: '.rpt-tabs .segmented button:nth-child(2)' },
      { wait: 250 },
      { shotNow: 'first' },
      { wait: 1200 },
      { click: '.rpt-range button', text: '30 days' },
      { wait: 150 },
      { shotNow: 'range-a' },
      { wait: 200 },
      { shotNow: 'range-b' },
      { wait: 200 },
      { shotNow: 'range-c' },
      { wait: 200 },
      { shotNow: 'range-d' },
    ],
  },
  // An empty list: patients searched for a string no one matches.
  { pattern: '/patients', path: '/patients', role: 'admin', state: 'empty', steps: [{ type: { sel: 'input[type="search"]', text: 'qzxwvu' } }, { wait: 900 }] },
  // An error notice: the patients call answered 500.
  { pattern: '/patients', path: '/patients', role: 'admin', state: 'error', steps: [{ fail: '/api/patients' }] },
  // The sign-in page, signed out.
  { pattern: '/today', path: '/today', role: 'none', state: 'signin' },
];

/** Three screens with no clock on them, also captured under the system's dark preference, which must equal dark. */
export const SYSTEM_DARK = ['/assistant/guardrails', '/help', '/settings/schedule'];
