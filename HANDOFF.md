---
status: active
phase: FD · M1 Practice system and channels → M2 Patients
next: FD-22 and FD-20 building, FD-95 in review; then FD-29, FD-96 and FD-21
tests: main · server 1305 passed | 3 todo · web 128/128 · smoke 2/2 (2026-11-10 17:28, full gate at 57cfd9e after FD-16)
updated: 2026-11-10 17:56 +04
---

# Medical RevOps (dental) — HANDOFF

This repository is being pivoted from Lead Desk (Prima, real estate) into **Medical RevOps**, an AI front desk and
practice-operations product for dental practices; the first install is Atlantic Dental, on fictional patients, with
every external system mocked. Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md` (task index FD-1…FD-89; each task's contract is written
into it before its dispatch). Project rules: `CLAUDE.md`. Prima's own HANDOFF and archive:
`docs/archive/prima/`.

**Never push from this repository until `origin` points at a new repo: it is still `Rezasz/prima-lead-desk`, whose
`main` deploys Prima's live app.**

## Resume here
2026-11-10 07:00 — the user delegated decisions to an Opus xhigh consultant agent; the run is autonomous and
multi-agent. 06:58 the user asked for a progress article (graphs of work done and remaining, time estimates): it is
published at https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (Next steps 6). Design and plan are committed. Spec-phase reports: `.agents/FD-spec/` (consultant.md, builder-check.md,
reuse-map.md).

In flight (worktree `.claude/worktrees/agent-<id>`, branch `worktree-agent-<id>`):
- FD-20 · Patients list, filters, record panel (std) — worktree `agent-a78ffcc75e0e98251` (branch
  `worktree-agent-a78ffcc75e0e98251`), base `04e8725`. Implement `a78ffcc75e0e98251` done 17:53: 3 commits to `b26e851`, gate
  green (web 138/138); decisions in `.agents/FD-20/decision.md`. Review `reviewer` `adbd7c425b2e07f6a` dispatched 17:54 → `review.md`
  (plants in `~/Developer/fd20-plants`).
- FD-22 · WhatsApp into conversations; the assistant trigger; fictional-mode inbound drop (SEC) — worktree `agent-a7eda452e21e8337d`
  (branch `worktree-agent-a7eda452e21e8337d`), base `57cfd9e`. Implement `a7eda452e21e8337d` (general-purpose opus high)
  done 17:56: 6 commits to `7de20c9`, gate green (server 1277 passed | 3 todo), 15 plants written; decisions in
  `.agents/FD-22/decision.md`. SEC review `a1cdbf372efce7a80` (general-purpose opus high) dispatched 17:56 → `review.md` (plants in
  `~/Developer/fd22-plants`, removed after).
- Merged (merge notes: `docs/handoff-archive.md`, the merge commits and `.agents/FD-N/merge-gate.log`): FD-8, FD-1,
  FD-2, FD-4, FD-3, FD-7, FD-9, FD-91, FD-13 (`1227e0d`), FD-27 (`585437d`), FD-10 (`487c1dc`), FD-53 (`4e98d4e`), FD-17 (`009fe87`), FD-5 (`b8f14f6`), FD-11 (`816bf8d`), FD-6 (`b2d8763`), FD-14 (`5751261`), FD-90 (`2e8db19`), FD-23 (`2765ada`), FD-12 (`5220d85`), FD-28 (`d040e57`, then `33db86c` for its re-review's minor 1), FD-15 (`3c96983`), FD-18 (`aa26735`, then `1033d4b` for its re-review 2's minor 1), FD-19 (`04e8725`), FD-16 (`57cfd9e`), FD-95 (`b226aa6`). Last full gate:
  `57cfd9e` (after FD-16) green 17:28 (`.agents/FD-16/full-gate.log`). Merges since then: FD-95.
Uncommitted: HANDOFF.md (this note).

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `~/Developer/dental-gate` after every SEC merge and every 3–4 merges (last: see Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents. Re-read each contract's file map against main
   first (FD-22 checked 17:34: the contract's `gate/send.ts` is `gate/gate.ts`; `auth/pins.ts` and `handover/index.ts`
   already call `sendToNumber`, settled in its brief). In build: FD-20, FD-22; FD-95 in review. Ready next, in order:
   FD-29 (SEC), FD-96 (SEC), FD-21 after FD-20; then FD-23–FD-26, FD-92 and on, by their dependencies. FD-89 runs last.
5. Contracts in the plan: FD-1–FD-62, FD-90–FD-95 (FD-95 added 16:44, `0da2f48`) (M4b integrated 13:4x). Next to write: M5 onward (FD-63+),
   before their dispatch. Dispatch orders for M3b, M4a and M4b are in the plan's notes.
6. Progress article https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW — refreshed 16:36 at the user's 16:23 request
   (snapshot 16:33: 23 of 94 build tasks merged, FD-16 and FD-19 in fix; median finish 2026-11-11 20:47). Data script,
   page copy and render harness in `.agents/article/` (`python3 -I .agents/article/progress-data.py <out-dir> --print`;
   set BRANCHES to the open branches first; merged tasks come from main's `Task:` trailers). To refresh: upload the 8
   JSON files as assets (one Artifact call each), one ArtifactData batch `update` of the eight `datasets/<id>` docs
   (new `/_blob/<id>`, `updated`, `edit`) pinned with `if_version`, render-check with `harness/build.py`, then delete
   the old assets. Refresh only when the user asks.

After a restart every agent listed above is dead: check `git worktree list` and each `progress.md`; keep a finished
report, otherwise judge the partial diff in its worktree and re-dispatch or finish it.

Environment (checked 06:00): permissions `defaultMode: auto`; a fresh worktree installs with
`pnpm install --frozen-lockfile --offline` in 3 s and better-sqlite3 loads. Full gates run in the detached worktree
`~/Developer/dental-gate` (`git -C ~/Developer/dental-gate checkout --detach <commit>`, then install, build, test).
This repo was copied from `~/Projects/Prima LeadDesk`: its 16 copied worktree registrations pointed at Prima's real
worktrees (a `git worktree remove` here would have deleted Prima's work), so they were moved to the session
scratchpad; `git worktree list` now shows only this repo. The `.claude/worktrees/agent-*` folders dated Oct 24 are
copies whose `.git` files point at Prima's repository: never run git inside them, never merge from them.

## Tasks

| ID | Task | Status | Started | Finished |
|---|---|---|---|---|
| FD-S | Design (spec) and consultant approval | done | 2026-11-10 05:23 | 2026-11-10 06:14 |
| FD-P | Implementation plan | done | 2026-11-10 06:14 | 2026-11-10 06:34 |
| FD-1 | Remove the real-estate integrations | done | 2026-11-10 06:34 | 2026-11-10 07:11 |
| FD-2 | Contracts by area, route registry, union merge | done | 2026-11-10 07:12 | 2026-11-10 07:41 |
| FD-3 | Clock, practice profile and local time, US phone region, fictional-data mode | done | 2026-11-10 07:42 | 2026-11-10 08:21 |
| FD-4 | Theme (light/dark), brand and navigation shell | done | 2026-11-10 07:12 | 2026-11-10 07:58 |
| FD-5 | Audit log | done | 2026-11-10 09:58 | 2026-11-10 10:54 |
| FD-6 | Staff, roles, break-glass owner, Atlantic staff seed | done | 2026-11-10 10:56 | 2026-11-10 11:50 |
| FD-90 | Staff password sign-in and team management | done | 2026-11-10 11:55 | 2026-11-10 13:13 |
| FD-91 | Mock Dentrix visit history before the window | done | 2026-11-10 08:46 | 2026-11-10 09:30 |
| FD-7 | Mocks process skeleton and in-process harness | done | 2026-11-10 08:27 | 2026-11-10 09:03 |
| FD-8 | PMS entity contract and mock Dentrix dataset generator (pure) | done | 2026-11-10 06:34 | 2026-11-10 07:09 |
| FD-9 | PMS tool contract and mock Dentrix read tools | done | 2026-11-10 09:04 | 2026-11-10 09:30 |
| FD-10 | Mock Dentrix write tools and change log | done | 2026-11-10 09:30 | 2026-11-10 10:07 |
| FD-11 | Encrypted integrations store | done | 2026-11-10 10:56 | 2026-11-10 11:47 |
| FD-12 | Connector registry, role contracts, contract check, URL safety | done | 2026-11-10 11:55 | 2026-11-10 14:17 |
| FD-13 | Mock SMS and email providers | done | 2026-11-10 09:16 | 2026-11-10 09:54 |
| FD-14 | Conversation core (patient and operations kinds), teams, labels | done | 2026-11-10 11:55 | 2026-11-10 12:38 |
| FD-15 | Channel abstraction and signed inbound webhooks | done | 2026-11-10 14:17 | 2026-11-10 15:38 |
| FD-16 | Send gate: kill switch, window, caps, opt-outs, demo allowlist | done | 2026-11-10 15:40 | 2026-11-10 17:27 |
| FD-17 | Patient simulator and Dentrix appointment book (mocks pages) | done | 2026-11-10 10:08 | 2026-11-10 10:51 |
| FD-18 | CRM sync from Dentrix | done | 2026-11-10 14:17 | 2026-11-10 15:56 |
| FD-19 | Patients API with view audit | done | 2026-11-10 15:58 | 2026-11-10 17:20 |
| FD-20 | Patients list, filters, record panel | review | 2026-11-10 17:20 | |
| FD-21 | Patient page (thin) | todo | | |
| FD-95 | Mock Dentrix: lapsed patients for Dormant and Reactivation | done | 2026-11-10 17:20 | 2026-11-10 17:55 |
| FD-96 | Opt-out words past the 256-character guard | todo | | |
| FD-22 | WhatsApp into conversations; the assistant trigger; fictional-mode inbound drop | review | 2026-11-10 17:34 | |
| FD-23 | Reply-time promises in business minutes; teams and labels API | done | 2026-11-10 12:38 | 2026-11-10 13:19 |
| FD-24 | Inbox API | todo | | |
| FD-25 | Inbox web: list and thread | todo | | |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | todo | | |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | done | 2026-11-10 06:34 | 2026-11-10 09:56 |
| FD-28 | Scheduling rules and slot finder | done | 2026-11-10 14:17 | 2026-11-10 15:09 |
| FD-29 | Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers | todo | | |
| FD-30 | Assistant engine: identify, scenarios, policies, completion check, guards, trace | todo | | |
| FD-31 | Waitlist and cancellation fill | todo | | |
| FD-32 | Staff callbacks | todo | | |
| FD-33 | Atlantic install seed: assistant, scenarios and policies, guardrails, teams, promises, callback hours | todo | | |
| FD-34 | Playground with step trace | todo | | |
| FD-35 | Today v1 | todo | | |
| FD-36 | Demo 1 flows end to end; milestone gate | todo | | |
| FD-37 | Scenario editor with the @action picker | todo | | |
| FD-38 | Guardrails screen | todo | | |
| FD-39 | Knowledge documents and retrieval | todo | | |
| FD-40 | Assistant setup screen and setup score | todo | | |
| FD-41 | Teams, labels, routing, reply-time promises and callback hours | todo | | |
| FD-42 | Test cases and suites | todo | | |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | todo | | |
| FD-94 | Macros | todo | | |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | todo | | |
| FD-45 | Workflows pages with live diagrams | todo | | |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | todo | | |
| FD-47 | Recall workflow (call steps fall back to SMS) | todo | | |
| FD-48 | Play the night | todo | | |
| FD-49 | Treatment follow-up with reasons | todo | | |
| FD-50 | Balance reminders | todo | | |
| FD-51 | Report engine and the morning huddle | todo | | |
| FD-52 | Treatment list, AR aging and weekly summary | todo | | |
| FD-53 | Mock eligibility, payer portals and referral network | done | 2026-11-10 09:58 | 2026-11-10 10:40 |
| FD-54 | Exception engine and eligibility | todo | | |
| FD-55 | Prior authorization: AHCCCS and VA | todo | | |
| FD-56 | Referrals | todo | | |
| FD-57 | Records requests, unsigned notes, approval queues | todo | | |
| FD-58 | Full Today, Pause all outreach, demo time controls | todo | | |
| FD-59 | ⌘K assistant: search and answers | todo | | |
| FD-60 | ⌘K proposals that run only after OK | todo | | |
| FD-61 | Reactivation, no-show and speed-to-lead workflows | todo | | |
| FD-62 | Demo 2 flows end to end; milestone gate | todo | | |
| FD-63 | Mock voice provider and call simulator | todo | | |
| FD-64 | Voice triage and call records | todo | | |
| FD-65 | Calls page and mobile call sheet | todo | | |
| FD-66 | Recall call steps through the voice provider | todo | | |
| FD-67 | Hosted website: pages, sections, public rendering, chat bubble | todo | | |
| FD-68 | Website editor with AI rewrite | todo | | |
| FD-69 | Online booking (10-minute hold, reply YES), forms, embed, live-chat triggers | todo | | |
| FD-70 | Mock review platforms; reputation feed with drafted replies | todo | | |
| FD-71 | Review requests (no gating) and platforms | todo | | |
| FD-72 | Campaigns: SMS view and live chat | todo | | |
| FD-73 | Mock ads; paid ads, speed-to-lead and attribution | todo | | |
| FD-74 | Mock visibility; SEO·GEO·AEO·AIO | todo | | |
| FD-75 | Content library, generation and approval | todo | | |
| FD-76 | Content calendar and automations | todo | | |
| FD-77 | Mock social; connected accounts; comments and DMs to the inbox | todo | | |
| FD-78 | Demo history generator | todo | | |
| FD-79 | Reports: live operations | todo | | |
| FD-80 | Reports: roadmap KPIs | todo | | |
| FD-81 | Setup checklist | todo | | |
| FD-82 | Help centre | todo | | |
| FD-83 | Integrations screen; LLM keys in the store | todo | | |
| FD-84 | Deferred items: model comparison, lifecycle map, survey, hand-logged calls | todo | | |
| FD-85 | Mobile polish: bottom bar, sheets, More, quick actions | todo | | |
| FD-86 | Dark-mode audit and visual QA | todo | | |
| FD-87 | Demo reset | todo | | |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | todo | | |
| FD-89 | Final whole-branch security review | todo | | |

## Needs you
- [ ] 2026-11-10 · A new GitHub repository for this product, then point `origin` at it (recommended: a private
  `Rezasz/medical-revops-dental`). Until then nothing is pushed.
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key for the live Demo 1 run (FD-36's manual step): DeepInfra, which the plan uses until FD-83
  (`LLM_PROVIDER=deepinfra`, `LLM_MODEL=google/gemini-3.1-flash-lite`). Copy it and say "key in clipboard"; I pipe it
  into the local `.env` with pbpaste, never into a committed file. All tests use a scripted model, so the build does
  not wait on it.

## Decisions
- Earlier decisions (spec phase, plan, FD-5 and FD-53 rounds, the FD-31–FD-36, M3b, M4a and M4b contracts, FD-28's review) are in
  `docs/handoff-archive.md`, newest move first.
- 2026-11-10 08:25 · Vitest keeps compiled test files in `node_modules/.vitest-cache`, keyed by the file's own content:
  a template dynamic import over a folder is globbed at compile time, so a file added later is "unknown" until the
  test file changes. Folder-scanning tests import by file URL at run time (`75fea26`); new ones must too.
- Mocks, for the M5 contracts (FD-63's simulator work): cap a simulated SMS at 1,600 characters; the app's webhook
  stores what it is sent (FD-15 review m7).
- FD-23 re-review (`.agents/FD-23/rereview.md`): n1 the `delivery IS NULL` branch in the staff-reply query is dead
  (`conversations/promises.ts:216`; migration 010's CHECK makes outbound delivery NOT NULL); n2 no rollback test for
  `setDelivery`'s recompute (`conversations/core.ts:359`). `last_outbound_at` after `sent` → `failed` is FD-16's n4.
- FD-90 re-review m5: no test that the Team page passes `self` from the session (`web/src/features/staff/index.tsx:102`);
  add a StaffPage render test. For FD-89: a password void leaves existing sessions open (predates FD-90), and the
  post-compare write in `auth/passwords.ts:131` is a deferred transaction (busy is possible across processes; one today).
- FD-23 review m6: `deleteTeam` lives in `routes/teams.ts`; move it to `conversations/teams.ts` when a task next owns
  that file. Older routes echo zod issue messages, request keys included, in 400 bodies (`routes/integrations.ts`'s
  names-only form is the pattern): FD-89 sweeps them.
- FD-12 re-review 2 minors (`.agents/FD-12/rereview2.md`), for FD-89's contract (no task before it edits
  `server/src/connectors/client.ts`):
  1. No test that a tools/list page flooding past 2 MB fails `blocked` within 2 s (`client.ts:306`, the listing's
     `calls.run`).
  2. No test that a lost session is dropped and the next call reconnects (`client.ts:285`).
  3. Each refusal raised by the fetch itself (a 302, a declared size over 2 MB, no headers within 20 s) leaks one SDK
     response handler, about 12 KB, until reload (`client.ts:284`). Fix: abort the call's scope when `unsafeOf(err)`
     is set.
  4. A connect whose SSE answer floods reports `timeout` after 10 s, not `blocked`.
  The reviewer's two missed plants are in `rereview2/rereviewer2.plants.json`.
- Accepted follow-ups that need no action (FD-7, FD-91), and the web clock note now in FD-58's plan note, moved to `docs/handoff-archive.md` (2026-11-10 12:43).
- FD-90 review Q3: the Team page shows no password state (none, temporary, set, locked, void), and its key (PIN) and
  lock (password) buttons look alike. A later Team page task shows the state and labels the buttons.
- Deploy (FD-90 review, unverified): production trusts one proxy hop, so the app port must be reachable only through
  Traefik; check the host's port bindings at deploy. Run one app process per database file: FD-18's sync lock is
  in-process.
- FD-6 review Q1: pushes addressed to "admin" reach only the owner's devices, not staff admins' (fails closed;
  only the leads core sends them, and it retires at FD-92). Any later admin push must address staff admins too.
- FD-17 re-review minor 1 (`.agents/FD-17/rereview.md`): the simulator keeps the previous patient's email subject
  after you pick another patient (`server/src/mocks/sim/page.ts` `choose()` never clears it); clear it on pick.
- Each later task that adds a `recordAudit` call site: its review checks that no request value reaches a detail
  value or target id (FD-5 re-review minor 3: phone numbers written with separators pass the digit-run refusal).
- FD-53 re-review minors (`.agents/FD-53/rereview.md`): (A) for a date of service on 29 February the D0330 window
  starts a day late (`addYears` rolls to 1 March; clamp to the 28th); (B) no D0330 exists in the Dentrix seed, so the
  25-patient comparison never exercises the rolling window, which only the hand-placed over-limit test pins.
- Deploy and README: the mocks process refuses to boot unless every module secret is set (at least 32 characters):
  `MOCK_DENTRIX_TOKEN`, the messaging secrets, `MOCK_ELIGIBILITY_TOKEN`, `MOCK_PAYER_PORTAL_TOKEN`,
  `MOCK_REFERRAL_NETWORK_TOKEN`, `MOCKS_SIMULATOR_TOKEN` (FD-17 review). The README rewrite lists them.
- Before any real install: a global budget for failed-sign-in audit entries (FD-5 review Q2: one IP can add 14,400
  rows a day). For FD-89 or deploy hardening.
- `messaging/module.ts` keeps its own `SimulateSms`/`SimulateEmail` picks, now also in `sms.ts`/`email.ts` (FD-17);
  FD-53's three contract files repeat a 4-line `tool()` factory and a hash helper; `mocks/sim/routes.ts` repeats
  `refuse` from `messaging/outbox.ts` (FD-17 review minor 5). One small cleanup later.
- FD-13 review minors (`.agents/FD-13/review.md`): (1) no test for a reset during a delivery attempt
  (`mocks/messaging/outbox.ts:150`, the `event_id` check; plant P2 survived; correct today, probes P10/P10b);
  (2) no test for an app endpoint that never answers (`outbox.ts:138`, the 5 s attempt timeout; plant P3 survived;
  correct today, probe P9) — make the timeout configurable in `createMessagingModule`; (4) a timestamp header with
  leading zeros verifies (`mockProvider.ts:79-84`; not forgeable; reject `^0\d`); (5) every poll reads the whole
  outbox, nothing prunes it, and each SMS adds 8 change-log rows that `list_changes` re-reads from 0
  (`outbox.ts:87,122`, `dentrix/read.ts:275`; performance only).
- FD-91 re-review minors (`.agents/FD-91/rereview.md`): (1) a recall visit is dropped when the hygiene chair is full
  (`generate.ts:831`; 2 gaps in 24 datasets, seed 1 / 2027-03-01; fix: widen the drift to 14 − |jitter|); (2)
  treatment visits before the patient's record (`generate.ts:803`, 19 in 24 datasets); (4) a treatment item with no
  visit when its only allowed day is closed (seed 5 / 2027-03-01 `ti_047_1`); (5) an established patient with a
  cancelled window new-patient exam keeps treatment history (seed 77 `pat_0287`).
- FD-3 re-review minors: the wall-clock scan misses `globalThis.Date.now()` and reads after a `//` inside a string
  (`server/src/lib/clock.test.ts:18-31`; blank string literals before stripping comments); `anyPhone` turns 9 or 11+
  bare digits into foreign numbers (`server/src/lib/phone.ts:45`, reaches only `ADMIN_MOBILE`; null unless `+`/`00`);
  the agents `created_at` test was never seen red on its own assertion.
- README `ADMIN_MOBILE` row still gives UAE examples (`050…`, `00971…`); `050…` no longer parses under the US rule (FD-3
  fix report). Fix with the other UAE leftovers.
- UAE leftovers in tests and seeds (FD-3 review): `server/test/helpers.ts:60-61,162,178,233` (+971 numbers, Budget
  (AED)), `wa/sender.test.ts`, `routes/agents.test.ts`, `routes/auth.test.ts`, `tests/smoke/flow.test.ts:33,57,96`,
  `env.test.ts:64`, `web/src/lib/api.test.ts:12`, `web/src/lib/format.test.ts:6` ("Dubai Hills"); `routes/leads.ts:139`
  strips a leading 0 when searching phones (UAE rule; leads retire in FD-22). FD-6 and FD-22 replace most; FD-89 sweeps.
- FD-4: the drawer-close and theme-storage hooks (`web/src/app/Shell.tsx:56-58`, `web/src/app/theme.ts:57-69`) have no
  automated test (web tests run in node; deleting either effect leaves 102/102 green) — add a Playwright case where
  the e2e harness lands (FD-85/FD-86). The composer's `env(safe-area-inset-bottom)` term is unobserved on a device.
- Server-side 'Lead Desk' strings (FD-4 review): `server/src/routes/push.ts:44`, `server/src/auth/pins.ts:34`,
  `server/src/ai/playbooks.ts:14`, `server/src/wa/baileys.ts:22` — the task that next rewrites each file renames it;
  FD-89 sweeps what is left.
- FD-2 union merge: two branches editing or deleting the same list line keep both sides silently. Duplicates
  are caught for `API_ROUTES`, `ROUTE_MODULES` and the barrel's four lists; a doubled `import type { … }` barrel line
  is not (`contracts.test.ts:55` matches only `import { `). Eyeball the barrel and registry diff at each merge.
- 2026-11-10 · FD-1 review minors (dead code and stale comments, no behaviour): Baileys `readOnly` path
  (`wa/socket.ts:27-29`, `wa/baileys.ts:18,48,55-70`, `wa/fake-socket.ts`) and agent-privacy branches
  (`wa/baileys.ts:129-130,175-176,192`); `wa/sessions.ts:49` `authDir(_owner)`; `wa/sessions.ts:271-275` dead
  try/catch; `db/leads.ts:51` unused `insertLeadEvent` export; `routes/leads.ts:11` unused `LeadStatus` import;
  `contracts.ts:42,139,359,439` portal/observer comments; three blank lines at `web/src/features/settings/index.tsx:210`.
  Fold into FD-22 (it retires the old WhatsApp flow) or a small cleanup task. Demo leads still count in Reports with no way to
  remove them (`reports/queries.ts:36`) — FD-22 retires the flag.
- 2026-11-10 · FD-1: `docs/spec.md` and `docs/playbook-gpt.md` are Prima-era documents that still describe Bitrix and
  the portals — archive them in the final README/HANDOFF rewrite.
- 2026-11-10 · FD-8 review minor 4: the mock's birth dates are anchored to 2026-11-10, so moving the demo date
  backwards makes the youngest patients younger than 4. Matters only if a demo moves time backwards. Same root
  (re-review minor 1): `created_at` ignores `today`, so with `today` before 2025-12-11 some documents predate their
  patient (`server/src/mocks/dentrix/generate.ts` documents draw). Fix both by anchoring to `today`.
- Before a live Dentrix: PMS ids with a run of 7+ digits are refused as audit targets (a 500 on every view;
  FD-19 review); connector ids need their own audit-target check.
- 2026-11-10 16:30 · FD-16 follow-ups (`.agents/FD-16/review.md`): FD-30's contract needs a path for opt-out intent
  inside a sentence; FD-24 reconciles reserved sends left `pending`; the send window uses real time before any real mode.
- FD-19 review follow-ups: two PATCHes to one patient at once; folding ø/æ/ß/ł in the store and the query (needs a
  re-sync).
- 2026-11-10 17:06 · FD-16 re-review D, for FD-44's dispatch: when `outreach_batch_caps` is unreadable, `GET /api/gate`
  shows `batch_caps: {}` while the gate holds every workflow at 0; FD-44's caps view must show what the gate enforces.
- 2026-11-10 17:18 · FD-19 re-review minors (`.agents/FD-19/rereview.md`): a POST retried with the same `Idempotency-Key`
  after a 502 writes a second `patient.create` row for one Dentrix patient (skip when one exists for the target; next
  task that owns `routes/patients.ts`, else FD-89); m4 matches phone-like tokens by digits, so `+1` alone now matches as `1`.
- 2026-11-10 17:25 · FD-16 re-review 2 m1 (`.agents/FD-16/rereview2.md`): the 256-character guard misses STOP padded with more
  than 252 characters in its paragraph (NBSPs, a dash rule). Fix: trim the ends with a linear code-point scan, then drop
  the bound; one test per shape. FD-22 does not touch it (the handler reads SMS and email only, as the spec says), so
  it is filed as FD-96 (SEC, after FD-16).
- 2026-11-10 17:54 · FD-95 review minors (`.agents/FD-95/review.md`): the edge hold leaves `recall_due` short of the
  interval (realism only); the command beside `BEFORE_FD95` needs its ids filled in; `=buildHistory` lacks a space.
- 2026-11-10 17:54 · FD-20: the web sends no `Idempotency-Key` on patient edit and add (`lib/api.ts` has no header option).
- 2026-11-10 17:56 · For FD-92: remove `handover/index.ts` and `ai/engine.ts` from `gate/scan.test.ts`'s `sendToNumber`
  allowed list when the leads core goes. For FD-30: the trigger fires for media with no text; the runner must not
  answer a bare placeholder.
