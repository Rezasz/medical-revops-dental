---
status: active
phase: FD · M0 Foundation
next: FD-5 (SEC) and FD-53 fixes, FD-17 review · contracts FD-35 onward
tests: main · server 846 passed | 3 todo · web 104/104 · smoke 2/2 (2026-11-10 10:07, quick gate after FD-10)
updated: 2026-11-10 10:39 +04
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
- FD-17 · Patient simulator and Dentrix appointment book — `implementer` id `a4a28ef41aeffb6ae` from `487c1dc`;
  handed back 10:26 (`.agents/FD-17/report.md`: 3 commits to `ff31998`, gate green). Review 10:38 CHANGES REQUIRED (`.agents/FD-17/review.md`: M1 the hidden
  party box shows and is ignored; minors; trial merge clean; plants 3/3). Fix round 1 of 1 by a fresh `implementer`
  id `a55608bb8e9582b37`, dispatched 10:39 (progress `.agents/FD-17/fix1-progress.md`; report → `.agents/FD-17/fix1-report.md`).
- FD-5 · Audit log (SEC) — worktree `agent-a1f40aa4c3e1717ff`, tip `d3b18fe`. Review 10:24 CHANGES REQUIRED
  (`.agents/FD-5/review.md`: M1 REPLACE rewrites an entry; m1–m4; decision at its end). Fix round 1 of 2 (`ad6462adb096fca9b`)
  handed back 10:35: `4e53a6b`, `b787918`, gate green, 16 plants unrun (`.agents/FD-5/fix1-report.md`). SEC re-review
  (general-purpose opus high, all 16 plants in `~/Developer/fd5-plants2`) id `a08f523babcff7fb8`, dispatched 10:36 → `.agents/FD-5/rereview.md`.
- FD-53 · Mock eligibility, payer portals and referral network — worktree `agent-a132d77b9a781c03c`, tip `13264a7`.
  Review 10:25 CHANGES REQUIRED (`.agents/FD-53/review.md`: M1 D0330 window, minors 1–6; trial merge clean; decision
  at its end). Fix round 1 of 1 (`a2d755f8eb94de4fd`) handed back 10:33: `35eb834`, gate green
  (`.agents/FD-53/fix1-report.md`). Narrow re-review (`reviewer`) id `a47f182a54b7c4004`, dispatched 10:34 → `.agents/FD-53/rereview.md`.
- Merged (merge notes: `docs/handoff-archive.md`, the merge commits and `.agents/FD-N/merge-gate.log`): FD-8, FD-1,
  FD-2, FD-4, FD-3, FD-7, FD-9, FD-91, FD-13 (`1227e0d`), FD-27 (`585437d`), FD-10 (`487c1dc`). Last full gate:
  `585437d` green 09:57 (`.agents/FD-27/full-gate.log`). Merges since the last full gate: 1.
Uncommitted: HANDOFF.md (this note).

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `~/Developer/dental-gate` after every SEC merge and every 3–4 merges (last: `585437d`, FD-27).
4. Dispatch as dependencies merge, at most 3 build-running agents (re-read each contract's file map against main
   first): FD-6 and FD-11 after FD-5; FD-90 and FD-14 after FD-6; FD-12 after FD-9 + FD-11; FD-17 after FD-10 +
   FD-13; FD-28 after FD-12; FD-15 after FD-11, FD-12, FD-13, FD-14; FD-18 after FD-10, FD-12, FD-91; then FD-16,
   FD-19–FD-26, FD-92 and on by their dependencies.
5. Contracts in the plan: FD-1–FD-34, FD-53, FD-90, FD-91, FD-92. Next to write, in dispatch order: FD-35 onward.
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
| FD-5 | Audit log | review | 2026-11-10 09:58 | |
| FD-6 | Staff, roles, break-glass owner, Atlantic staff seed | todo | | |
| FD-90 | Staff password sign-in and team management | todo | | |
| FD-91 | Mock Dentrix visit history before the window | done | 2026-11-10 08:46 | 2026-11-10 09:30 |
| FD-7 | Mocks process skeleton and in-process harness | done | 2026-11-10 08:27 | 2026-11-10 09:03 |
| FD-8 | PMS entity contract and mock Dentrix dataset generator (pure) | done | 2026-11-10 06:34 | 2026-11-10 07:09 |
| FD-9 | PMS tool contract and mock Dentrix read tools | done | 2026-11-10 09:04 | 2026-11-10 09:30 |
| FD-10 | Mock Dentrix write tools and change log | done | 2026-11-10 09:30 | 2026-11-10 10:07 |
| FD-11 | Encrypted integrations store | todo | | |
| FD-12 | Connector registry, role contracts, contract check, URL safety | todo | | |
| FD-13 | Mock SMS and email providers | done | 2026-11-10 09:16 | 2026-11-10 09:54 |
| FD-14 | Conversation core (patient and operations kinds), teams, labels | todo | | |
| FD-15 | Channel abstraction and signed inbound webhooks | todo | | |
| FD-16 | Send gate: kill switch, window, caps, opt-outs, demo allowlist | todo | | |
| FD-17 | Patient simulator and Dentrix appointment book (mocks pages) | fix | 2026-11-10 10:08 | |
| FD-18 | CRM sync from Dentrix | todo | | |
| FD-19 | Patients API with view audit | todo | | |
| FD-20 | Patients list, filters, record panel | todo | | |
| FD-21 | Patient page (thin) | todo | | |
| FD-22 | Retire the leads core; WhatsApp into conversations; fictional-mode inbound drop | todo | | |
| FD-23 | Reply-time promises in business minutes; teams and labels API | todo | | |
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
| FD-41 | Teams, labels, macros, routing rules and promise settings | todo | | |
| FD-42 | Test cases and suites | todo | | |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | todo | | |
| FD-45 | Workflows pages with live diagrams | todo | | |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | todo | | |
| FD-47 | Recall workflow (call steps fall back to SMS) | todo | | |
| FD-48 | Play the night | todo | | |
| FD-49 | Treatment follow-up with reasons | todo | | |
| FD-50 | Balance reminders | todo | | |
| FD-51 | Report engine and the morning huddle | todo | | |
| FD-52 | Treatment list, AR aging and weekly summary | todo | | |
| FD-53 | Mock eligibility, payer portals and referral network | review | 2026-11-10 09:58 | |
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
- [ ] 2026-11-10 · An LLM key (DeepInfra or OpenAI) entered in Settings → Integrations once that screen exists, to see
  the assistant live. All tests use a scripted model, so the build does not wait on it.

## Decisions
- 2026-11-10 05:19–06:12 · Spec-phase decisions (user and consultant): the pivot to a dental product, Atlantic
  alone, the CRM synced from Dentrix, channels, build order and autonomous mode, the design-handoff scope, the
  consultant's design verdict (binding MUST changes) and builder-check answers. They are in the spec (§9, §11,
  §11.1); full text moved to `docs/handoff-archive.md` (2026-11-10 08:09).
- 2026-11-10 06:32 · Plan (my calls): 89 tasks FD-1…FD-89 with a risk class each. The weekly block template lives in
  mock Dentrix (PMS tool `list_schedule_blocks`; emergency blocks carry `hold_until`, seeded 13:00) — the app keeps
  appointment-type rules (spec §6.7 updated). The practice is open Mon–Fri, matching the Mon–Fri huddle. FD-1 removes
  only the real-estate integrations; lead sources and the leads core stay until FD-22 retires them. The
  planted-defect runner is part of the server build (`node server/dist/devtools/run-plants.js`), so it is
  type-checked.

- 2026-11-10 08:25 · Vitest keeps compiled test files in `node_modules/.vitest-cache`, keyed by the file's own content:
  a template dynamic import over a folder is globbed at compile time, so a file added later is "unknown" until the
  test file changes. Folder-scanning tests import by file URL at run time (`75fea26`); new ones must too.

- 2026-11-10 10:11 · FD-31 contract (my calls): a YES or NO to a waitlist offer is read in code through a new FD-30 seam, reply
  responders, never by the model; FD-16's opt-in keywords (YES among them) act only on an opted-out address, or every
  "Reply YES" would be swallowed. No unsolicited "it's taken" text, since each candidate already had the day's one
  proactive message; they hear it if they reply. Under the draft policy, the turn's writes are kept with the draft and
  run when staff approve it (FD-30), so a records request is actually made; approval stands in for the 30-minute
  identity window. Fills run only while the `cancellation_fill` scenario is auto. FD-31 now depends on FD-30 and takes
  migration 016 (next free: 017).

- 2026-11-10 10:15 · FD-5's questions go to its SEC reviewer: phone-shaped all-digit values (7+ digits) in audit details,
  growth from unauthenticated failed sign-ins (10 a minute per IP), and the `+971` / `example.test` test helpers
  (Prima's, a later cleanup). FD-53 (my call): D0330 counts in a rolling 3-year window ending on the date of service,
  and `next_eligible_on` is the oldest counted service plus 3 years, as a payer would say it; the fixed calendar
  blocks it built (2026's pano eligible again 2028-01-01) would read wrong to an office manager. D0274 stays one per
  calendar year. Its duplicated `tool()` factory and hash helper wait for a later cleanup.

- 2026-11-10 10:22 · FD-32 contract (my calls): the money handoff offers the next two Billing callback times through a new
  FD-30 seam (handoff offers) and reads the pick through a reply responder; while the assistant is paused, reply
  responders still run (nothing else does), so a patient can answer an offer we made; FD-31 skips a candidate whose
  conversation has the assistant off. Booking sets the callback promise on the item and on the patient's conversation
  so the handoff's 15-minute promise does not breach while the call waits. Lead time 30 minutes; one call per
  15-minute slot by default. FD-32 depends on FD-30 and takes migration 017 (next free: 018).

- 2026-11-10 10:27 · FD-5 and FD-53 fix rounds (decisions at the end of each `review.md`): FD-5 takes M1, m1–m4 and a
  `/\d{7,}/` refusal for string audit values; FD-53 takes M1 and minors 1–6 (cheap now, and FD-54–FD-56 show them).

- 2026-11-10 10:31 · FD-33 contract (my calls): the Atlantic setup is seeded once at boot and never over an admin's edit
  (insert when absent; FD-87's demo reset re-runs it); FD-30's default assistant is neutral (human name `Dana`), so
  real names stay in the install seed. Billing callback hours Mon–Fri 09:00–12:00 and 13:00–16:00; Erika sits in
  Clinical, Benita leads Front Office and Billing; Emergency or broken tooth routes to Clinical, high priority.

- 2026-11-10 10:39 · FD-34 contract (my calls): the Playground runs turns through a new FD-30 entry point, `runDry`, on a
  subject the playground holds (its own sessions, messages and turns; conversation id = −session id), so a test
  conversation can never reach the inbox, a sweep or a send; real conversations never run dry, and `assistant_turns`
  loses `dry_run`. Playing a chosen patient is pre-linked and verified on every channel; a new number is unknown.
  A pause carries across the session as in a real conversation. Scenarios gain `openers` (FD-30, seeded by FD-33),
  and the classifier returns a one-line `reason` for the trace. FD-34 takes migration 018 (next free: 019).

## Follow-ups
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
- FD-91 (`.agents/FD-91/fix1-report.md` Q2): history visits dated before their patient existed have
  `created_at` clamped to the patient's but `updated_at` at the visit day, so `updated_at` < `created_at` on 0–22
  first visits a dataset (accepted; nothing reads history stamps).
- FD-91 (`.agents/FD-91/review.md` minors 5–8): the history test's 30-day make-up branch is a catch-all, never
  exercised (chain gaps ≥ 76 days); cancelled history visits stamp `updated_at` at the visit day 23:00 (accepted);
  the window can book a no-show or cancelled hygiene visit within 30 days of a history anchor (FD-8, accepted);
  history never touches a patient's `updated_at`, so nothing may infer visits from it.
- FD-7 (`.agents/FD-7/review.md` minor 3, decided): an MCP tool whose output is an array gets no `structuredContent`;
  every PMS tool returns an object (FD-9's contract), so nothing hits it today.
- FD-7 (`.agents/FD-7/rereview.md` minor 1): a batch with two calls sharing one id, one with non-object arguments,
  answers once with `invalid_args` and the other call never runs (invalid JSON-RPC anyway; logging only).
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
- Web `practiceToday()` uses the browser clock, so the demo offset doesn't reach the web — FD-58 (demo time controls).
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
