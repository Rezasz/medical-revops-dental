# Lead Desk — build plan

**Code:** LD · Spec: the build prompt (kept verbatim in `docs/archive/prima/spec.md`). Orchestrator: Opus, high.

One Node service (Fastify) + one SQLite file + a React PWA served by the same process.

## Shared rules for every task (carried into every dispatch, in this order)

1. Work only in the files your contract lists. Anything else — especially `server/src/contracts.ts`,
   `server/src/deps.ts`, `server/src/http.ts`, `server/src/env.ts`, `server/src/lib/**`, `server/src/db/**`,
   `server/migrations/**`, `server/src/app.ts`, `server/test/helpers.ts`, `web/src/lib/**` (before LD-10),
   `web/src/ui/**`, `web/src/app/**`, every package.json, lockfile and tsconfig — is the orchestrator's. Need a change there? Stop and write the exact
   request in your report under "Questions"; do not edit.
2. Code against the interfaces in `server/src/contracts.ts`. Never import another task's module directly;
   take its service from `AppDeps` (`server/src/deps.ts`).
3. TypeScript strict, ESM (`.js` import suffixes in server code). No new dependencies.
4. Pure logic: write the failing test first (vitest), then the code. Anything touching the database uses a
   real temp SQLite file from `server/test/helpers.ts` (`tmpDb()`), never a mock of it.
5. WhatsApp, LLM, MCP and Bitrix are faked only behind our own interfaces (fakes in `server/test/helpers.ts`).
   Never type a raw provider payload from docs; portal fixtures come only from `server/fixtures/**`.
6. Status or assignment changes go only through `changeLeadStatus` (`server/src/db/leads.ts`).
7. Never log secrets, PINs, API keys, webhook query strings, or message bodies at info level.
8. Run `pnpm --filter server typecheck` (or `web`) and only your own tests. Commit on your branch `ld-N`
   with Conventional Commits and a `Task: LD-N` trailer.
9. Append one line per finished step to `.agents/LD-N/progress.md`; write your final report to
   `.agents/LD-N/report.md` (files changed, tests passed/total with the result lines, open points,
   questions) and return it.

## Tasks

| ID | Model | Review | After | Files |
|---|---|---|---|---|
| LD-0 | orchestrator | gate | – | foundation |
| LD-1 | sonnet | yes | LD-0 | server/src/wa/**, server/src/routes/whatsapp.ts |
| LD-2 | opus | yes | LD-0 | server/src/auth/**, server/src/routes/auth.ts |
| LD-3 | sonnet | no | LD-0 | server/src/llm/**, server/src/mcp/**, server/src/bitrix/**, server/src/routes/settings.ts |
| LD-4 | sonnet | no | LD-0 | web/src/features/login/**, web/src/features/leads/** |
| LD-5 | sonnet | no | LD-0 | web/src/features/{agents,playbooks,settings,my-leads}/** |
| LD-6 | opus | no | LD-3 | server/src/ai/**, server/src/routes/playbooks.ts |
| LD-7 | sonnet | no | LD-2 | server/src/routes/agents.ts, server/src/routes/leads.ts |
| LD-8 | sonnet | yes | LD-0 | server/src/portals/**, server/src/routes/webhooks.ts |
| LD-9 | sonnet | no | LD-0 | server/src/handover/** |
| LD-13 | sonnet | no | LD-0 | server/src/reports/**, server/src/routes/reports.ts, web/src/features/reports/** |
| LD-14 | opus | yes | LD-1 | server/src/wa-agents/** |
| LD-10 | sonnet | no | all | server/src/app.ts + server/src/main.ts (handed over), web/src/lib/**, web/src/features/my-leads/**, tests/smoke/** |
| LD-12 | opus | is the review | LD-10 | read-only + fixes |
| LD-11 | orchestrator | gate | LD-12 | Dockerfile, docker-compose.yml, README.md, HANDOFF.md |
| LD-22 | orchestrator | gate | LD-21 | lead types: migration 003, contracts, playbooks/AI/agents/leads/reports, web store + pages |
| LD-21 | orchestrator | gate | LD-20 | web/vite.config.ts, web/src/lib/update.ts, web/src/main.tsx |
| LD-20 | orchestrator | gate | LD-19 | server/src/wa/**, server/src/llm/**, inbound voice notes, transcript display |
| LD-19 | orchestrator | gate | LD-18 | push subscriptions (migration 002), notifier, service worker push, badge |
| LD-18 | orchestrator | gate | LD-17 | server/src/ai/** (prompt rules, round-cap final reply) |
| LD-17 | orchestrator | gate | LD-16 | web shell + styles, leads split view, wide layouts (playbooks, playground, agents, settings) |
| LD-16 | orchestrator | gate | LD-11 | server/src/routes/playground.ts, contracts, web/src/features/playground/**, TestChat, settings link |

Dispatch order: LD-3, LD-2, LD-1, LD-4, then LD-6 once LD-3 is merged and LD-14 once LD-1 is merged, then
LD-7, LD-9, LD-8, LD-5, LD-13. At most 4 agents at once; never two that touch the same file.

Risk: security-critical (strongest model, Opus review, planted defects): LD-1, LD-2, LD-8, LD-14, LD-12.
Everything else: implementer + orchestrator quick gate.

## LD-0 — Foundation (orchestrator)

Provides: pnpm workspace; `server/src/env.ts` (zod, exits naming each missing var); `server/migrations/001_init.sql`
(all tables of spec §3); `server/src/db/` (`openDb`, `tx`, `changeLeadStatus`, lead/message/settings/session
helpers); `server/src/contracts.ts` (domain types, API types + `API` route table, service interfaces);
`server/src/deps.ts` (`AppDeps`); `server/src/http.ts` (guards `requireAdmin`/`requireAgent`/`requireUser`,
`sendError`); `server/src/app.ts` (composition root, stubs, every route registered → 501);
`server/src/lib/phone.ts` (`normalisePhone`), `server/src/lib/template.ts` (`fillTemplate`);
`server/test/helpers.ts` (`tmpDb`, `testEnv`, fakes for every service interface, `seedAgent`, `seedLead`,
`buildTestApp`, `authCookie`); web shell (brand tokens, fonts, top bar, tab bar, router, typed API client
`web/src/lib/api.ts`, shared UI `Card Tag Avatar Button Toggle Field Transcript StatusTag CategoryTag`).
Acceptance: `pnpm -r typecheck`, `pnpm -r test` (phone normalisation UAE + international, template
placeholders, changeLeadStatus writes lead_events in the same transaction and rolls back with it, every `API`
route registered and returns 501, env validation names each missing var), `pnpm -r build`.

## LD-1 — WhatsApp sessions, QR API, business number (§6)

Files: `server/src/wa/**`, `server/src/routes/whatsapp.ts`.
Consumes: `WaInbound`, `WaOwner`, `WaSessionView`, `AiEngine.onLeadMessages`, `AgentChatObserver.onAgentMessage`,
db helpers (`insertLead`, `insertMessage`, `findLeadForInbound`, `pauseAi`, `setAttention`, `getSettings`), `Env`.
Provides:
- `createWaSessions(opts): WaSessions` — one Baileys socket per owner, auth state in `DATA_DIR/wa-auth/{owner}`
  (owner `agent:7` → dir `agent-7`), max 25, `restoreAll()` reconnects every owner whose auth dir exists,
  QR rendered to a data URL with `qrcode`, `wa_sessions` row kept current. Baileys sits behind an internal
  `SocketFactory` so tests use a fake socket. Messages from the `business` socket go to the business inbound
  pipeline; messages from `agent:{id}` sockets go to `AgentChatObserver.onAgentMessage(id, msg)` **before any
  storing or logging**. Agent sockets are never given a send path.
- `createWaSender(opts): WaSender` — sends only through the business socket; `sendToLead` checks
  `isOnWhatsApp` before the first message to a number (sets `attention_reason = 'not_on_whatsapp'`), shows
  typing 1–3 s, global ≤ 20/min, ≥ 3 s per chat, stores the message and remembers the id so the fromMe echo is
  not treated as admin. `sendToNumber` never stores and never logs the text.
- Business inbound pipeline: ignore groups, broadcasts, status, newsletters, agents' numbers, `ignore_numbers`;
  match via `findLeadForInbound` (newest lead with the phone not won/lost/personal; if the newest lead is
  `personal`, store on it and never call the AI); otherwise create a `whatsapp` lead with status `new`; drop
  duplicate `wa_message_id`; fromMe with an id we did not send → `author=admin` + `pauseAi(AI_PAUSE_HOURS)`;
  media → placeholder text `[voice note]`/`[image]`/`[file]` and one polite text request per lead (sent once);
  debounce 6 s after the lead's last message, then `ai.onLeadMessages(leadId)` with an in-process per-lead lock
  (messages that arrive during a turn schedule one more turn afterwards).
- Baileys 7 may address a chat by LID: resolve the phone from `key.remoteJidAlt`/`senderPn`/the LID mapping;
  if no phone resolves, drop it (log only the jid server part).
- Routes: `GET /api/whatsapp/me`, `POST /api/whatsapp/me/link`, `POST /api/whatsapp/me/unlink` — owner derived
  only from `req.user` (`admin` → `business`, agent → `agent:{id}`), never from input. Response
  `WaMeResponse` with `expected_number` (WA_BUSINESS_NUMBER / agent's whatsapp) and `mismatch`.
Acceptance tests: inbound filter (group, broadcast, status, newsletter, agent number, ignored, personal);
matching (joins newest open lead, skips won/lost, personal stays personal, new whatsapp lead); duplicate id
dropped; fromMe-unknown-id → admin + pause; debounce (3 msgs within 6 s → 1 call; fake timers) and per-lead
lock (no overlap; follow-up turn runs); rate limits (21st message in a minute waits; 3 s per chat); first send
to number not on WhatsApp → attention, nothing sent; QR API: admin gets business, agent gets only
`agent:{own id}`, unauthenticated 401, agent cannot reach another owner; agent-socket messages reach the
observer and nothing is stored by LD-1.

## LD-2 — Auth and sessions (§5)

Files: `server/src/auth/**`, `server/src/routes/auth.ts`.
Consumes: `sessions`/`agents` tables, `WaSender.sendToNumber` + `status()`, `Env`, `SESSION_COOKIE`.
Provides:
- `registerAuth(app, deps)` — onRequest hook that reads the signed `ld_session` cookie, loads the `sessions` row
  (unexpired), sets `req.user: SessionUser | null`. Must accept sessions created by `authCookie()` in
  `server/test/helpers.ts` (row in `sessions`, cookie = `app.signCookie(id)`).
- `createAgentPins(deps): AgentPins` — `issuePin(agentId)`: refuses `{ok:false, error:'whatsapp_not_linked'}`
  when the business number is not linked (PIN never returned or shown); PIN = `crypto.randomInt(0,10000)`
  zero-padded; bcrypt hash only; resets fail count, lock, 24 h lockouts; sends
  `Your Lead Desk PIN is {pin}. Log in at {PUBLIC_URL}` via `sendToNumber` (never stored, never logged);
  the old PIN stops working.
- Routes: `POST /api/auth/admin/login` (SHA-256 digests + `timingSafeEqual`, per-IP rate limit, 7-day session),
  `POST /api/auth/agent/login` (whatsapp normalised + PIN, per-IP rate limit, 5 wrong → 15 min lock, 3 lockouts
  in 24 h → PIN void until a new one is issued, 30-day session, inactive agent refused), `POST /api/auth/logout`,
  `GET /api/auth/me`. Cookie httpOnly, sameSite=lax, signed, secure in production. Uniform error for unknown
  number vs wrong PIN.
Acceptance: PIN format/zero-padding; hash stored, plain never; 5th wrong locks, 6th attempt refused even with the
right PIN during lock; lock expiry; 3 lockouts in 24 h voids; new PIN clears; old PIN rejected after re-issue;
issuePin refuses when not linked; admin wrong password 401; rate limit 429; session expiry; logout deletes the
row; cookie flags.

## LD-3 — LLM, MCP, Bitrix clients, settings API (§8, §10, §11)

Files: `server/src/llm/**`, `server/src/mcp/**`, `server/src/bitrix/**`, `server/src/routes/settings.ts`.
Provides:
- `createChatModel(deps): ChatModel` — `openai` SDK; provider/model read from `getSettings(db)` on every call;
  deepinfra → baseURL `https://api.deepinfra.com/v1/openai` + `DEEPINFRA_API_KEY`; `check(provider, model)` sends
  one small tool-call request.
- `createPropertyTools(deps): PropertyTools` — `@modelcontextprotocol/sdk` Streamable HTTP client per
  `MCP_SERVERS` entry with its headers, tools exposed as `{server}__{tool}`, reconnect with backoff on drop,
  results truncated to 8000 chars, `status()` per server.
- `createBitrixClient(deps): BitrixClient` — plain `fetch(BITRIX_WEBHOOK_URL + method + '.json')`;
  `ensureLead` (crm.duplicate.findbycomm by phone → crm.lead.add with TITLE `{source} - {name}`, NAME, PHONE
  `[{VALUE, VALUE_TYPE:'WORK'}]`, EMAIL, SOURCE_ID, COMMENTS), saves `bitrix_lead_id`; 3 retries with backoff then
  `bitrix_sync_error`; never throws. `onQualified` (crm.lead.update STATUS_ID + ASSIGNED_BY_ID, then
  crm.timeline.comment.add with summary + collected fields), `addComment`, `test`.
- Routes: `GET /api/settings`, `PUT /api/settings/llm` (check first; failure not saved), `POST /api/settings/llm/check`,
  `PUT /api/settings/auto-assign`, `PUT /api/settings/ignore-numbers` (normalised E.164), `POST /api/settings/bitrix/test`
  — admin only. API keys never in responses.
Acceptance: provider switch is read per call (fake openai transport via injected `fetch`); check failure not
saved; MCP tool naming + truncation (in-process MCP server from the SDK); Bitrix retries ×3 then sync error;
duplicate found → no lead.add; settings routes admin-only (agent 403).
Bitrix response fixtures: none captured yet → tests fake our `fetch` with minimal bodies and say so; real
captures go under Needs you.

## LD-4 — Web: login, leads list, lead detail (§11)

Files: `web/src/features/login/**`, `web/src/features/leads/**`.
Consumes: `web/src/lib/api.ts`, `web/src/ui/**`, `web/src/app/session.tsx` (`useSession`).
Provides: `LoginPage` (admin username/password tab, agent WhatsApp + PIN tab, full logo), `LeadsPage` (filters
category/status/source + Needs agent, search, pills status / Needs agent / AI paused / Needs you / Bitrix sync
failed, polls 10 s), `LeadDetailPage` (Transcript, collected fields, Pause/Resume AI, Assign agent, Send as admin,
Mark personal, Retry Bitrix). Exports from `features/<x>/index.tsx`.
Acceptance: typecheck; unit tests for the pure filter→query builder and pill derivation; `pnpm --filter web build`.

## LD-5 — Web: agents, playbooks + Test chat, settings + My WhatsApp, agent My leads

Files: `web/src/features/{agents,playbooks,settings,my-leads}/**`.
Provides: `AgentsPage` (list/add/edit, Send new PIN, WhatsApp status + Unlink), `PlaybooksPage` (Off-plan /
Secondary / Rental tabs, all fields, fields editor, Test chat panel), `SettingsPage` (admin: My WhatsApp,
provider+model with Check, round-robin toggle, MCP status, Test Bitrix, ignore list; agent: My WhatsApp, Sign out),
`MyWhatsApp` (QR + steps, polls 2 s while waiting, Linked as / Unlink / Relink, mismatch warning),
`MyLeadsPage`/`MyLeadDetailPage` (read-only transcript incl. own WhatsApp messages, Contacted/Viewing/Won/Lost).
Acceptance: typecheck, unit tests for the playbook fields editor reducer and poll-state logic, web build.

## LD-6 — AI engine and playbooks API (§8)

Files: `server/src/ai/**`, `server/src/routes/playbooks.ts`.
Consumes: `ChatModel`, `PropertyTools`, `WaSender.sendToLead/sendToNumber`, `BitrixClient.ensureLead`,
`Handover.onQualified`, db helpers.
Provides: `createAiEngine(deps): AiEngine`.
- `onLeadMessages(leadId)`: returns without sending unless `aiMayReply(lead, now)`. Lead `new` + source
  `whatsapp`: one yes/no LLM call → yes: `chatting` + `bitrix.ensureLead`; no: `personal`, stop. Portal leads
  `new` → `chatting` on first inbound reply.
- System prompt in order: BASE_RULES (code), playbook system_prompt, fields with missing marked, collected fields;
  history = last 30 messages excluding agent-chat messages (`agent_id IS NULL`). Untrusted text wrapped and
  labelled as data. No category yet → a neutral prompt + `set_category`.
- Local tools `set_category`, `save_fields` (keys must exist in the playbook), `mark_qualified` (refuses
  `missing: a, b` until all required are filled; on success `changeLeadStatus(qualified, ai)` then
  `handover.onQualified`), `handover_to_admin` (attention `handover_to_admin: …` + `pauseAi` for AI_PAUSE_HOURS +
  alert ADMIN_MOBILE). MCP tools from `tools.list()`.
- ≤ 5 tool rounds, 60 s per turn (AbortSignal); on LLM/MCP error: send nothing, `setAttention('ai_error: …')`,
  log the error (no message text).
- `testChat` — real model + MCP tools, no WhatsApp/Bitrix/DB writes; local tools simulated in memory.
- Seed playbooks via `ensureSeedPlaybooks(db)` (inserted if missing, called by app.ts at start).
- Routes: `GET /api/playbooks`, `PUT /api/playbooks/:category`, `POST /api/playbooks/:category/test` — admin only.
Acceptance: mark_qualified refusal lists missing keys; save_fields rejects unknown keys; prompt order; 5-round cap;
error → nothing sent + attention; paused/handed-over lead → no call; classifier yes/no paths; injection text stays
in a data block; testChat makes no DB writes (row counts unchanged).

## LD-7 — Agents and leads API (§11)

Files: `server/src/routes/agents.ts`, `server/src/routes/leads.ts`.
Consumes: `AgentPins.issuePin`, `WaSessions.status/unlink`, `Handover.assign`, `WaSender.sendToLead`,
`BitrixClient.ensureLead/addComment`, db helpers, guards.
Provides the agents and leads routes in `API`. Every agent-facing lead query has `agent_id = ?` in SQL; an agent
asking for another agent's lead gets 404. Agent status change only to contacted/viewing/won/lost on own lead,
each also `bitrix.addComment`. Send as admin → `sendToLead(..., 'admin')` + `pauseAi(AI_PAUSE_HOURS)`. Resume AI on
a `personal` lead moves it to `chatting`. `raw_payload` never returned.
Acceptance: admin CRUD agents (E.164 validation, duplicate whatsapp 409, PIN issued on create); agent sees only own
leads (list + detail + messages + status); 404 on another's; filters/search; pause/resume events; assign calls
Handover.assign; send-as-admin pauses; agent cannot pause/assign/send (403).

## LD-8 — Portal webhooks (§7)

Files: `server/src/portals/**`, `server/src/routes/webhooks.ts`.
Provides: `POST /webhooks/bayut`, `POST /webhooks/propertyfinder`; secret from `X-Webhook-Secret` or `?token=`,
constant-time compare, wrong/missing → 401; reply fast, work in-process. Parsers only from
`server/fixtures/{bayut,propertyfinder}/*.json`; with no fixture for that source: store the raw payload in
`portal_inbox` (a lead needs a phone, which we cannot read yet), return 202, log top-level keys only. Repeated external_id → 200, nothing else. After storing: `bitrix.ensureLead`,
random 30–90 s delay, opening message (`fillTemplate` with `{lead_name}`, `{listing_ref}`; neutral opening when
category unknown) via `sendToLead(..., 'ai')`, set `opening_sent_at`. `createPortals(deps).resumePending()` at
startup retries leads without `opening_sent_at` or with `bitrix_sync_error`. portal_agent_ref = listing agent id
plus email/phone when present, written with `formatPortalAgentRef` (`server/src/lib/portalRef.ts`).
Unknown-shape storage: migration 001 adds `portal_inbox(id, source, raw_payload, created_at)` beyond §3, for
payloads the parser cannot read yet (noted under Needs you).
Acceptance: secret check (header, query, wrong, missing, length-mismatch) ; repeat id 200 with no second lead; no
fixture → 202 + inbox row; opening delay within 30–90 s (fake timers); template fill; resumePending. Parser tests
skip with a visible reason until fixtures exist (counted as open in the report, not as passes).

## LD-9 — Handover (§9)

Files: `server/src/handover/**`.
Provides `createHandover(deps): Handover`. `onQualified(leadId)`: portal lead → active agent whose
`bayut_agent_ref`/`pf_agent_ref` matches `portal_agent_ref` (read with `parsePortalAgentRef`) by id, else email, else phone; otherwise round-robin
(if on) over active agents for the category by oldest `last_assigned_at` (nulls first, then id); otherwise
`needs_agent` + alert ADMIN_MOBILE. `assign(leadId, agentId, actor)`: agent template to the agent
(`sendToNumber`), handover message to the lead (`sendToLead(..., 'system')`), `changeLeadStatus(handed_over, actor,
agentId)`, `last_assigned_at`, `pauseAi(AI_PAUSE_FOREVER)`, `bitrix.onQualified`. Placeholders: `{lead_name}
{lead_phone} {category} {summary} {listing_ref} {source} {wa_link} {app_link}` and `{agent_first_name}`.
Acceptance: portal match by id/email/phone; inactive agent skipped; round-robin oldest first and rotates;
off → needs_agent + alert; assign sends both messages, status, events, Bitrix call; template placeholders.

## LD-13 — Reports (§12)

Files: `server/src/reports/**`, `server/src/routes/reports.ts`, `web/src/features/reports/**`.
Provides queries + routes (`overview`, `agents`, `agents/:id` admin; `me` agent) taking `from`, `to`
(YYYY-MM-DD, Asia/Dubai, inclusive), `category`, `source`; previous period of the same length for deltas; plain
SQL over leads, messages, lead_events. Web: `ReportsPage` (range picker today/7d/30d/custom, filters, area chart,
source donut, funnel bars, agent leaderboard), `AgentCard` (close-rate ring, time to first contact, oldest waiting,
leads-per-day columns, link) exported from `features/reports/index.tsx`. Brand colours, tooltips, one load
animation, none under prefers-reduced-motion.
Acceptance (real SQLite, seeded events): counts per range; Dubai edges (23:59 Dubai on the last day counts, 00:00
next day does not); funnel from events; medians (odd/even); per-agent figures; previous-period delta; agent route
returns only own card; admin-only routes 403 for agents.

## LD-14 — Agent WhatsApp observer (§6)

Files: `server/src/wa-agents/**`.
Provides `createAgentObserver(deps): AgentChatObserver`. `onAgentMessage(agentId, msg)`: only 1:1 user chats whose
phone equals the phone of a lead currently assigned to that agent (`agent_id = ?` and status in handed_over,
contacted, viewing) are stored (`author agent` when fromMe, else `lead`; `agent_id` set; direction out/in); every
other chat, group, status, broadcast or newsletter is dropped before storing **or logging** (no phone, no text in
logs). First fromMe message to a `handed_over` lead → `changeLeadStatus(contacted, 'agent', agentId)`. Duplicates
dropped by `wa_message_id`.
Acceptance: stores own assigned lead both directions; drops other agent's lead, unassigned number, group, status,
won/lost lead; first outbound sets contacted once; logger spy sees nothing for dropped chats.

## LD-15 — Web design pass to the training guide

Files: `web/src/styles.css`, `web/src/ui/**` (visuals and additive props only — no export or prop removed or
renamed), `web/src/app/Shell.tsx`, `web/src/features/{login,leads,agents,playbooks,settings,my-leads}/**` (not
`reports`, which LD-13 owns). Brings the screens to `docs/archive/prima/design.md` (from the client's training guide). No
behaviour, route or API change. Acceptance: web typecheck, tests, build; screenshots of each screen at 390 px.

## LD-10 — Wire-up and smoke test

Files: `server/src/app.ts`, `server/src/main.ts` (handed over), `web/src/lib/**`, `web/src/features/my-leads/**`,
`tests/smoke/**`. Wires real implementations, AgentCard on My leads, one smoke test (fakes behind our interfaces):
portal lead → opening message → chat → qualified → agent message → Bitrix calls → report counts.

## LD-12 — Final review

Auth, agent data access, agent-chat privacy filter, webhooks, sends/rate limits, prompt injection, secrets in
logs; full gate; planted defects per guard (wrong webhook secret, 6th PIN attempt, 21st message in a minute, agent
reading another agent's lead, non-lead chat on an agent's phone stored, a user fetching another user's QR); at
most one fix round.

## LD-11 — Deploy

Dockerfile, docker-compose.yml (one service, one volume at DATA_DIR), Dokploy at https://prima.qualibot.pro,
README (setup, env table, linking WhatsApp, manual test), HANDOFF.

## LD-16 — Admin playground

Asked 2026-10-25: "a playground for admin to test his ai and mcp". One admin page at `/playground`, opened from
Settings → Connections (no sixth tab: the phone tab bar stays at five).
- AI chat: the Playbooks Test chat on the saved playbook of a chosen category, with the live model shown.
- MCP tools: server status, the tools the AI is offered (the MCP_TOOLS allowlist applies; nothing outside it is
  listed or callable), each tool's description and argument schema, a JSON arguments box prefilled from the
  schema's required fields, Run → raw result and duration.
- API: `GET /api/playground/tools`, `POST /api/playground/tools/call` (admin only, 30/min, 30 s abort, logs the
  tool name, outcome and ms, never arguments or results).

## LD-17 — Desktop layout for the admin

Asked 2026-10-25: "a webpage for desktop for admin too in addition to pwa, to make his life easier". Same app and
URL; at ≥ 1024 px the layout changes, under it nothing changes (phone PWA stays as LD-15 + iPhone fit).
- Shell: a fixed navy sidebar (crest, brand, vertical nav) replaces the bottom tab bar; `--tabbar-h` becomes 0
  so every sticky offset (lead composer, playbook save bar) follows.
- Leads (admin, ≥ 1100 px): split view, list left (own scroll), selected lead right; `/leads/:id` keeps the
  list's filters in the URL; Ctrl/⌘+Enter sends in the lead composer.
- Wide layouts: Playbooks editor | Test chat side by side; Playground AI chat | MCP tools side by side (no
  switch); Agents and Settings in two columns; content up to 1280 px.
- Check: screenshots + overflow audit at 1440×900 and 1024×768, and the iPhone audit again (must be unchanged).

## LD-18 — AI reliability fixes from the model benchmark

Asked 2026-10-25 ("Fix AI reliability"). Fixes for any model, from the 11-model DeepInfra benchmark (HANDOFF decision log):
- Search each area separately when the lead names several (one search with "Dubai Marina, JVC" found 0).
- Save only what the lead actually said: never guess a field (a model saved cash_or_mortgage=cash unasked).
- At the tool-round cap, the forced final reply must be a message to the lead, never the model's own notes
  ("Let me present these to the lead"): the final call gets no tools and an explicit instruction, and a reply that
  still reads as a note is not sent.
- Check: unit tests on the prompt and the engine (fake chat model), then a live Test chat on Gemini Flash-Lite.

## LD-19 — Push notifications and the app-icon badge

Asked 2026-10-25 ("do 1 and 2" after the PWA ideas list). Risk: security-critical parts (the server POSTs to a
browser-supplied endpoint URL; payloads carry lead names): endpoint allowlist, owner from the session only, no
endpoint or payload in logs. New dependency: `web-push` (VAPID signing + RFC 8291 payload encryption; not hand-rolled).
- Migration 002: `push_subscriptions` (endpoint unique, p256dh, auth, role, agent_id). VAPID keys generated on first
  use and kept in `settings` (no new env vars, so no Dokploy env save).
- Routes: GET /api/push/key, POST /api/push/subscribe, POST /api/push/unsubscribe, POST /api/push/test, GET /api/badge.
  Endpoint must be https on fcm.googleapis.com, android.googleapis.com, web.push.apple.com,
  updates.push.services.mozilla.com or *.notify.windows.com.
- Notifier service on AppDeps, never throws: admin ← new lead (portal lead created, WhatsApp lead classified),
  AI handover, needs agent, reply limit, failed AI turn; agent ← lead assigned. 404/410 deletes the subscription.
  Payload carries the badge count: admin = open leads with attention or needs_agent; agent = their handed_over leads.
- Web: service worker push + notificationclick (workbox importScripts), Settings row "Notifications on this device"
  (turn on / test / off; iPhone needs Add to Home Screen), Shell polls /api/badge and sets the app badge.
- Check: server route + notifier tests (fake transport behind our interface), web helpers; live: the user turns it on
  and taps "Send a test" (permission prompts are theirs to accept).

## LD-20 — Voice notes understood by the AI

Asked 2026-10-25. Personal data (a lead's voice goes to the transcription provider, as their text already goes to the LLM).
- Baileys downloads the audio lazily (`WaInbound.fetch_audio`), only for business-number lead messages that would
  wake the AI; at most 180 s / 5 MB.
- ChatModel.transcribe(): DeepInfra `openai/whisper-large-v3-turbo` (OpenAI: `whisper-1`) through the same SDK client.
- The message is stored as "[voice note]", then updated to "[voice note] <transcript>" and the AI turn is scheduled.
  A failed or empty transcript falls back to today's polite "please type" request. Transcripts never logged.
- Prompt rule: "[voice note] …" is an automatic transcript. Web shows a mic label on those bubbles.
- Playground: admin can upload an audio file and see the transcript (live check without a linked WhatsApp).

## LD-21 — The app switches to a new version by itself

Asked 2026-10-25 after the user could not see LD-20 on the iPhone (old cached version). The service worker had
skipWaiting but no clientsClaim and no page reload, so a deploy showed only after a full relaunch, sometimes two.
- Workbox clientsClaim: the new worker takes over open pages. The page checks for a new worker when it comes back
  to the screen (at most once a minute) and reloads when a new one takes control, but never while a text box holds
  unsent text or is focused; then it waits for the next time the app comes back. No reload on a first install.
- Check: unit test of the draft rule; local Playwright run: deploy a changed build under an open page, bring it
  back, see the new build; with a draft typed, no reload.

## LD-22 — The admin adds lead types (playbooks)

Asked 2026-10-25 ("make admin add more playbooks"); chose "New lead types" over project variants. A lead type is a
playbook row: Off-plan, Secondary, Rental stay as built-ins (renamable, not retirable: portal parsers map to them);
the admin adds others (e.g. Commercial, Holiday homes), renames them, or retires them (kept on old leads, no longer
offered to the AI or for new filters/assignments). At most 20 types.
- Category becomes a string key (`^[a-z][a-z0-9_]{1,29}$`, from the name, never changes). Built-in keys unchanged.
- Migration 003: playbooks rebuilt with label, when_to_use (one line telling the AI when to choose it), active,
  built_in, sort_order; leads.category loses its CHECK via add/copy/drop/rename column (SQLite 3.53 allows dropping a
  column with a column CHECK; leads keeps its rows, messages and events untouched). Validation moves to the app.
- API: GET /api/categories (any signed-in user: key, label, active, built_in) for labels everywhere;
  POST /api/playbooks {label, when_to_use} creates a type with a starter playbook (admin); PUT /api/playbooks/:category
  also saves label, when_to_use, active. Agents' categories and lead filters accept any existing key.
- AI: set_category's enum and description, and the no-category prompt, list the active types with their
  when_to_use; retired types are refused. Agent messages and notifications use the type's label.
- Reports: by_category over all types that exist, plus "not yet known".
- Web: one lead-types store loaded after sign-in (labels, icon, tone); Playbooks page lists every type plus
  "New lead type" (name + when to use), and the editor gains name, when-to-use and an active switch (custom types).
  Leads chips, agent form, reports filter and Playground use the store.
- Check: migration test on a DB with the old schema and data; route, AI-tool, prompt and report tests; web store
  tests; local Playwright: create "Commercial", chat in Playground as a commercial lead, AI sets the category.

## LD-23 — Inventory list with filters

Asked 2026-10-25 ("lets have inventory list as well with filtering for different fields"). A new Inventory tab for
the admin and for agents (assumed: agents answer leads and need it most) lists the listings of the inventory MCP
server, with filters. No AI is involved, so it costs no model tokens.
- Source: the inventory server's read tools, already in the production MCP_TOOLS allowlist: `search_listings`
  (filters, sort, limit ≤ 50, offset → {total, items}) and `market_summary` (group_by → counts per value, used for
  the community / property type / developer / furnishing pick lists). Found by suffix (`*__search_listings`), so the
  server's configured name does not matter; none connected → 503 inventory_unavailable.
- MCP client: `PropertyTools.callJson()` returns the tool's structuredContent (a list comes as {result: [...]}) with
  no 8,000-character cap. `call()` stays as it is for the AI. Captured 2026-10-25 from the real server
  (MCP Inventory Qualibot 8fe810a, its test stack, three Bayut detail fixtures per segment): a list result arrives
  as one text block per item, so joining the text is not JSON; structuredContent is.
- API: GET /api/inventory (any signed-in user) validates every filter with zod (enums for segment, sort, rent
  frequency, sale type; numbers; dates) and passes only those to search_listings with limit 50; the answer is
  checked and trimmed to the fields the page shows. GET /api/inventory/options returns the pick lists, cached
  10 minutes. Tool errors → 502 inventory_error with a plain message (details stay in the server log).
- Web: Inventory page — segment chips (All, Ready, Rent, Off-plan), search box, pick lists, beds, price and size
  ranges, sort; off-plan adds developer, handover by, build progress, down payment, payment after handover; rent adds
  frequency. Filters live in the URL. Cards show price, beds/baths/size, place, segment, reference and a link to the
  portal; "Show more" loads the next 50.
- Check: route tests on the captured fixtures (filters passed through, bad values 400, unavailable 503, tool error
  502, unknown fields dropped, agent allowed, signed out 401); callJson test against a real SDK MCP server; web
  filter tests; local Chrome at iPhone width.

## LD-24 — Listing detail: photos, brochures, full facts

Asked 2026-10-25 ("if we make them clickable to show it in full with images and brochures will be better"). A tap
on an Inventory card opens /inventory/:id with the listing in full.
- Source: the inventory server's `get_listing` (already in the production MCP_TOOLS allowlist). Captured 2026-10-25
  from its test stack: stored photos carry a signed link on the inventory server, valid for an hour; pending ones
  have none. Brochures (PDF links) and YouTube videos come from its `listing_links` table, which nothing writes yet
  (filled by hand), so production listings have none today. The description is the portal's HTML.
- API: GET /api/inventory/:id (any signed-in user, 60/min); the id must be a UUID (400 before any call). The answer is
  trimmed like the list plus description (as plain text: line breaks kept, tags dropped, entities decoded last),
  amenities, stored photos and floor plans, brochures, videos, the first payment plan's installments, map position
  and the listing agent (name, mobile, WhatsApp). Links that are not http(s) are dropped. "listing not found" →
  404; other failures 502 with the detail in the log only.
- Web: swipeable photos with a count and a full-screen viewer; price, title, place, Map and portal links; brochures
  and videos; details table; payment plan; description (long ones fold); amenities; Call / WhatsApp the listing
  agent. Back returns to the list as it was (same filters, "Show more" pages and scroll) for 5 minutes.
- Check: route tests on the captured fixtures; plainText and helper unit tests; plants; local Chrome at iPhone and
  desktop width against a stand-in serving the fixtures.

## LD-26 — Demo leads about the real inventory

Asked 2026-10-25 ("Add 20 mockup leads querying about our real inventory"); answered: live, marked demo.
- Risk: security-critical (migration; outward sends to WhatsApp, Bitrix and push must never fire for a demo lead;
  deleting from append-only lead_events).
- Migration 004: `leads.demo` (0/1, default 0). The lead_events no-delete trigger keeps refusing for every lead
  except a demo one, so demo leads can be removed and real history stays append-only.
- Create: POST /api/demo-leads (admin; 409 when demo leads exist) reads active listings from the inventory server's
  `search_listings` (sale, rent, off-plan) and writes 20 leads with templated chats about them: price, size,
  community, handover and payment split from the listing, the lead's name and phone made up, source from the listing's
  portal. Spread over the last 10 days; statuses new, chatting, qualified, needs_agent, lost; never assigned.
  No model call, no Bitrix, no WhatsApp, no push. GET /api/demo-leads → count; DELETE removes messages, events and
  leads of demo leads only.
- Guards (defence in depth): sendToLead refuses a demo lead; Bitrix ensureLead/onQualified skip it; resumePending
  and the Bitrix retry skip it; inbound WhatsApp and agent-chat matching never attach to it; every mutating lead
  route answers 409 demo_lead; Reports and the badge counts leave demo leads out.
- Web: a Demo tag on the card and lead page, a notice instead of the composer and actions; Settings → Demo leads
  (count, Add 20, Remove all).
- Check: migration test on a 003 database with data; trigger refuses deleting a real lead's events; store tests on
  real SQLite; route tests with the captured search fixtures; plants on each guard.

## As-built notes
- LD-26 (2026-10-25): as planned. Also: Bitrix addComment skips demo leads; older chats are moved to Dubai daytime
  and a project named after its area is not repeated. Plants 20/20 caught; local Chrome 8/8 at 428 px and 1280 px.

- LD-0: contracts, env, migration 001 (+ portal_inbox), db helpers, 501 stubs, test helpers, web shell. `server/src/auth/index.ts` already loads `req.user` from the signed cookie so route tasks can test with `authCookie()`; LD-2 owns and hardens it. PWA registration is the plugin-injected script (no workbox-window). TS 7 needs `rootDir` set for cross-package includes.
- LD-4: login, leads list, lead detail; pure filter/pill helpers tested (7). Screens unverified against a server until LD-7.
- LD-3: chat model (settings read per call), MCP tools (reconnect, 8000-char cap, redacted errors), Bitrix (1+3 attempts, coalesced, webhook scrubbed), settings routes. 47 tests.
- LD-9: handover (portal match id/email/phone, round-robin, needs_agent + alert, assign with safe failure modes). 27 tests.
- LD-6: AI engine (classifier, prompt order, data wrapping, 4 local tools, 5-round cap + final call, 60 s turn, mid-turn pause re-check), playbooks routes, seeds (called in main.ts). 76 tests.
- LD-2: admin + agent sign-in, signed session cookie (bare or foreign-signed ids refused), PIN issue (4 digits, bcrypt, sent via sendToNumber, never logged/returned), 5-wrong lock 15 min, 3 locks/24 h void, 10/min/IP. A successful issuePin deletes that agent's sessions. 50 tests.
- LD-1: interface ships as `createWhatsApp(deps, opts?) → { sessions, sender }` (shared sentIds), not two separate factories — LD-10 wires that. Agent sockets are read-only at the adapter (`toWaSocket(sock, readOnly)`). Media-only lead messages get one polite text request (only when aiMayReply) and no AI turn. Test fakes `src/**/fake-*.ts` are excluded from the build. 122 tests.
- LD-8: webhooks (header wins over ?token=, SHA-256 + timingSafeEqual), unparsed payloads → portal_inbox 202 with ≤20 capped keys logged, repeat id 200, opening after 30–90 s unless the conversation already started / AI may not reply, in-process retry 5 min ×3, resumePending. Parsers return null until real fixtures exist. 64 tests + 2 skipped parser suites.
- LD-5: agents, playbooks (+ Test chat with unsaved edits), settings, MyWhatsApp({role}) polling only while waiting_qr, agent My leads with the AgentCard slot marked. 24 web tests.
- LD-7: agents CRUD (deactivate deletes sessions + unlinks; number change unlinks), agent-scoped lead reads (404 on others), admin actions with Handover error mapping, send-as-admin pauses only on success, status route (agents own lead; admin allowed). 51 tests.
- LD-13: Dubai-window report queries (overview, per agent, card), routes (admin / me), Reports page + AgentCard (optional `animate` prop). 45 server + 19 web tests.
- LD-14: agent observer — drops non-lead chats before any DB read or log, stores assigned-lead chats both ways, contacted on the agent's first message in the same tx; pre-match failures log nothing; agent-socket logs in wa/ carry no owner. 46 tests.
- LD-10 (so far): `server/src/services.ts` wireServices(deps, opts) wires all services (smoke seams: whatsapp, portals, keep); reports route lazy-loaded; smoke flow end to end.
- LD-15: design pass to docs/design.md (shell band + TopbarExtra portal, additive ui pieces, leads/detail/playbooks/agents/settings/My WhatsApp/login restyled). Screens at 390 px in .agents/LD-15/screens/.
- LD-10: AgentCard (last 30 days, lazy chunk) at the top of My leads via MyCard.
- main: `server/src/lib/portalRef.ts` fixes the portal_agent_ref format shared by LD-8 and LD-9.
- LD-22: migration 003 + CATEGORY_KEY_PATTERN; types from the playbooks table (`activePlaybooks`, `listLeadTypes`, `categoryLabel`); `set_category` enum, its description and the no-category prompt built from active types; POST /api/playbooks, GET /api/categories (any signed-in user); filters keep 400 for an unknown type (DB check); web `lib/leadTypes.ts` store loaded after sign-in, plum tone for added types. Plants 7/7 caught.
- LD-23 (2026-10-25): as planned. The pick lists are fetched one group at a time (four parallel group-bys would
  hold four server connections for a pick list). All has no price sort (sale prices and rents are not comparable);
  Rent sorts by yearly rent. Plants 9/9; the number-pattern plant first slipped through (the upper bound still
  refused 1e400), so negative and exponent prices joined the 400 cases.
- LD-24 (2026-10-25): as planned. No CSP exists, so photos load straight from the inventory server's signed links
  (no proxy; `referrerPolicy="no-referrer"`). A photo that fails (a page left open past the hour) shows a reload
  hint. Plants 11/11; the leak plant first slipped through (the 502 test checked only a shape mismatch), so a tool
  error carrying an internal address joined it.
