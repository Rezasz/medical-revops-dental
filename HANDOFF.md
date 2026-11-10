---
status: active
phase: FD · M0 Foundation → M1 Data and connectors
next: FD-12 SEC fix 1 · FD-90 SEC re-review · FD-23 fix 1 · M4b contracts drafting
tests: main · server 1003 passed | 3 todo · web 113/113 · smoke 2/2 (2026-11-10 12:36, quick gate after FD-14; last full gate 11:51 after FD-6)
updated: 2026-11-10 13:05 +04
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
- FD-12 · Connector registry, role contracts, contract check, URL safety (SEC) — implementer `ae540efcca022fcd4` done
  12:27 (3 commits to `f145f65`). SEC review `a946739d5c42b2b5e` 12:55: CHANGES REQUIRED (B1 the pinned lookup calls
  back synchronously, so an unroutable address crashes the process; M2 a blank `SEED_CONNECTORS` refuses boot;
  m1–m7; plants 52/52, reviewer's 0/2), decision at the end of `review.md`. Fix 1 (general-purpose opus high, same
  worktree) id `af6d08773752ad70a`, dispatched 12:56 → `fix1-report.md`. README's MCP lines are mine at merge.
- FD-23 · Reply-time promises in business minutes; teams and labels API (std) — `implementer` `a6727f559dce44d9b` done
  12:54: 2 commits to `5b7d6c2` (base `6c7886c`), gate green (server 1032 passed | 3 todo, web 113, smoke 2). Q1 decided:
  a blocked or failed reply is not a staff reply (note in `report.md`). Review `aefa8fbc474b90d49` 13:04: CHANGES REQUIRED (M1 the Q1 decision not built; m1–m6; plants 3/3), decision
  at the end of `review.md`. Fix 1 (`implementer`, same worktree) dispatching 13:05 → `fix1-report.md` (FD-14 merged). Touches `core.ts`, `contracts/audit.ts`,
  `services.ts` and `main.ts`, which FD-12 and FD-90 also touch: resolve at merge.
- FD-90 · Staff password sign-in and team management (SEC) — implementer `ac352bc085bf0b807` done 12:13: 3 commits to
  `f1d5789`, gate green (server 983 passed | 3 todo, web 113, smoke 2), report `.agents/FD-90/report.md` (239,072 tokens,
  91 tool uses, 15.8 min). SEC review `a5e874ed990899aa8` 12:32: CHANGES REQUIRED (B1 the must-change
  hold bypassed by `/%61pi/…`; M1 the change route guesses outside the lockout; M2 the origin hook bypassed the same
  way, predating FD-90; m1–m4; reviewer plants 0/2), decision at the end of `review.md`. Fix 1 `af9db1eac926c231a` done 12:53: 5 commits to
  `178c2ab`, all 7 items red first, gate green (server 993 passed | 3 todo, web 115, smoke 2), plants passwords 19.
  SEC re-review (general-purpose opus high) id `aa8e37940539e0a94`, dispatched 12:54 → `rereview.md`. README sign-in lines and the spec's accepted disclosure
  are mine at merge.
  FD-12 and FD-90 each add one line to `contracts/audit.ts` and `web/src/features/audit/labels.ts`: keep both at
  merge. New routes go in `server/test/access.ts` (FD-90: staff login PUBLIC, password change STAFF_MEMBER_ONLY,
  temporary password ADMIN_ONLY).
- M4 contracts. M4a (FD-93, FD-44–FD-50, FD-61) is in the plan, with amendments to FD-16, FD-30 and FD-33
  (decision above). M4b (FD-51, FD-52, FD-54–FD-60, FD-62) goes to the consultant (general-purpose opus xhigh,
  no git, no tracked files) id `a502e93d214ff57b0`, dispatched 12:43. Its drafts go to `.agents/FD-N/contract-draft.md`, and its calls to
  `.agents/M4b-contracts/decisions.md`.
- Merged (merge notes: `docs/handoff-archive.md`, the merge commits and `.agents/FD-N/merge-gate.log`): FD-8, FD-1,
  FD-2, FD-4, FD-3, FD-7, FD-9, FD-91, FD-13 (`1227e0d`), FD-27 (`585437d`), FD-10 (`487c1dc`), FD-53 (`4e98d4e`), FD-17 (`009fe87`), FD-5 (`b8f14f6`), FD-11 (`816bf8d`), FD-6 (`b2d8763`), FD-14 (`5751261`). Last full gate:
  `b2d8763` green 11:51 (`.agents/FD-6/full-gate.log`; `816bf8d` green 11:48). Merges since then: 1 (FD-14, quick gate
  green 12:36).
Uncommitted: HANDOFF.md (this note).

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `~/Developer/dental-gate` after every SEC merge and every 3–4 merges (last: see Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents (re-read each contract's file map against main
   first): FD-6 and FD-11 after FD-5; FD-90 and FD-14 after FD-6; FD-12 after FD-9 + FD-11; FD-17 after FD-10 +
   FD-13; FD-28 after FD-12; FD-15 after FD-11, FD-12, FD-13, FD-14; FD-18 after FD-10, FD-12, FD-91; then FD-16,
   FD-19–FD-26, FD-92 and on by their dependencies.
5. Contracts in the plan: FD-1–FD-43, FD-53, FD-90, FD-91, FD-92, FD-94. Next to write, in dispatch order: FD-93, then
   M4 (FD-44 onward). M3b dispatch order (consultant): FD-37, FD-38, FD-41, FD-42 and FD-93 together, then FD-39, FD-40,
   FD-43; FD-94 after FD-41; FD-42 may go as soon as FD-34 merges.
6. Progress article https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW — published 08:00 (snapshot 07:59, FD-4 merged).
   Data script and page in `.agents/article/` (`python3 -I .agents/article/progress-data.py <out-dir> --print`; update
   its BRANCHES / MERGED_CODE first). To refresh: upload the 8 JSON files as assets, `set` each `datasets/<id>` with the
   new `/_blob/<id>` url and `if_version`, delete the old assets. Refresh only when the user asks.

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
| FD-90 | Staff password sign-in and team management | review | 2026-11-10 11:55 | |
| FD-91 | Mock Dentrix visit history before the window | done | 2026-11-10 08:46 | 2026-11-10 09:30 |
| FD-7 | Mocks process skeleton and in-process harness | done | 2026-11-10 08:27 | 2026-11-10 09:03 |
| FD-8 | PMS entity contract and mock Dentrix dataset generator (pure) | done | 2026-11-10 06:34 | 2026-11-10 07:09 |
| FD-9 | PMS tool contract and mock Dentrix read tools | done | 2026-11-10 09:04 | 2026-11-10 09:30 |
| FD-10 | Mock Dentrix write tools and change log | done | 2026-11-10 09:30 | 2026-11-10 10:07 |
| FD-11 | Encrypted integrations store | done | 2026-11-10 10:56 | 2026-11-10 11:47 |
| FD-12 | Connector registry, role contracts, contract check, URL safety | fix | 2026-11-10 11:55 | |
| FD-13 | Mock SMS and email providers | done | 2026-11-10 09:16 | 2026-11-10 09:54 |
| FD-14 | Conversation core (patient and operations kinds), teams, labels | done | 2026-11-10 11:55 | 2026-11-10 12:38 |
| FD-15 | Channel abstraction and signed inbound webhooks | todo | | |
| FD-16 | Send gate: kill switch, window, caps, opt-outs, demo allowlist | todo | | |
| FD-17 | Patient simulator and Dentrix appointment book (mocks pages) | done | 2026-11-10 10:08 | 2026-11-10 10:51 |
| FD-18 | CRM sync from Dentrix | todo | | |
| FD-19 | Patients API with view audit | todo | | |
| FD-20 | Patients list, filters, record panel | todo | | |
| FD-21 | Patient page (thin) | todo | | |
| FD-22 | Retire the leads core; WhatsApp into conversations; fictional-mode inbound drop | todo | | |
| FD-23 | Reply-time promises in business minutes; teams and labels API | fix | 2026-11-10 12:38 |  |
| FD-24 | Inbox API | todo | | |
| FD-25 | Inbox web: list and thread | todo | | |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | todo | | |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | done | 2026-11-10 06:34 | 2026-11-10 09:56 |
| FD-28 | Scheduling rules and slot finder | todo | | |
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
- Earlier decisions (spec phase, plan, FD-5 and FD-53 rounds, the FD-31–FD-36 contracts) are in
  `docs/handoff-archive.md`, newest move first.
- 2026-11-10 08:25 · Vitest keeps compiled test files in `node_modules/.vitest-cache`, keyed by the file's own content:
  a template dynamic import over a folder is globbed at compile time, so a file added later is "unknown" until the
  test file changes. Folder-scanning tests import by file URL at run time (`75fea26`); new ones must too.
- 2026-11-10 11:41 · M3b contracts (the consultant's calls, accepted; `.agents/M3b-contracts/decisions.md`): every
  Assistant write is admin-only (scenario steps decide Dentrix writes); a suite run proves only the setup fingerprint it
  ran on; a language switches on only when the code checks cover it and every suite tagged with it (≥ 5 cases, one
  emergency, one money) passed on the current setup; knowledge on SQLite FTS5 (checked in the bundled build), no URL
  fetching; routing is a read-only board (a rules engine is deferred); macros never send. FD-41 splits off FD-94
  (macros, migration 021); new SEC task FD-93 takes the FD-27 lexicon carry-overs. Migrations 019 FD-42, 020 FD-39.
  Amendments A1–A9 to FD-30, FD-34, FD-92 and the notes, A5 included: the after-hours greeting is sent while closed.
- 2026-11-10 12:43 · M4a contracts (the consultant's calls, accepted; `.agents/M4a-contracts/decisions.md`). Its eight open
  questions were taken as recommended:
  - FD-44 stays one task, and is split into FD-95 (routes, preview, live counts) if its context passes about 150K.
  - Three more outreach priorities, in this order after waitlist_offer: speed_to_lead, treatment, recall, no_show,
    balance, reactivation, review.
  - STOP is in every template.
  - Seeds are on at boot under the Atlantic profile; only the mocks receive.
  - Play the night keeps the 3-item story.
  - `create_payment_link` joins the PMS contract, as the mock "Dentrix Pay".
  - Staff may pause or stop one patient's run.
  - A workflow resolves the thread it created once the gate answers, unless the patient wrote since. This is the
    orchestrator's tightening of C10.
  A3 was taken: FD-33 seeds `missed_visit` (nineteen scenarios), so FD-61 no longer touches `services.ts`. Migrations:
  022 for FD-44, 023 for FD-49.

## Follow-ups
- FD-23 review m6: `deleteTeam` lives in `routes/teams.ts`; move it to `conversations/teams.ts` when a task next owns
  that file. Older routes echo zod issue messages, request keys included, in 400 bodies (`routes/integrations.ts`'s
  names-only form is the pattern): FD-89 sweeps them.
- FD-12 review m7c: the MCP SDK's GET event stream reopens every 20 s under the safe fetch's request limit; harmless
  against the mocks (405). Revisit when a real MCP server is connected.
- Accepted follow-ups that need no action (FD-7, FD-91), and the web clock note now in FD-58's plan note, moved to `docs/handoff-archive.md` (2026-11-10 12:43).
- FD-90 review Q3: the Team page shows no password state (none, temporary, set, locked, void), and its key (PIN) and
  lock (password) buttons look alike. A later Team page task shows the state and labels the buttons.
- Deploy (FD-90 review, unverified): production trusts one proxy hop, so the app port must be reachable only through
  Traefik; check the host's port bindings at deploy.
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
  Fold into FD-15 (channels touch `wa/`) or a small cleanup task. Demo leads still count in Reports with no way to
  remove them (`reports/queries.ts:36`) — FD-22 retires the flag.
- 2026-11-10 · FD-1: `docs/spec.md` and `docs/playbook-gpt.md` are Prima-era documents that still describe Bitrix and
  the portals — archive them in the final README/HANDOFF rewrite.
- 2026-11-10 · FD-8 review minor 4: the mock's birth dates are anchored to 2026-11-10, so moving the demo date
  backwards makes the youngest patients younger than 4. Matters only if a demo moves time backwards. Same root
  (re-review minor 1): `created_at` ignores `today`, so with `today` before 2025-12-11 some documents predate their
  patient (`server/src/mocks/dentrix/generate.ts` documents draw). Fix both by anchoring to `today`.
