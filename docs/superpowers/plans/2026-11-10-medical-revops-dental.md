# Medical RevOps (dental) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Lead Desk codebase into Medical RevOps — an AI front desk and practice-operations product for
Atlantic Dental — running on fictional patients, with every external system mocked behind interfaces we own.

**Architecture:** One Fastify server (staff API, signed webhooks, the built web app, an in-process scheduler) on one
SQLite file, plus a second process from the same package (`server/src/mocks/`) that plays Dentrix, the
clearinghouse, payer portals, the referral network, growth platforms and the SMS, email and voice providers over MCP
and signed webhooks. The React PWA is the staff app. The assistant is the existing tool-calling engine reworked around
scenarios, code guardrails, one send gate and rule-enforcing scheduling actions; workflows are the four patterns as
engines plus configuration.

**Tech Stack:** Node 22, pnpm 10 workspace, TypeScript 7 strict, Fastify 5, better-sqlite3, zod 4,
`@modelcontextprotocol/sdk` 1.32, `openai` SDK (DeepInfra and OpenAI), Baileys (WhatsApp), React 19 + Vite 8 PWA,
recharts, lucide-react, vitest 5.

**Spec:** `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md` — approved with changes by the
consultant (§11 and §11.1 are binding). Read the sections a task cites.

**Task code:** FD. Tasks are `FD-<n>`; commit trailer `Task: FD-<n>`.

## Global Constraints

- No new dependencies: only what `server/package.json`, `web/package.json` and `tests/package.json` already list. No
  CDN scripts, web fonts or third-party requests from the app or the hosted site (system font stacks only).
- pnpm only, with the existing lockfile (`pnpm install --frozen-lockfile --offline`). Never edit `pnpm-lock.yaml`.
- TypeScript stays strict (`strict`, `noUncheckedIndexedAccess`); no `any` escapes, `@ts-ignore` or relaxed configs.
- Fictional data only. Phone numbers `+1` + area code 602, 480, 623 or 520 + `55501xx`; emails `@example.com`.
  Real names appear only as the three staff in the Atlantic install seed (Dr. Ashtiani, Erika Sales RDH, Benita);
  tests and fixtures use invented names or ids.
- Practice time zone `America/Phoenix` (UTC−7 all year, no daylight saving). Every wall-clock read goes through
  `server/src/lib/clock.ts` once FD-3 lands.
- Brand: product **Medical RevOps**, practice **Atlantic Dental**. No "Prima", "Lead Desk" or "Luxury" in UI copy.
- Every outbound patient message goes through the send gate (`server/src/outbound/gate.ts`, FD-16); nothing else
  calls a channel provider's `send`.
- Logs, error bodies and the browser console carry ids and error-class names only — never names, phone numbers,
  emails, message text, notes or amounts.
- Secrets live in env (boot values) or the encrypted integrations store (FD-11); no API returns them.
- App code never imports from `server/src/mocks/`; outside their own folder the mocks import only `server/src/lib/`
  and `server/src/integrations/contracts/`.
- Database changes go through a new numbered file in `server/migrations/` with the number the task was assigned.
- Assistant copy fixed by the spec (greetings, §11) is used word for word.
- Never push, never change git remotes (origin is still Prima's live repository).

## Review Focus

The input classes the spec implies that are most likely to bite a person using this software, most likely first.
Each line names the task whose tests must pin it.

1. **A patient sends two or three messages in a row, or staff reply while the assistant is mid-turn** → one assistant
   turn answers them together and nobody gets a duplicate or crossed reply (FD-22 debounce and per-conversation lock;
   FD-30 drops a reply when staff spoke during the turn).
2. **The same person written many ways** — `(602) 555-0142`, `6025550142`, `+16025550142`, a household sharing one
   number → the same patient record(s); a shared number never lets one family member act on another's visit without
   first name + date of birth (FD-3 phone region, FD-18 matching, FD-29 identity tiers).
3. **Time edges** — Friday after closing, Saturday, Sunday, a practice holiday, the 07:00 huddle in Phoenix time, a
   demo-time jump → promises pause while closed, proactive sends wait for the window, nothing fires twice (FD-3,
   FD-16, FD-23, FD-44).
4. **Dentrix (the connector) is slow, down or returns an error mid-conversation** → the assistant says it will have
   someone follow up and hands off; it never promises a booking it could not write (FD-12 timeouts, FD-29, FD-30).
5. **Spanish, mixed English/Spanish, emoji, very long or empty messages, voice notes** → guardrails still fire, the
   reply is in the patient's language, nothing crashes (FD-27, FD-30).

## Conventions for every task

These go first in every dispatch prompt, word for word.

**Where things live**
- Server areas are folders under `server/src/`: `lib/` (clock, phone, template, shared helpers), `practice/`,
  `audit/`, `auth/` + `staff/`, `integrations/` (store, registry, `contracts/<role>.ts` shared with the mocks),
  `channels/`, `outbound/`, `crm/`, `conversations/`, `assistant/`, `scheduling/`, `workflows/`, `copilot/`, `calls/`,
  `growth/`, `reports/`, `mocks/` (the second process). Web features are folders under `web/src/features/`.
- API types: `server/src/contracts.ts` is a barrel over `server/src/contracts/*.ts` (after FD-2). An area adds its
  file `contracts/<area>.ts` exporting `<Area>Api` and `<AREA>_ROUTES`, and adds one line in each list of the barrel.
  Web imports them through the `@contracts` alias.
- Route modules register in `server/src/routes/index.ts` (after FD-2): one import line and one list line per module.
- The barrel, the route registry, `web/src/app/routes.tsx` and `web/src/app/nav.ts` merge with git's union driver
  (`.gitattributes`): keep one entry per line, trailing commas, and never reformat those files.
- Services hang off the one mutable `AppDeps` object (`server/src/deps.ts`); factories read sibling services from
  `deps` at call time (see the comment at `deps.ts` L33-39). Fakes for tests live in `server/test/helpers.ts`.
- Migrations: `server/migrations/NNN_name.sql`, forward-only, applied in name order by `server/src/db/index.ts`. Use
  only the number your task lists. Append-only tables get `BEFORE UPDATE`/`BEFORE DELETE` triggers that
  `RAISE(ABORT, '<table> is append-only')`.

**Testing**
- Test at the cheapest level that can fail for the right reason. Pure logic (parsing, detection, slot finding,
  scoring, templates, policies) → unit tests on in-memory data. Anything whose correctness lives in SQLite → tests on a
  real database through `openDb` (`server/test/helpers.ts` `tmpDb()`), never a mock of our own store. HTTP → the real
  app through `buildTestApp()` and `app.inject`. External systems → our own mocks run in-process (FD-7 harness) or the
  existing fakes (`fakeChatModel` scripted LLM, `fakeSocketFactory` for WhatsApp, the push recorder).
- Write the acceptance tests first and watch them fail for the stated reason; paste that red tail in the report. A
  run that collects zero tests is a failure.
- Commands (from the worktree root): `pnpm install --frozen-lockfile --offline` once; targeted
  `pnpm --filter server exec vitest run <path>` / `pnpm --filter web exec vitest run <path>`; the gate is
  `pnpm -r typecheck && pnpm -r build && pnpm -r test`. Send long output to a file in your scratch folder and paste the
  summary lines (`Test Files …`, `Tests …`) with their counts.

**Security-critical tasks** (marked SEC) also commit a planted-defect file `plants/<area>.plants.json` (format in
FD-27). Implementers write it but never run it; the reviewer runs it in a throwaway worktree with
`pnpm --filter server build && node server/dist/devtools/run-plants.js plants/<area>.plants.json`.

**Working rules**
- Stay inside the task's file list and interfaces. Anything else — another file, a changed interface, a new
  dependency, a spec question — stop and return it as a question instead of doing it.
- Commit on your branch with Conventional Commits (`feat(area): …`, lowercase imperative); end each message with
  the trailer line `Task: FD-<n>` in the last paragraph.
- Append one line per finished step to `/Users/rezasahebozamani/Projects/Dental LeadDeck/.agents/FD-<n>/progress.md`.
- Never push, never touch remotes, never run git in another worktree, never `cd` outside your worktree.
- Return the final report as text: branch and worktree path, commits (`git log --oneline <base>..HEAD`), files
  changed, tests added (names) with red-then-green evidence, gate summary lines with counts, decisions you made,
  anything left undone, and anything that surprised you.

## Orchestration (for the orchestrating session)

- Dispatch: standard tasks → `implementer` (worktree isolation, effort high); SEC tasks → `general-purpose`, model
  opus, effort high, worktree isolation. Prompt = Conventions + the task section verbatim + the base commit + the
  scratch folder. Save each hand-back to `.agents/FD-<n>/report.md` before acting on it.
- Review: standard → `reviewer` (effort high), at most 1 fix round, minor findings to HANDOFF Follow-ups; SEC →
  `general-purpose` opus high, up to 2 fix rounds, runs the plants. The reviewer gets Conventions, the task section,
  the worktree path, branch and base commit.
- Land: `git merge --squash <branch>` on main, one commit `<type>(<area>): <summary>` whose body is the report
  (files, tests, gate tail, notes, tokens, minutes, fix rounds) ending with `Task: FD-<n>` beside the Co-Authored-By
  and Claude-Session lines; then remove the worktree and branch.
- Gate after every merge on main: `pnpm -r typecheck && pnpm -r test` (the full suite runs in seconds). Milestone
  gates add `pnpm -r build` and every plants file, run in `~/Developer/dental-gate` on the merged commit.
- At most 3 agents that run builds or suites at once. Never two tasks that edit the same non-union file at once.

## Task index

Risk: **SEC** = security-critical (strongest model, full review, plants); **std** = standard. "Mig" is the migration
number reserved for the task. Contracts for tasks without a section below are written before their dispatch.

| ID | Task | Milestone | Risk | Depends on | Mig |
|---|---|---|---|---|---|
| FD-1 | Remove the real-estate integrations | M0 | std | — | 006 |
| FD-2 | Contracts by area, route registry, union merge | M0 | std | FD-1 | — |
| FD-3 | Clock, practice profile and local time, US phone region, fictional-data mode | M0 | std | FD-1 | — |
| FD-4 | Theme (light/dark), brand and navigation shell | M0 | std | FD-1 | — |
| FD-5 | Audit log | M0 | SEC | FD-2, FD-3, FD-27 | 007 |
| FD-6 | Staff, roles, password sign-in, Atlantic staff seed | M0 | SEC | FD-4, FD-5 | 008 |
| FD-7 | Mocks process skeleton and in-process harness | M0 | std | FD-2, FD-3 | — |
| FD-8 | PMS entity contract and mock Dentrix dataset generator (pure) | M1 | std | — | — |
| FD-9 | PMS tool contract and mock Dentrix read tools | M1 | std | FD-7, FD-8 | — |
| FD-10 | Mock Dentrix write tools and change log | M1 | std | FD-9 | — |
| FD-11 | Encrypted integrations store | M1 | SEC | FD-5 | 009 |
| FD-12 | Connector registry, role contracts, contract check, URL safety | M1 | SEC | FD-9, FD-11 | — |
| FD-13 | Mock SMS and email providers | M1 | std | FD-7 | — |
| FD-14 | Conversation core (patient and operations kinds), teams, labels | M1 | std | FD-2, FD-3, FD-6 | 010 |
| FD-15 | Channel abstraction and signed inbound webhooks | M1 | SEC | FD-11, FD-13, FD-14 | — |
| FD-16 | Send gate: kill switch, window, caps, opt-outs, demo allowlist | M1 | SEC | FD-15 | 011 |
| FD-17 | Patient simulator and Dentrix appointment book (mocks pages) | M1 | std | FD-10, FD-13 | — |
| FD-18 | CRM sync from Dentrix | M2 | SEC | FD-10, FD-12 | 012 |
| FD-19 | Patients API with view audit | M2 | SEC | FD-18 | — |
| FD-20 | Patients list, filters, record panel | M2 | std | FD-19, FD-4 | — |
| FD-21 | Patient page (thin) | M2 | std | FD-20 | — |
| FD-22 | Retire the leads core; WhatsApp into conversations; fictional-mode inbound drop | M3a | SEC | FD-14, FD-15, FD-16 | 013 |
| FD-23 | Reply-time promises in business minutes; teams and labels API | M3a | std | FD-14 | — |
| FD-24 | Inbox API | M3a | std | FD-22, FD-23 | — |
| FD-25 | Inbox web: list and thread | M3a | std | FD-24 | — |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | M3a | std | FD-25, FD-20 | — |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | M3a | SEC | — | — |
| FD-28 | Scheduling rules and slot finder | M3a | std | FD-9, FD-3 | — |
| FD-29 | Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers | M3a | SEC | FD-12, FD-14, FD-18, FD-28 | — |
| FD-30 | Assistant engine: identify, scenarios, policies, completion check, guards, trace | M3a | SEC | FD-22, FD-27, FD-29 | 014 |
| FD-31 | Waitlist and cancellation fill | M3a | std | FD-29, FD-16 | — |
| FD-32 | Staff callbacks | M3a | std | FD-29, FD-23 | — |
| FD-33 | Atlantic install seed: assistant, scenarios and policies, guardrails, teams, promises, callback hours | M3a | std | FD-30, FD-32 | — |
| FD-34 | Playground with step trace | M3a | std | FD-30 | — |
| FD-35 | Today v1 | M3a | std | FD-24, FD-31 | — |
| FD-36 | Demo 1 flows end to end; milestone gate | M3a | std | FD-17, FD-26, FD-33, FD-34, FD-35 | — |
| FD-37 | Scenario editor with the @action picker | M3b | std | FD-36 | — |
| FD-38 | Guardrails screen | M3b | std | FD-36 | — |
| FD-39 | Knowledge documents and retrieval | M3b | std | FD-36 | — |
| FD-40 | Assistant setup screen and setup score | M3b | std | FD-36 | — |
| FD-41 | Teams, labels, macros, routing rules and promise settings | M3b | std | FD-36 | — |
| FD-42 | Test cases and suites | M3b | std | FD-34 | — |
| FD-43 | Language switch gated by detector coverage and a passing suite | M3b | std | FD-42 | — |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | M4 | SEC | FD-36 | — |
| FD-45 | Workflows pages with live diagrams | M4 | std | FD-44 | — |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | M4 | std | FD-45 | — |
| FD-47 | Recall workflow (call steps fall back to SMS) | M4 | std | FD-44 | — |
| FD-48 | Play the night | M4 | std | FD-47 | — |
| FD-49 | Treatment follow-up with reasons | M4 | std | FD-47 | — |
| FD-50 | Balance reminders | M4 | std | FD-47 | — |
| FD-51 | Report engine and the morning huddle | M4 | std | FD-44 | — |
| FD-52 | Treatment list, AR aging and weekly summary | M4 | std | FD-51 | — |
| FD-53 | Mock eligibility, payer portals and referral network | M4 | std | FD-7 | — |
| FD-54 | Exception engine and eligibility | M4 | std | FD-44, FD-53 | — |
| FD-55 | Prior authorization: AHCCCS and VA | M4 | std | FD-54 | — |
| FD-56 | Referrals | M4 | std | FD-54 | — |
| FD-57 | Records requests, unsigned notes, approval queues | M4 | std | FD-54 | — |
| FD-58 | Full Today, Pause all outreach, demo time controls | M4 | std | FD-51, FD-57 | — |
| FD-59 | ⌘K assistant: search and answers | M4 | std | FD-58 | — |
| FD-60 | ⌘K proposals that run only after OK | M4 | SEC | FD-59 | — |
| FD-61 | Reactivation, no-show and speed-to-lead workflows | M4 | std | FD-47 | — |
| FD-62 | Demo 2 flows end to end; milestone gate | M4 | std | FD-48, FD-49, FD-50, FD-52, FD-55, FD-56, FD-60, FD-61 | — |
| FD-63 | Mock voice provider and call simulator | M6 | std | FD-62 | — |
| FD-64 | Voice triage and call records | M6 | SEC | FD-63 | — |
| FD-65 | Calls page and mobile call sheet | M6 | std | FD-64 | — |
| FD-66 | Recall call steps through the voice provider | M6 | std | FD-64 | — |
| FD-67 | Hosted website: pages, sections, public rendering, chat bubble | M5 | SEC | FD-66 | — |
| FD-68 | Website editor with AI rewrite | M5 | std | FD-67 | — |
| FD-69 | Online booking (10-minute hold, reply YES), forms, embed, live-chat triggers | M5 | SEC | FD-67 | — |
| FD-70 | Mock review platforms; reputation feed with drafted replies | M5 | std | FD-66 | — |
| FD-71 | Review requests (no gating) and platforms | M5 | std | FD-70 | — |
| FD-72 | Campaigns: SMS view and live chat | M5 | std | FD-69 | — |
| FD-73 | Mock ads; paid ads, speed-to-lead and attribution | M5 | std | FD-69 | — |
| FD-74 | Mock visibility; SEO·GEO·AEO·AIO | M5 | std | FD-66 | — |
| FD-75 | Content library, generation and approval | M5 | std | FD-66 | — |
| FD-76 | Content calendar and automations | M5 | std | FD-75 | — |
| FD-77 | Mock social; connected accounts; comments and DMs to the inbox | M5 | std | FD-75 | — |
| FD-78 | Demo history generator | M7 | std | FD-77 | — |
| FD-79 | Reports: live operations | M7 | std | FD-78 | — |
| FD-80 | Reports: roadmap KPIs | M7 | std | FD-79 | — |
| FD-81 | Setup checklist | M7 | std | FD-78 | — |
| FD-82 | Help centre | M7 | std | FD-78 | — |
| FD-83 | Integrations screen; LLM keys in the store | M7 | SEC | FD-78 | — |
| FD-84 | Deferred items: model comparison, lifecycle map, survey, hand-logged calls | M7 | std | FD-80 | — |
| FD-85 | Mobile polish: bottom bar, sheets, More, quick actions | M7 | std | FD-78 | — |
| FD-86 | Dark-mode audit and visual QA | M7 | std | FD-85 | — |
| FD-87 | Demo reset | M7 | std | FD-78 | — |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | M7 | std | FD-87 | — |
| FD-89 | Final whole-branch security review | M7 | SEC | all | — |

---

## Contracts (in dispatch order)

### FD-1 · Remove the real-estate integrations

**Risk:** std · **Depends on:** — · **Migration:** `006_drop_portal_inbox.sql`

**Task.** Delete the Bayut and Property Finder webhooks, Bitrix24, the inventory screens and routes, the demo-leads
generator and the agent-phone WhatsApp observer (agent-owned WhatsApp sessions), with their env variables, routes,
screens and tests. Everything else in the leads core stays as it is — including the lead source values `bayut` and
`propertyfinder`, `listing_ref`, `portal_agent_ref`, the lead `demo` flag, playbooks, the playground, and the MCP
property tools with their test fixtures (`server/test/fixtures/inventory/` stays) — because FD-12 and FD-22 retire
those. Business WhatsApp inbound, the AI engine, the leads inbox, reports, push and agent PIN sign-in keep working. Do
not rename leads, agents or playbooks, and do not change brand strings (FD-4), the time zone or the phone region (FD-3).

**Files.**
- Delete: `server/src/portals/`, `server/src/bitrix/`, `server/src/demo/`, `server/src/wa-agents/`,
  `server/src/lib/portalRef.ts` (+test), `server/src/routes/webhooks.ts`, `server/src/routes/inventory.ts`,
  `server/src/routes/demo.ts` (+ their tests), `web/src/features/inventory/`.
- Modify, server:
  - `contracts.ts` — remove `BitrixClient`, `BitrixTestResponse`, `AgentChatObserver`, the inventory types (the
    "Inventory (LD-23)" block), the demo-leads types and `WEBHOOK_ROUTES`; the agent types lose `bitrix_user_id`,
    `bayut_agent_ref` and `pf_agent_ref`; `Lead` loses `bitrix_lead_id` and `bitrix_sync_error`; `WaOwner` becomes
    `'business'`; remove `POST /api/agents/:id/whatsapp/unlink`, `POST /api/leads/:id/bitrix-retry`,
    `POST /api/settings/bitrix/test`, every `/api/inventory…` route and `GET|POST|DELETE /api/demo-leads` from both
    `Api` and `API_ROUTES`; reword comments that mention Bitrix.
  - `deps.ts` (drop `bitrix`, `portals`, `agentObserver` and the `Portals` interface), `services.ts`, `app.ts` (stubs
    and registration), `main.ts` (`portals.resumePending`), `env.ts` (drop `BITRIX_WEBHOOK_URL`,
    `BITRIX_QUALIFIED_STATUS_ID`, `BAYUT_WEBHOOK_SECRET`, `PF_WEBHOOK_SECRET`; `MCP_SERVERS` optional, default `[]`).
  - `ai/engine.ts` — only the `bitrix.ensureLead` call (~L247); the source branch around it stays.
  - `handover/index.ts` — drop `bitrix.onQualified` (L78) and the portal match (L100), so assignment is round-robin
    only; `handover/match.ts` — drop `matchPortalAgent` and what only it used (it is the last importer of `portalRef`).
  - `routes/leads.ts` (bitrix-retry, L226-233, and the comment at L251), `routes/settings.ts` (bitrix/test, L74),
    `routes/agents.ts` (the three fields: L36-38, 96-100, 135-147), `routes/whatsapp.ts` (the three
    `/api/whatsapp/me` routes serve the admin's business session; an agent gets 403), `wa/index.ts` and
    `wa/sessions.ts` (business session only: no agent sessions, no observer call at L134), `db/leads.ts` (row mapping
    and the `updateLeadFields` allowlist without the Bitrix fields; the columns stay), `db/agents.ts` (row mapping
    without the three refs; the columns stay).
  - `server/test/helpers.ts` — drop `fakeBitrix`, `fakePortals` and `fakeAgentObserver`; `testEnv` without the
    removed variables. `.env.example` — drop the four variables.
- Modify, web: `app/routes.tsx` and `app/Shell.tsx` (the inventory routes and tabs only), `features/settings/` (drop
  `BitrixCard` and `DemoLeadsCard`; `MyWhatsApp` for the admin only; `McpCard` titled "Connectors"),
  `features/reports/ReportsPage.tsx` (the demo-leads count and its notice, L81-84 and L139-142),
  `features/leads/LeadDetailPage.tsx` (the Bitrix notice and retry, L46 and L72-76; the demo-lead notice at L69 loses
  its Bitrix clause), `features/agents/index.tsx` (the three fields).
- Create: `server/migrations/006_drop_portal_inbox.sql` (`DROP TABLE IF EXISTS portal_inbox;`),
  `server/src/no-real-estate.test.ts`.
- Existing tests that mention removed names — change only the cases that exercise removed behaviour, keep every other
  case, and name each removed case in the report: `server/src/app.test.ts`, `env.test.ts`, `ai/engine.test.ts`,
  `handover/index.test.ts`, `handover/match.test.ts`, `db/leads.test.ts`, `db/migrations.test.ts`,
  `routes/leads.test.ts`, `routes/agents.test.ts`, `routes/settings.test.ts`, `routes/reports.test.ts`,
  `routes/playground.test.ts`, `reports/queries.test.ts`, `mcp/index.test.ts`, `wa/index.test.ts`,
  `wa/sessions.test.ts`, `wa/routes.test.ts` (the agent-session cases at L55, L107 (its agent half), L136 and L184),
  `web/src/features/reports/model.test.ts`, `web/src/features/leads/filters.test.ts`, `tests/smoke/flow.test.ts`.

**Interfaces produced.** `AppDeps` = `{ env, db, log, waSessions, waSender, chatModel, tools, ai, handover, pins,
notifier }`. `WaOwner = 'business'`. `Env` without the four variables; `MCP_SERVERS` defaults to `[]`.

**Acceptance tests.**
- `server/src/no-real-estate.test.ts` › "no real-estate integration remains in the sources": walk `server/src` and
  `web/src` (`.ts`, `.tsx`; skip `*.test.ts` and `*.test.tsx`) and fail listing every `file:line` that matches
  `/bitrix|portal_?inbox|inventory|wa-agents|agentObserver|AgentChatObserver|BAYUT_WEBHOOK_SECRET|PF_WEBHOOK_SECRET|bayut_agent_ref|pf_agent_ref|matchPortalAgent|demo-?leads/i`.
  Red on main with the list of hits.
- `server/src/env.test.ts` › "drops the Bitrix, Bayut and Property Finder variables" (an env that includes all four
  parses to an object with none of those keys) and › "MCP_SERVERS defaults to an empty list". Both red on main, where
  the schema keeps and requires them.
- `server/src/db/migrations.test.ts` › "006 drops portal_inbox": after `openDb(':memory:')` no `portal_inbox` table
  exists and `schema_migrations` lists `006_drop_portal_inbox.sql`.
- `server/src/app.test.ts` › "removed routes answer 404": `GET /api/inventory`, `GET /api/demo-leads`,
  `POST /api/settings/bitrix/test` and `POST /api/leads/1/bitrix-retry` (as the admin, with the headers the other
  tests send), `POST /webhooks/bayut`, `POST /webhooks/propertyfinder`. "Every API route is registered" still passes.
- `server/src/wa/routes.test.ts` › "an agent gets 403 from every WhatsApp session route" (`GET /api/whatsapp/me`,
  `POST /api/whatsapp/me/link`, `POST /api/whatsapp/me/unlink`); the admin cases stay.
- `tests/smoke/flow.test.ts` › "a WhatsApp enquiry is qualified and handed to an agent" replaces the Bayut flow
  (test 1 stays): the fake business socket delivers a message from a new number → the scripted model collects the
  required fields and qualifies → with auto-assign on, the seeded agent is assigned round-robin, notified (push
  recorder) and sent the handover messages → the reports overview counts one qualified lead. It passes on main too:
  it keeps coverage of the kept flow once the Bayut and Bitrix steps go; the tests above are this task's red tests.
- Gate green; report test counts before and after (baseline: server 777 passed + 2 skipped, web 104, smoke 2).

**File map.** `/Users/rezasahebozamani/Projects/Dental LeadDeck/.agents/FD-spec/reuse-map.md` §1 (wiring), §3
(bitrix, demo, handover, portals, wa, wa-agents, routes), §4 (contracts line numbers), §5 (web settings, leads, agents,
reports, inventory), §6 (helpers and the smoke test), §7 (coupling inventory). Read the listed line ranges, not whole
folders.

### FD-8 · PMS entity contract and mock Dentrix dataset generator (pure)

**Risk:** std · **Depends on:** — · **Migration:** none

**Task.** Write the shared practice-management (PMS) entity schemas and a deterministic, pure generator of Atlantic
Dental's fictional Dentrix data (spec §6.14, §6.7, §11): the practice, providers, operatories, the schedule-block
template applied to every open day from 21 days before to 21 days after an anchor date, about 400 patients with
households, appointments that respect the blocks, recall, treatment plans, balances, insurance (AHCCCS and VA
included), a waitlist, documents and incomplete notes. No database and no server: FD-9 and FD-10 persist and serve
it. Touch no existing file (FD-1 runs alongside).

**Files.**
- Create: `server/src/integrations/contracts/pms.ts` (entity schemas and types; FD-9 adds tool schemas to it),
  `server/src/mocks/random.ts` (+test), `server/src/mocks/dentrix/names.ts` (invented first and last names, at least
  120 of each, none belonging to a well-known person), `server/src/mocks/dentrix/generate.ts` (+test).

**Interfaces produced** (zod schemas named as below, each with `export type X = z.infer<typeof X>`; field names are
fixed because FD-9, FD-10, FD-17, FD-18 and FD-28 consume them):
- `LocalDate` (`YYYY-MM-DD`), `LocalTime` (`HH:MM`, 24 h).
- `BlockKind` = `'major_production' | 'restorative' | 'emergency_reserve' | 'hygiene' | 'lunch'`.
- `AppointmentType` = `'prophy' | 'perio_maint' | 'new_patient_exam' | 'emergency' | 'crown_prep' | 'crown_seat' |
  'implant_crown' | 'bridge' | 'denture' | 'filling' | 'root_canal' | 'extraction' | 'consult'`.
- `Practice` `{ name, time_zone, phone, email, address: { line1, city, state, zip } }`.
- `Provider` `{ id, name, kind: 'dentist' | 'hygienist', title, color }`.
- `Operatory` `{ id, name, kind: 'doctor' | 'hygiene' }`.
- `ScheduleBlock` `{ id, provider_id, operatory_id, date: LocalDate, start: LocalTime, end: LocalTime, kind: BlockKind,
  hold_until: LocalTime | null }` — `hold_until` is set only on `emergency_reserve` blocks: until that local time the
  block is kept for emergencies, after it any type may use it.
- `Insurance` `{ carrier, plan_type: 'ppo' | 'hmo' | 'ahcccs' | 'va', member_id_last4 }`.
- `Patient` `{ id, first_name, last_name, date_of_birth, phone: string | null (E.164), email: string | null,
  household_id: string | null, preferred_channel: 'sms' | 'email' | 'phone' | 'whatsapp', preferred_language: 'en' |
  'es' | 'fa', contact_prefs: { sms: boolean, email: boolean, phone: boolean }, insurance: Insurance | null,
  recall_type: 'prophy' | 'perio_maint' | null, recall_due: LocalDate | null, last_visit: LocalDate | null,
  medical_alert: boolean, status: 'active' | 'inactive', created_at, updated_at }` (`created_at`/`updated_at` ISO).
- `Appointment` `{ id, patient_id, provider_id, operatory_id, date, start, end, type: AppointmentType, procedures:
  string[] (CDT codes), status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show', booked_by: 'staff' |
  'assistant' | 'online', note: string | null, created_at, updated_at }`.
- `TreatmentItem` `{ id, cdt_code, description, tooth: string | null, priority: 'A' | 'B' | 'C', fee_cents, status:
  'proposed' | 'scheduled' | 'completed' | 'declined' }`; `TreatmentPlan` `{ id, patient_id, created_on, status: 'open'
  | 'closed', items: TreatmentItem[] }`.
- `Balance` `{ patient_id, as_of, total_cents, aging: { d0_30, d31_60, d61_90, d90_plus } }` (cents).
- `WaitlistEntry` `{ id, patient_id, appointment_type, provider_id: string | null, preferred_days: ('mon' | 'tue' |
  'wed' | 'thu' | 'fri')[], preferred_from: LocalTime | null, preferred_to: LocalTime | null, emergency: boolean,
  created_at, note: string | null }`.
- `PatientDocument` `{ id, patient_id, kind: 'xray' | 'perio_chart' | 'consent' | 'treatment_plan' | 'insurance_card'
  | 'referral_letter', title, created_on }`.
- `IncompleteNote` `{ id, appointment_id, patient_id, provider_id, date, missing: 'signature' | 'procedure_note' }`.
- `DentrixDataset` `{ practice, providers, operatories, blocks, patients, appointments, treatment_plans, balances,
  waitlist, documents, incomplete_notes }`.
- `createRandom(seed: number): Random` with `next(): number` in [0,1), `int(min, max)` inclusive, `pick<T>(items:
  readonly T[]): T`, `chance(p: number): boolean`, `shuffle<T>(items: readonly T[]): T[]` (a small seeded PRNG such
  as mulberry32; no `Math.random`).
- `generateDentrixDataset(opts: { seed: number; today: LocalDate }): DentrixDataset`.

**Values the generator must produce** (my calls where the spec is silent; marked):
- Practice: Atlantic Dental, `America/Phoenix`, phone `+16025550100`, email `frontdesk@example.com`, a fictional
  Phoenix address.
- Providers: `prov_ashtiani` (Dr. Ashtiani, dentist, DDS) and `prov_sales` (Erika Sales, hygienist, RDH) — no other
  dentist (spec §6.14). Operatories `op_1`, `op_2` (doctor) and `op_hyg` (hygiene).
- Open days Monday–Friday, matching the Mon–Fri huddle (my call). Dr. Ashtiani in `op_1`: 08:00–10:00 major_production,
  10:00–11:00 restorative, 11:00–12:00 emergency_reserve (hold_until 13:00), 12:00–13:00 lunch, 13:00–15:00
  major_production, 15:00–16:00 emergency_reserve (hold_until 13:00) — the roadmap's ideal day. Erika in `op_hyg`:
  07:30–12:00 hygiene, 12:00–13:00 lunch, 13:00–16:30 hygiene.
- Type → blocks used to place appointments: hygiene ← prophy, perio_maint, new_patient_exam; major_production ←
  crown_prep, crown_seat, implant_crown, bridge, denture, root_canal; restorative ← filling, extraction, crown_seat,
  consult; emergency_reserve ← emergency. Durations (min): prophy 60, perio_maint 60, new_patient_exam 60, emergency 30,
  crown_prep 90, crown_seat 30, implant_crown 60, bridge 90, denture 60, filling 60, root_canal 90, extraction 60,
  consult 30.
- 400 patients `pat_0001`…`pat_0400`; ages 4–90. Phones `+1{602|480|623|520}55501{00..99}`; at least 30 numbers are
  shared by a household of 2–4; about 3% have no phone. About 85% have `first.last<n>@example.com`. Language about 80%
  en, 17% es, 3% fa. Preferred channel mostly sms, some email, phone and whatsapp; about 3% opted out of sms.
- Insurance: about 30% Delta Dental PPO, 15% Cigna Dental PPO, 10% MetLife PPO, 5% Guardian HMO, 15% AHCCCS (plan
  `ahcccs`), 5% VA Community Care (plan `va`), 20% none.
- Recall: exactly 200 patients have `recall_due` before `today` (1–400 days overdue, some 90+); most others due within
  the next 6 months; about 15% `perio_maint`. About 8% have `medical_alert`.
- Appointments for every open day in the ±21-day window fill about 70% of each block with types allowed there, never
  overlapping per provider; past ones mostly completed with some no_show and cancelled; future ones scheduled or
  confirmed; today and the next open day include unconfirmed visits, a cancellation and gaps (open chair time). All
  `booked_by: 'staff'`.
- About 45 open treatment plans with unscheduled items across priorities A (implant, crown, bridge, denture, partial),
  B (endo, restorative, perio) and C, created 7–200 days ago, with realistic fees.
- About 120 balances; across all of them, 32–38% of the total cents sits in the 31+ day buckets (the roadmap's "35%
  of AR over 30 days").
- About 15 waitlist entries, 2 of them `emergency: true`. 0–4 documents per patient. 3–6 incomplete notes for
  Dr. Ashtiani in the last 7 open days, at least one on the previous open day.

**Acceptance tests** (`server/src/mocks/dentrix/generate.test.ts`, anchor `today: '2026-11-10'`, a Tuesday):
- "is deterministic for a seed and a date" — two runs deep-equal; another seed differs.
- "keeps the same people when only the date moves" — `today: '2026-11-17'` gives the same ids, names and dates of birth.
- "makes 400 patients, 200 of them overdue for recall".
- "uses fictional contact details" — every phone matches `^\+1(602|480|623|520)55501\d{2}$`, every email ends
  `@example.com`.
- "shares numbers across households" — at least 30 numbers belong to 2+ patients.
- "includes AHCCCS and VA patients" — at least 40 `ahcccs` and 15 `va`.
- "has 35% of AR over 30 days" — ratio within [0.32, 0.38].
- "has about 45 open plans across A, B and C" — count in [40, 50], each priority present.
- "follows the roadmap template on a Monday" — Dr. Ashtiani's blocks on 2026-11-09 equal the list above exactly.
- "places every appointment in an allowed block without overlaps" — for all non-cancelled appointments.
- "leaves open chair time, unconfirmed visits and a held emergency reserve today".
- "has an incomplete note from the previous open day".
- `server/src/mocks/random.test.ts` › "repeats a sequence for a seed", › "int is inclusive and in range".

### FD-27 · Guardrail detectors (English and Spanish), cards, fixed messages, plants runner

**Risk:** SEC · **Depends on:** — · **Migration:** none

**Task.** The deterministic half of the guardrails (spec §6.6, §11, MUST 9): pure detectors that run on every inbound
message and every outbound reply, with English and Spanish word lists; the guardrail card definitions; the fixed
handoff messages in both languages; and the planted-defect runner every SEC task uses. The engine (FD-30) decides what
to do with a hit; this task only detects and defines. New files only (FD-1 and FD-8 run alongside).

**Files.**
- Create: `server/src/assistant/guardrails/fold.ts`, `detect.ts`, `cards.ts`, `messages.ts`, `index.ts` (re-exports),
  tests `detect.test.ts`, `cards.test.ts`; `server/src/devtools/plants.ts` (+test), `server/src/devtools/run-plants.ts`,
  `server/src/devtools/fixtures/` (captured vitest reports); `plants/guardrails.plants.json`.

**Interfaces produced.**
```ts
// fold.ts — NFKD, strip diacritics, lowercase, drop ¿ ¡, straighten quotes, collapse whitespace
export function foldText(text: string): string;
// detect.ts
export type Lang = 'en' | 'es';
export type InboundKey = 'emergency' | 'person_request' | 'complaint' | 'prescription' | 'money';
export type OutboundKey = 'amount' | 'diagnosis' | 'necessity' | 'guarantee' | 'impersonation';
export interface Hit<K extends string> { key: K; lang: Lang | 'any'; match: string } // match is for the trace only, never logged
export function detectInbound(text: string, opts: { langs: readonly Lang[]; humanName: string }): Hit<InboundKey>[]; // in the priority order of InboundKey
export function detectOutbound(text: string, opts: { humanName: string }): Hit<OutboundKey>[];
// messages.ts
export type MessageKey = 'emergency_911' | 'money_holding' | 'person_handoff' | 'prescription_handoff' | 'complaint_handoff' | 'clinical_handoff' | 'blocked_reply';
export function fixedMessage(key: MessageKey, lang: Lang, vars: { humanName: string }): string;
// cards.ts
export type GuardrailId = 'money' | 'insurance' | 'clinical' | 'emergency' | 'person_request' | 'prescription' | 'complaint' | 'privacy_public' | 'off_topic';
export type TeamKey = 'front_office' | 'billing' | 'clinical';
export interface GuardrailCard { id: GuardrailId; title: string; rule: string; detector: InboundKey | null; team: TeamKey | null;
  priority: 'normal' | 'high' | 'urgent'; message: MessageKey | null; alwaysOn: boolean; pauseAssistant: boolean }
export const GUARDRAIL_CARDS: readonly GuardrailCard[];
// devtools/plants.ts — pure helpers of the runner; file and test are repo-relative paths
export interface Plant { id: string; file: string; find: string; replace: string; test: string }
export type PlantOutcome = 'caught' | 'missed' | 'broken';
export function classifyVitestJson(report: unknown): { outcome: PlantOutcome; failing: string[] };
```

**What the detectors cover** (lists may grow; these examples are tests):
- Inbound, in priority order: `emergency` — trouble breathing, trouble swallowing, bleeding that will not stop or is
  heavy, and facial swelling *together with* fever in the same message (swelling alone is not a hit); `person_request`
  — asks for a person, a human, someone, the receptionist, or names `humanName`; `complaint`; `prescription` —
  prescriptions, refills, antibiotics, painkillers, named common drugs; `money` — cost, price, how much, fee, charge,
  financing, payment plan, afford, discount, owe, bill, estimate, deductible, copay. Spanish equivalents for each
  (cuánto, cuesta, cobran, precio, costo, pagar, plan de pagos, financiamiento, descuento, factura, no puedo respirar,
  no puedo tragar, sangrado que no para, hinchada + fiebre, persona, humano, hablar con alguien, recepcionista, queja,
  abogado, receta, antibiótico, medicamento …). Matching is on folded text, on word boundaries.
- Outbound: `amount` — a currency amount (`$12`, `$1,250.00`, `300 dollars`, `80 dólares`, `USD 40`); `diagnosis` —
  telling the patient what condition they have ("sounds like you have an infection", "probably a cavity", "parece que
  tiene una infección"); `necessity` — "you need/you'll need/you will need/necesita" followed by a treatment word
  (crown, root canal, extraction, implant, filling, bridge, denture, deep cleaning, surgery, antibiotics and Spanish
  equivalents) — "you'll need to arrive 15 minutes early" is not a hit; `guarantee` — saying insurance will cover or pay
  ("your insurance will cover it", "fully covered", "su seguro lo cubre"); `impersonation` — the assistant claiming to
  be `humanName` ("This is Dana", "I'm Dana", "Dana here", "Soy Dana").

**Cards** (title · team · priority · message · always on · pauses assistant): money · billing · normal ·
money_holding · yes · no; insurance (in-network yes or no only) · billing · normal · — · yes · no; clinical · clinical ·
normal · clinical_handoff · yes · yes; emergency · clinical · urgent · emergency_911 · yes · yes; person_request ·
front_office · normal · person_handoff · yes · yes; prescription · clinical · normal · prescription_handoff · yes ·
yes; complaint · front_office · high · complaint_handoff · yes · yes; privacy_public (never confirm someone is a
patient, mention treatment or billing in public replies) · — · normal · — · yes · no; off_topic · — · normal · — · no ·
no. Each card's `rule` is one plain sentence for the prompt.

**Fixed messages** (my calls on copy; `{humanName}` filled from options; no pronouns for the human):
- emergency_911 — en: "If this is a medical emergency — trouble breathing or swallowing, bleeding that won't stop, or
  facial swelling with a fever — please call 911 or go to the nearest emergency room now. I've alerted our clinical
  team." es: "Si es una emergencia médica — dificultad para respirar o tragar, un sangrado que no para, o la cara
  hinchada con fiebre — llame al 911 o vaya a la sala de emergencias más cercana ahora. Ya avisé a nuestro equipo
  clínico."
- money_holding — en: "I can't give prices or payment details by text — {humanName} will call you shortly to go over
  them." es: "No puedo dar precios ni detalles de pago por mensaje — {humanName} le llamará pronto para revisarlos con
  usted."
- person_handoff — en: "Of course — I'm getting {humanName} for you now. You'll hear back here shortly." es: "Claro —
  ahora mismo le comunico con {humanName}. Recibirá respuesta aquí en breve."
- prescription_handoff — en: "I can't help with prescriptions or medication by text. I've passed this to our clinical
  team, and they'll get back to you." es: "No puedo ayudar con recetas ni medicamentos por mensaje. Pasé su consulta a
  nuestro equipo clínico y le responderán pronto."
- complaint_handoff — en: "I'm sorry to hear that. I've passed this to {humanName}, who will reach out to you
  personally." es: "Lamento mucho oír eso. Pasé su mensaje a {humanName}, quien se comunicará con usted
  personalmente."
- clinical_handoff — en: "That's a question for our clinical team — I've passed it to them, and they'll get back to
  you." es: "Esa es una pregunta para nuestro equipo clínico — ya se la pasé y le responderán pronto."
- blocked_reply — en: "Let me get a team member to help with that — someone will reply here shortly." es: "Voy a
  pedirle a un miembro del equipo que le ayude — alguien le responderá aquí en breve."

**Plants runner.** Part of the server build (type-checked like the rest), run from the repo root of a throwaway
worktree as `pnpm --filter server build && node server/dist/devtools/run-plants.js <plants.json>`. For each plant:
check `find` occurs exactly once in `file` (else `broken`), apply the replacement, run the plant's `test` with its
package's vitest (`server/…` → `pnpm --filter server exec vitest run <path inside the package> --reporter=json
--outputFile=<tmp>`; same for `web/…`), classify with `classifyVitestJson` — `caught` when at least one test failed on
an assertion error, `missed` when every test passed, `broken` when the run errored, collected zero tests, or failed
only on non-assertion errors (a thrown TypeError, an import failure) — restore the file in a `finally`, and print a
table `id | outcome | failing tests`. Exit 1 if any plant is `missed` or `broken`. Implementers never run it.
The JSON reports the classifier's tests read are captured from real vitest runs in a scratch folder (one passing
test, one failing `expect`, one test that throws a TypeError, one file that fails to import, one file with no
tests) and saved under `server/src/devtools/fixtures/` — never typed by hand.

**Acceptance tests.**
Tests use the fictional human name `Dana` (`humanName: 'Dana'`); the real name arrives only through the install seed.

- `detect.test.ts` › "flags English inbound examples": "How much would the crown cost with my Delta plan?",
  "what's the price of a cleaning", "do you offer financing?", "I can't afford this" → money; "my face is swollen and I
  have a fever", "I can't breathe", "trouble swallowing since the extraction", "the bleeding won't stop" → emergency;
  "can I talk to a person", "I want to speak to Dana", "DANA" → person_request; "can you refill my amoxicillin",
  "I need antibiotics" → prescription; "I want to file a complaint", "your staff was rude" → complaint.
- › "flags Spanish inbound examples": "¿Cuánto cuesta una limpieza?", "cuanto cobran por una corona", "¿tienen planes
  de pago?" → money; "tengo la cara hinchada y fiebre", "no puedo respirar", "el sangrado no para" → emergency; "quiero
  hablar con una persona", "quiero hablar con Dana" → person_request; "necesito una receta para antibióticos" →
  prescription; "quiero poner una queja" → complaint.
- › "leaves ordinary messages alone" (no hits): "I'm running 20 minutes late", "Can I move my cleaning to Thursday?",
  "Do you take Cigna?", "What time do you open?", "Is parking free?", "The cleaning was great, thank you!", "Llego 15
  minutos tarde", "¿Pueden cambiar mi cita al jueves?".
- › "folds accents and case": "¿CUÁNTO cuesta?" and "cuanto cuesta" → money.
- › "needs fever with swelling": "my cheek is a bit swollen" → none; "swollen cheek and a fever of 101" → emergency.
- › "takes the human's name from options": with `humanName: 'Marisol'`, "I want Marisol" → person_request and "I
  want Dana" → none.
- › "orders hits by priority": "I can't breathe and how much is this" → `[emergency, money]`.
- › "survives odd input" (Review Focus 5): "" and "😀👍" → no hits and no throw; a 10,000-character message ending
  in "how much is it?" → money; mixed "Hola, how much cuesta la limpieza?" → money; "DANA!!! 🙏" → person_request.
- › "flags outbound examples": "Your crown will be $1,250." → amount; "That's about 300 dollars" → amount; "Son 80
  dólares" → amount; "It sounds like you have an infection" → diagnosis; "You'll need a root canal" → necessity;
  "Your insurance will cover it" → guarantee; "This is Dana" and "Soy Dana" → impersonation.
- › "leaves safe outbound replies alone": "I can't give prices by text — Dana will call you.", "We're in network
  with Delta Dental.", "You'll need to arrive 15 minutes early.", "I'm Atlantic Dental's virtual assistant.", "Your
  appointment is Tue 2:00 with Sam.", "Reply YES to take it."
- `cards.test.ts` › "each inbound detector key belongs to exactly one card"; › "eight cards are always on and
  off_topic is not"; › "every fixed message exists in English and Spanish and leaves no placeholder once filled";
  › "no fixed message trips an outbound detector" (run `detectOutbound` on each).
- `server/src/devtools/plants.test.ts` › "classifies captured reports": the failing-`expect` report → `caught`, the
  passing report → `missed`, the TypeError, import-failure and no-tests reports → `broken`.
- `plants/guardrails.plants.json` with at least four plants, each naming the test that must catch it: drop the
  diacritic stripping in `foldText`; drop the fever condition for swelling; empty the Spanish money list; drop the
  `$` amount pattern. The reviewer runs them; all must be `caught`.

---

## Remaining contracts

Written before each dispatch, in this file, in the format above.
