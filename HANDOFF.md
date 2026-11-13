---
status: active
phase: FD · M5/M7: FD-139 merged (2bff326, gate 88); FD-140, FD-73 Part 3, FD-78 Part 2 and FD-141 build; FD-137 in review
next: FD-137's verdict; the hand-backs of FD-140, FD-73 Part 3, FD-78 Part 2 and FD-141; PM consult 54's close
tests: server 2867 | 3 todo · tests 20 · web 790 (full gate 88, 2026-11-13 19:42)
updated: 2026-11-13 19:45 +04
---

# Medical RevOps (dental) — HANDOFF

Medical RevOps, an AI front desk for dental practices rebuilt from Lead Desk (Prima); the first install is Atlantic
Dental, on fictional patients, with every external system mocked (`CLAUDE.md`). Design:
`docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md` (the task index; each contract is written into it before
its dispatch). Prima's own HANDOFF and archive: `docs/archive/prima/`.

**`origin` is this product's own private repository, `Rezasz/medical-revops-dental` (2026-11-10 23:49). Prima's
`Rezasz/prima-lead-desk` is the remote `prima`, with its push URL disabled: never push to it, its `main` deploys
Prima's live app.**

## Resume here
The run is autonomous and multi-agent. The user delegated decisions on 2026-11-10 07:00, and since 2026-11-11 00:37 a
PM agent decides each dispatch (Decisions). The progress article (data at 2026-11-12 23:41; refreshed only when the
user asks): archive, "Moved 2026-11-13 03:50". Spec-phase reports are in `.agents/FD-spec/`.

In flight. Each task works in `.claude/worktrees/fd-<n>` on `task/fd-<n>`; its briefs and logs are in
`.agents/FD-<n>/`: `report.md` and `progress.md` for the implement stage, `review.md` and `review-progress.md` for
its review.
- **Main is green: full gate 88 passed at 19:42** on `bd30fdd`, FD-139's close, whose code tree main carries as
  `2bff326` (server 2867 passed | 3 todo in 360 files, tests 20, web 790 in 101; 6 min 2 s). M6's plants run joins
  M5's own run after M5's last merge, as a reviewer's dispatch (consult 51's ruling 9).
- **Real-model budgets** (FD-36; the user ratified 120 for Part A and 250 for Part B): Part A has 51 left and Part B
  151, after the moment-1 rerun's 10 calls (15:53). Spend beyond them is never the PM's or the orchestrator's to
  decide.
- **In flight** (6 slots from 16:49, after the second load-forced gate re-run within the hour, FD-104's at 15:50 and
  FD-74's at 16:49; at most 5 building agents, with a load gate): FD-140, FD-73 Part 3, FD-78 Part 2 and FD-141 (4
  building), FD-137's review and PM consult 54: 6 of 6. Every agent's heavy runs take the gate lock. The orchestrator
  runs no local tests while a gate holds the lock.
  - **FD-78** (M7, std; `task/fd-78` in `fd-78` from FD-77's squash `dbd6dbc`): the demo history generator (consult
    53's brief `.agents/FD-78/brief.md`), in five parts on one branch, each a fresh implementer · sonnet · high on
    the same brief plus the earlier parts' reports: 1 the base layer (the clock helper, the moved random module, 052,
    Dentrix's stream 78, history's types, mix, context, parts and env); 2 the four pure planners; 3 the writer
    (execute, run, notice); 4 the server's surfaces (contract, routes, the night's block, boot, CLI, audit, Today's
    and the lifecycle's `demo` field); 5 the web (`DemoDataNote`; after FD-72's squash too). Before Parts 2-5 main is
    merged in (typecheck under the lock). Part 1 (`a82c977a7f1ed6f2a`) from 18:46 → `report-part1.md` (saved by the
    orchestrator). Then one review and at most one round. **Part 1 handed back at 19:31** (about 246K;
    `report-part1.md`): 5 commits on `dbd6dbc` (20 files, +980/-119), green but for `assistant/engine.test.ts` L2339:
    stream 78 marks pat_0004's appt_0151 as the assistant's, and the test's helper counts every assistant booking.
    Main merged in as `cbaf998` (no shared file); its typecheck runs under the lock (`part2-merge-typecheck.log`).
    With PM consult 54: who fixes that helper and when; whether the history respects SMS opt-outs (**Part 2 waits on
    this ruling**); the README env rows; the `.env.example` overlap with FD-140. **PM consult 54 (19:41):** (2b) the
    history respects SMS and email opt-outs as the live app does; Part 2 adds `contact: { sms, email }` to the
    context's patients, drops opted-out addresses from `freeNumbers`, plans no message on a channel that is off, and
    adds two titles (`.agents/FD-78/part2-rulings.md`). (2a) FD-78 fixes `engine.test.ts`'s `assistantBookings`
    helper (count only bookings the test made) in the first part after FD-137's squash is merged in, likely Part 4;
    until then each part reports that red as known, and FD-78's review waits for it. (2c) README's two env rows in
    Part 4. (2d) Part 1's four gaps accepted; `server/test/helpers.ts` joins its files. (2e) the second close
    resolves `.env.example`. FD-139's m3 joins Part 4. **Part 2 from 19:44** (implementer · sonnet · high, fresh) at
    `cbaf998`; report `report-part2.md`.
  - **FD-141** (M5 chore, std, test-only; consult 53's brief `.agents/FD-141/brief.md`; plan rows 31-32, `2e61750`):
    FD-72's review m1 (a chat read that lands after a change's answer is dropped) and m2 (a staff session sees no
    admin control in the campaign tabs' actions and compact views). Worktree cut from main at `2bff326` (FD-139's
    squash, so the DOM environment is in). **Implementer from 19:44** (sonnet · high); report
    `.agents/FD-141/report.md`. Its review brief comes from a PM consult.
  - **FD-137** (M5, std; `task/fd-137` in `fd-137` from FD-136's squash `ae96706`): the model's replies in plain text
    (consult 10, Q1), plus by consult 53's amendment FD-136's m1 (decision 6: the window `FIND_SLOTS` searches) and
    the routine-refusal hand-off (decisions 7-8) (`.agents/FD-137/brief.md`). From 18:34 on implementer · sonnet ·
    high (`ad2f6b9c4f0e0288d`), one stage, no rig → `report.md`. Then one review (reviewer · sonnet · high, 3 plants,
    1 held out; its brief from the next consult) and at most one fix round. The close's command chain first cut the
    worktree at `cbb957f` when the squash refused; it was fast-forwarded to `ae96706`, and the brief's base
    corrected, before the dispatch. Consult 53 amended decision 7 at 18:49 (relayed at 18:50): FD-136's "a refused
    completion reaches the model…" test drops its scripted hand-off round, since the code now hands off; that and
    L3203 are the only expectation changes. Handed back at 19:28 (about 161K; `report.md`): `e3cef9d`, 5 commits, 11
    files (+283/-26), red then green; checks green under the lock (typecheck and build; 64 server files, 683 | 3
    todo; tests 20; the clock check 158; cycles unchanged); exactly the two ruled expectation changes. No file shared
    with main since `ae96706`, and `merge-tree` is clean. Its review brief comes from PM consult 54. **Review from
    19:40** (`reviewer` · sonnet · high, fresh; PM consult 54's `review-brief.md`, 19:38) at `21d249b`: the PM's
    test-only title patch (five renames to the plan's titles and one case in its own `it`, no assertion changed),
    committed by the orchestrator on `e3cef9d`. No review merge (main since `ae96706` touches none of its 11 files).
    Report: `.agents/FD-137/review.md`. A round, if any, goes to a fresh implementer (161K).
  - **FD-73** (M5, SEC; `task/fd-73` in `fd-73` from main `9950eba`, the env seam): paid ads in parts on one brief
    (`.agents/FD-73/brief.md`, consult 51), each gp · opus · high. Part 1 done at 17:32 (gp · opus · high,
    `a643bf52078a58693`, about 140K; `report-part1.md`, the first kept as `report-part1-1.md`): `48c0f77`, 4 commits,
    9 files (+833/-2), red then green (the tool contract, `mocks/ads/`, the role, the seed line, the catalog row;
    `266fd56` is the one-word ruling); checks green under the lock (typecheck and build; 58 server files, 509; the
    far-date clock 14; tests 20 before item 4). Its gaps 2-6 go to the SEC review brief (consult 52). Main merged in
    at `8e509f4` (main `6d1fea4`, FD-76 included; no shared file; check a clean; typecheck green under the lock,
    `part2-merge-typecheck.log`). Part 2 (the server's `ads/`, `030_ads.sql`) done at 18:32 (`aa60f9034356c6833`,
    about 371K; `report-part2.md`): `ad39deb`, 7 commits, 22 files (+2042/-8), red then green; checks green under the
    lock (typecheck and build; 92 server files, 722; web 23; tests 20; the clock check 28). Not built, Q1: the plan's
    `speed_to_lead` call opening lacks FD-66's spoken stop phrase and a Spanish text, which
    `workflows/call.test.ts:240-256` asks of every opening; to consult 53, and the ruled line joins Part 3. Its gaps
    1-9 (1: the greeting's name and locale live in memory only; 5: a reconcile after an outage texts old leads at any
    hour) go to the SEC review brief. Consult 53 (18:43, the brief's new section "Consult 53"): Q1 is the
    implementer's wording, word for word; gap 1: `030` changes in place, `ad_leads` gains `greeting_name` and
    `locale`; gap 5: a lead reconcile finds more than 10 minutes late is stored `late`, keeps its thread, note,
    event, attribution and web request, and is never texted; gaps 2-4 and 6-9 go to the SEC review brief. Part 3
    (item 0: Q1 and gaps 1 and 5; then items 1, 2 and 5): gp · opus · high, fresh, on main merged in at `c567f2c`
    (main `dbd6dbc`; 3 conflicts: the audit pair both sides, main's first; `seedRoles.test.ts` lists both new roles
    in `roles.ts`'s merged order; check a clean; typecheck and the roles test green under the lock at 18:54,
    `part3-merge-typecheck.log`). From 18:58 on gp · opus · high, fresh (`acdf51c16ea2edcbd`) → `report-part3.md`
    (saved by the orchestrator). Part 4 (items 3 and 4, the delivery and the simulator, with its shot) at Part 3's
    hand-back. Then one SEC review (5 runs, the PM's brief), at most two rounds. At its close (FD-72's m3, consult
    53): the merged `tabs.ts` holds sms, live_chat, paid_ads and seo once each, with their imports, and
    `visibility/model.test.ts` still expects `/campaigns/sms`.
  - **FD-140** (M5 chore, SEC; `task/fd-140` in `fd-140` from main `ae96706`): the deploy files, moved out of FD-88
    by consult 53 (`.agents/FD-140/brief.md`): `Dockerfile`, both compose files, `.dockerignore`, `.env.example` and
    a new `server/src/deploy.test.ts`. One image, two services: the mocks on an internal network only, with one
    loopback tunnel port; the app on `dokploy-network` with routers for `PUBLIC_HOST` and `SITE_HOST`; node 24.22.0
    images. Checked here by a red-first test, `docker compose config`, a build and a smoke run as project
    `fd140smoke`, torn down; this machine's 16 other containers are never touched. From 18:40 on gp · opus · high
    (`aeeb377593ede75b3`), one stage → `report.md` (saved by the orchestrator), ending with deploy notes. It never
    deploys, pushes or calls Dokploy. Then one SEC review. **PM consult 54 amends decision 7 (19:43; relayed at
    19:45, not a round):** `.env.example` keeps main's two non-secret values, `DATA_MODE=fictional` and
    `INSTALL_PROFILE=atlantic`, with their comments (main L39-40, L43-44); every other value stays blank.
    deploy.test.ts's blank-value test allows exactly those two, under the title "every value in .env.example is
    blank, apart from DATA_MODE and INSTALL_PROFILE"; `env.test.ts` is untouched (its two reds in FD-140's call 2
    came from blanking INSTALL_PROFILE).
  - Shared rules for every M5 brief: `.agents/PM/m5-common.md`.
  - **PM consult 53** (18:17-19:08, gp · opus · max) closed: `.agents/PM/consult-53.md`. **PM consult 54** from 19:29
    (gp · opus · max; `.agents/PM/consult-54-brief.md`), on FD-137's hand-back: its review brief first, then those of
    FD-140, FD-141 and FD-73 that can be written now, the plan rows and the next trigger.
  - Watchdog (restarted 19:27 after its 5-hour cap; cap again at about 00:27): `bash .agents/watchdog.sh` wakes on a
    45-minute stall of a task in `.agents/watch.list`; edit it as tasks move.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1). Since FD-139's squash
    (`2bff326`) main's lockfile has jsdom and Testing Library: a branch cut before it runs `pnpm --dir <W> install
    --frozen-lockfile --offline` under the lock after merging main, before its typecheck or gate.
- PM consults 1–49 (each fresh, on its charter `.agents/PM/charter.md`): `.agents/PM/consult-N.md`. Plan amendments:
  `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling
  10), the orchestrator's gates included.

- **Merged.** Each merged task is done in Tasks, and its squash commit's body has its review history and gate. The
  day's merge log, each commit with its gate: the archive's "Moved" sections (the latest, "Moved 2026-11-13 17:25").

Next steps:
1. As each agent returns, save its hand-back to the path above. The PM's charter and `state.md` set each next
   stage's agent, model and effort (fix rounds by SendMessage under ~120K, re-reviews by resuming the reviewer under
   ~400K); a clean hand-back whose next stage is queued goes ahead without a consult.
2. On approval: merge main in, run the close gate under the lock (`.agents/FD-N/close-gate.sh`), then `git merge
   --squash` into main with the report, review and gate in the body and `Task: FD-N` last; remove the worktree
   and branch.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 6 agents, 5 of them building (the user and the orchestrator, 2026-11-13
   04:01; the load gate in the decisions log), in the PM's order and on its agents; re-read each file map against
   main first. FD-89 runs last.
5. Contracts: the plan's task index (FD-89's at its dispatch). Dispatch orders: the plan's notes (M7: never FD-83,
   FD-85 and FD-87 at once); more: archive, "Moved 2026-11-11 10:55".
6. Articles (refresh only when the user asks): archive, "Moved 2026-11-13 03:50".

Environment notes (the coding server, the full-gate worktree): archive, "Moved 2026-11-13 01:43".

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
| FD-92 | Retire the leads core: code, screens and tables | done | 2026-11-10 21:26 | 2026-11-10 23:03 |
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
| FD-20 | Patients list, filters, record panel | done | 2026-11-10 17:20 | 2026-11-10 18:22 |
| FD-21 | Patient page (thin) | done | 2026-11-10 18:33 | 2026-11-10 18:59 |
| FD-95 | Mock Dentrix: lapsed patients for Dormant and Reactivation | done | 2026-11-10 17:20 | 2026-11-10 17:55 |
| FD-96 | Opt-out words past the 256-character guard | done | 2026-11-10 18:20 | 2026-11-10 21:06 |
| FD-97 | The brand kit in the web app: tokens, type, mark and icons | done | 2026-11-10 19:00 | 2026-11-10 21:13 |
| FD-98 | Gate scan: provider modules reach only the registry; FD-22 re-review minors | done | 2026-11-10 23:15 | 2026-11-11 02:03 |
| FD-99 | refreshPatient re-reads the visits the overview left out | done | 2026-11-10 22:19 | 2026-11-10 23:43 |
| FD-101 | The mirror stores each phone number in one form | done | 2026-11-11 01:03 | 2026-11-11 02:37 |
| FD-106 | Gate scan: FD-98's re-review minors | done | 2026-11-11 02:59 | 2026-11-11 05:06 |
| FD-107 | Messaging mock test: wait for the outbox rows | done | 2026-11-11 02:38 | 2026-11-11 02:57 |
| FD-108 | Eligibility mock tests: read the visit book once, and split the seed check | done | 2026-11-11 03:46 | 2026-11-11 04:41 |
| FD-22 | WhatsApp into conversations; the assistant trigger; fictional-mode inbound drop | done | 2026-11-10 17:34 | 2026-11-10 18:31 |
| FD-23 | Reply-time promises in business minutes; teams and labels API | done | 2026-11-10 12:38 | 2026-11-10 13:19 |
| FD-24 | Inbox API | done | 2026-11-10 20:24 | 2026-11-10 21:26 |
| FD-100 | Inbox access rules: staff link tiers, break-glass read only | done | 2026-11-10 21:42 | 2026-11-10 22:30 |
| FD-25 | Inbox web: list and thread | done | 2026-11-10 23:13 | 2026-11-11 01:29 |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | done | 2026-11-11 01:44 | 2026-11-11 03:44 |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | done | 2026-11-10 06:34 | 2026-11-10 09:56 |
| FD-28 | Scheduling rules and slot finder | done | 2026-11-10 14:17 | 2026-11-10 15:09 |
| FD-29 | Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers | done | 2026-11-10 18:03 | 2026-11-10 22:15 |
| FD-30 | Assistant engine: identify, scenarios, policies, completion check, guards, trace | done | 2026-11-11 02:43 | 2026-11-11 09:21 |
| FD-31 | Waitlist and cancellation fill | done | 2026-11-11 09:32 | 2026-11-11 12:30 |
| FD-32 | Staff callbacks | done | 2026-11-11 06:39 | 2026-11-11 09:27 |
| FD-33 | Atlantic install seed: assistant, scenarios and policies, guardrails, teams, promises, callback hours | done | 2026-11-11 08:27 | 2026-11-11 09:51 |
| FD-34 | Playground with step trace | done | 2026-11-11 06:39 | 2026-11-11 09:59 |
| FD-35 | Today v1 | done | 2026-11-11 09:59 | 2026-11-11 12:22 |
| FD-110 | Dry run on an unsaved subject: the greeting and rule 6's last offer come from the subject | done | 2026-11-11 09:59 | 2026-11-11 11:40 |
| FD-111 | Today: the waitlist fill on each open-time gap | done | 2026-11-11 12:31 | 2026-11-11 15:30 |
| FD-112 | Tests hold on any date: freeze the clock where a test hands a fixed time | done | 2026-11-11 14:08 | 2026-11-11 15:14 |
| FD-36 | Demo 1 flows end to end; milestone gate | done | 2026-11-11 12:23 | 2026-11-11 17:16 |
| FD-37 | Scenario editor with the @action picker | done | 2026-11-12 03:53 | 2026-11-12 04:56 |
| FD-38 | Guardrails screen | done | 2026-11-11 19:25 | 2026-11-12 03:05 |
| FD-39 | Knowledge documents and retrieval | done | 2026-11-11 19:25 | 2026-11-12 03:52 |
| FD-40 | Assistant setup screen and setup score | done | 2026-11-12 03:53 | 2026-11-12 05:05 |
| FD-41 | Teams, labels, routing, reply-time promises and callback hours | done | 2026-11-11 19:25 | 2026-11-12 03:13 |
| FD-42 | Test cases and suites | done | 2026-11-11 14:33 | 2026-11-11 17:25 |
| FD-43 | Language switch gated by detector coverage and a passing suite | done | 2026-11-12 05:06 | 2026-11-12 05:53 |
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | done | 2026-11-12 03:37 | 2026-11-12 21:27 |
| FD-109 | Emergency path: the classifier behind a code card; the 911 past rule 3's conversion and the reply cap | done | 2026-11-11 17:08 | 2026-11-12 03:36 |
| FD-113 | Dataset tests inside the timeout: one generation or boot per test; mock reads byte-identical | done | 2026-11-11 17:18 | 2026-11-11 19:09 |
| FD-114 | Promises after a hand-off: a later hand-off's own clock; an unanswered emergency keeps its first reply | done | 2026-11-11 17:26 | 2026-11-11 19:20 |
| FD-115 | A later hand-off never moves an unanswered emergency off its team or below urgent | done | 2026-11-11 19:25 | 2026-11-11 19:39 |
| FD-116 | M3b review minors (FD-38, FD-39, FD-42, FD-94) | done | 2026-11-12 04:30 | 2026-11-12 05:21 |
| FD-117 | M3b review minors 2 (FD-40's refusal, invented names in tests) | done | 2026-11-12 05:46 | 2026-11-12 06:25 |
| FD-118 | Exception card, action form and workflow diagram (FD-54's web half) | done | 2026-11-12 07:28 | 2026-11-12 22:53 |
| FD-119 | Workflow keys with no free text; an opted-out channel falls to the other | done | 2026-11-12 06:00 | 2026-11-12 21:45 |
| FD-120 | Enrolment admits one run per patient per workflow in a tick; FD-93's two test titles | done | 2026-11-12 21:49 | 2026-11-12 22:35 |
| FD-121 | Waitlist: approved entries every round, explicit answers after the practice spoke, crashed claims, the first sweep | done | 2026-11-12 22:26 | 2026-11-13 00:15 |
| FD-122 | Today's huddle and reports (split from FD-58, PM consult 33) | done | 2026-11-13 01:43 | 2026-11-13 02:17 |
| FD-123 | Held deferrals: a deferred step sends on the patient's date (FD-49's F1), and the treatment row's reducer (F3) | done | 2026-11-13 00:22 | 2026-11-13 01:17 |
| FD-124 | Load-proof the slow tests: one Dentrix sync per file, waits with room | done | 2026-11-13 00:16 | 2026-11-13 01:49 |
| FD-125 | Exception patient labels: eligibility, AHCCCS and VA (FD-55's chips, spec §6.8; PM consult 34) | done | 2026-11-13 00:53 | 2026-11-13 01:58 |
| FD-126 | Demo-time seams: the web reads the server's clock; request checks count what they opened (PM consult 35) | done | 2026-11-13 01:43 | 2026-11-13 02:11 |
| FD-94 | Macros | done | 2026-11-12 03:14 | 2026-11-12 03:57 |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | done | 2026-11-12 03:37 | 2026-11-12 05:59 |
| FD-45 | Workflows pages with live diagrams | done | 2026-11-12 06:00 | 2026-11-12 07:10 |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | done | 2026-11-12 21:49 | 2026-11-12 23:37 |
| FD-47 | Recall workflow (call steps fall back to SMS) | done | 2026-11-12 06:00 | 2026-11-12 06:52 |
| FD-48 | Play the night | done | 2026-11-12 07:28 | 2026-11-13 00:07 |
| FD-49 | Treatment follow-up with reasons | done | 2026-11-12 22:14 | 2026-11-13 00:21 |
| FD-50 | Balance reminders | done | 2026-11-12 06:53 | 2026-11-12 21:56 |
| FD-51 | Report engine and the morning huddle | done | 2026-11-12 23:38 | 2026-11-13 01:36 |
| FD-52 | Treatment list, AR aging and weekly summary | done | 2026-11-13 01:43 | 2026-11-13 02:35 |
| FD-53 | Mock eligibility, payer portals and referral network | done | 2026-11-10 09:58 | 2026-11-10 10:40 |
| FD-54 | Exception engine and eligibility | done | 2026-11-12 06:00 | 2026-11-12 07:27 |
| FD-55 | Prior authorization: AHCCCS and VA | done | 2026-11-12 22:50 | 2026-11-13 00:30 |
| FD-56 | Referrals | done | 2026-11-12 23:17 | 2026-11-13 01:02 |
| FD-57 | Records requests, unsigned notes, approval queues | done | 2026-11-12 07:28 | 2026-11-12 22:16 |
| FD-58 | Full Today, Pause all outreach, demo time controls | done | 2026-11-13 00:08 | 2026-11-13 01:41 |
| FD-59 | ⌘K assistant: search and answers | done | 2026-11-13 01:43 | 2026-11-13 02:58 |
| FD-60 | ⌘K proposals that run only after OK | done | 2026-11-13 02:58 | 2026-11-13 04:26 |
| FD-61 | Reactivation, no-show and speed-to-lead workflows | done | 2026-11-12 06:53 | 2026-11-12 22:07 |
| FD-127 | The assistant docks at the right | done | 2026-11-13 03:17 | 2026-11-13 03:42 |
| FD-62 | Demo 2 flows end to end; milestone gate | done | 2026-11-13 04:27 | 2026-11-13 07:05 |
| FD-63 | Mock voice provider and call simulator | done | 2026-11-13 03:17 | 2026-11-13 07:13 |
| FD-128 | The call simulator's Calls page | done | 2026-11-13 04:50 | 2026-11-13 07:25 |
| FD-129 | The assistant on the real model: the emergency flag and the screening's red flags, a known writer, one language, the slot code, the empty final round | done | 2026-11-13 06:57 | 2026-11-13 11:24 |
| FD-129 · manual | The real-model rerun: Demo 1 Part A, Demo 2's Monday night (M3a, M4) | done | 2026-11-13 11:46 | 2026-11-13 15:53 |
| FD-130 | The night's recall rules answer recall texts only; day_close skips VA patients' visits | done | 2026-11-13 05:33 | 2026-11-13 07:30 |
| FD-131 | A pause that runs out never settles an unanswered hand-off | done | 2026-11-13 06:57 | 2026-11-13 07:19 |
| FD-132 | A caller verifies on a call, in every scenario (FD-64's gap; PM consult 43) | done | 2026-11-13 11:46 | 2026-11-13 12:45 |
| FD-133 | The Runs tab's call label and `cadence.ts`'s blank line (FD-66's minors 1 and 4; PM consult 44) | done | 2026-11-13 10:16 | 2026-11-13 10:29 |
| FD-64 | Voice triage and call records | done | 2026-11-13 04:50 | 2026-11-13 07:37 |
| FD-65 | Calls page and mobile call sheet | done | 2026-11-13 07:51 | 2026-11-13 08:57 |
| FD-66 | Recall call steps through the voice provider | done | 2026-11-13 07:51 | 2026-11-13 09:14 |
| FD-67 | Hosted website: pages, sections, public rendering, chat bubble | done | 2026-11-13 10:19 | 2026-11-13 12:38 |
| FD-68 | Website editor with AI rewrite | done | 2026-11-13 12:38 | 2026-11-13 15:09 |
| FD-69 | Online booking (10-minute hold, reply YES), forms, embed, live-chat triggers | done | 2026-11-13 12:38 | 2026-11-13 16:41 |
| FD-70 | Mock review platforms; reputation feed with drafted replies | done | 2026-11-13 10:19 | 2026-11-13 12:31 |
| FD-71 | Review requests (no gating) and platforms | done | 2026-11-13 12:38 | 2026-11-13 14:36 |
| FD-72 | Campaigns: SMS view and live chat | done | 2026-11-13 17:14 | 2026-11-13 19:18 |
| FD-73 | Mock ads; paid ads, speed-to-lead and attribution | active | 2026-11-13 17:03 | |
| FD-74 | Mock visibility; SEO·GEO·AEO·AIO | done | 2026-11-13 15:38 | 2026-11-13 17:00 |
| FD-75 | Content library, generation and approval | done | 2026-11-13 12:38 | 2026-11-13 15:27 |
| FD-76 | Content calendar and automations | done | 2026-11-13 15:57 | 2026-11-13 17:24 |
| FD-77 | Mock social; connected accounts; comments and DMs to the inbox | done | 2026-11-13 15:38 | 2026-11-13 18:44 |
| FD-134 | A crown candidate on every demo date (PM consult 48) | done | 2026-11-13 13:41 | 2026-11-13 15:01 |
| FD-135 | Picks: reschedule with no visit gives way; ordinals follow the order shown | done | 2026-11-13 16:41 | 2026-11-13 17:43 |
| FD-136 | Emergency with no time left; a refused completion goes back to the model | done | 2026-11-13 17:43 | 2026-11-13 18:31 |
| FD-137 | The model's replies in plain text: `*` lines become dashes, `**` pairs go (consult 10, Q1) | review | 2026-11-13 18:34 | |
| FD-138 | Outcome guarantees: a narrow "we guarantee" list in the guarantee key (consult 10, Q3) | done | 2026-11-13 17:57 | 2026-11-13 18:54 |
| FD-139 | DOM test environment for the web: jsdom and Testing Library (the user's 18:09 answer) | done | 2026-11-13 18:36 | 2026-11-13 19:42 |
| FD-140 | Deploy files for the app and the mocks (moved out of FD-88; the user's 18:09 hosting answer) | active | 2026-11-13 18:40 | |
| FD-141 | Campaign tabs' tests: FD-72's review m1 and m2, test-only (consult 53) | active | 2026-11-13 19:44 | |
| FD-78 | Demo history generator: conversations, calls, workflows | active | 2026-11-13 18:46 | |
| FD-102 | Demo history for Growth: website, ads, reputation, content | todo | | |
| FD-79 | Reports: live operations | todo | | |
| FD-80 | Reports: roadmap KPIs | todo | | |
| FD-81 | Setup checklist | todo | | |
| FD-82 | Help centre | todo | | |
| FD-83 | Integrations screen; LLM keys in the store | todo | | |
| FD-84 | Satisfaction survey after resolution | todo | | |
| FD-103 | Hand-logged staff calls | done | 2026-11-13 13:19 | 2026-11-13 14:54 |
| FD-104 | Patient lifecycle map | done | 2026-11-13 14:57 | 2026-11-13 16:06 |
| FD-105 | Model comparison over a test suite | todo | | |
| FD-85 | Mobile polish: bottom bar, sheets, More, quick actions | todo | | |
| FD-86 | Dark-mode audit and visual QA | todo | | |
| FD-87 | Demo reset | todo | | |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | todo | | |
| FD-89 | Final whole-branch security review | todo | | |

## Follow-ups
- Older open items, PM consults 33-36's and 47's routes among them: the archive's "Open in this archive" list (FD-89
  and each file's next owner read it).
- Guarantee follow-ups (proposed std chore after M5's last merge, FD-89 the backstop; consult 53): FD-138's review m1
  (the Spanish `garantizo`), m3 ("100 % guaranteed", "money-back guarantee", "guaranteed for life"), m4 (the wording
  at `website/booking/model.ts:240` and its test, `content/GenerateSheet.tsx:128`, `scenarios/flow.ts:128`, and the
  comments at `content/check.ts:3` and `seed/atlanticSetup.ts:67`). Known limit beside it, unchanged (consult 53's
  18:47 correction): m2, the "sin duda" / "no doubt" window and "No problem we guarantee results." with no comma
  pass, as the review brief's decision 6 accepted.

## Needs you
- [ ] 2026-11-13 · The model, decided by consultant consult 5: keep `google/gemini-3.1-flash-lite` on DeepInfra.
  Every real-model failure so far was the product's or the night script's (consult 9: the manual's too), though one
  recall reply booked on two earlier nights and not on the manual's. Yours to reverse: name another model or provider
  (`.agents/consultant/consult-5.md`, `consult-9.md`).
- [ ] 2026-11-13 · The emergency flag, decided by consultant consult 5 (patient safety): a broken, chipped or cracked
  tooth, a toothache, or a lost filling or crown, with no red flag, goes to the screening and the reserve, not the
  911. The screening asks about fever, breathing and swallowing, and sends the 911 on a yes. Yours to reverse: "use
  the PM's wording", "drop 1a" or "keep the old flag" (`.agents/consultant/consult-5.md`).
- [ ] 2026-11-13 · The clinical flag beside the broken-tooth screening (C1), decided by consultant consult 6 (patient
  safety): such a tooth reported with no clinical question is not flagged clinical, and inside an open screening a
  clinical flag hands Clinical the conversation without stopping the screening. Every red flag still gets the 911.
  Yours to reverse: "C1 as the PM wrote it", "C1a only", "C1b only" or "neither" (`.agents/consultant/consult-6.md`).
- [ ] 2026-11-13 · The post-op pick inside the broken-tooth screening, decided by consultant consult 7 (patient
  safety): an answer read as a post-op check-in ("No swelling") inside an open screening stays in the screening, and
  Clinical gets the conversation as a hand-off with no pause. The trade: a real post-op message that day gets the
  screening's reply, not a Clinical draft. Yours to reverse: "as built" (`.agents/consultant/consult-7.md`).
- [ ] 2026-11-13 · An unclear answer to the screening's red-flag question, decided by consultant consult 8 (patient
  safety): the classifier reads it for an emergency before the question is asked again, so a red flag only it knows
  (chest pain, fainting) gets the 911, Clinical urgent and a pause. The cost: one model call before each re-ask (at
  most 1.8 s) and a possible needless 911. Yours to reverse: "as built" (`.agents/consultant/consult-8.md`).
- [ ] 2026-11-13 · The manual's model behaviours, decided by consultant consult 9: yes to both, std tasks after FD-69
  merges. A recall "yes" read as reschedule, with no visit to move, goes to the thread's booking scenario and books;
  "the first one" means the first time the patient saw, else the code books nothing. Yours to reverse: "as built"
  (`.agents/consultant/consult-9.md`).
- [ ] 2026-11-13 · A refused emergency booking, decided by consultant consult 9 (patient safety): when Dentrix will
  not book a broken-tooth patient, the code hands off to the Front Office at high, not to Clinical: the spec's
  no-time route, a 15-minute clock instead of 30, and the team that can fix the record. Yours to reverse: "item 11 as
  the PM wrote it" (`.agents/consultant/consult-9.md`).
- [ ] 2026-11-13 · Consultant consult 10 decided: the assistant's `*` list marks become dashes and `**` bold goes, on
  every channel, before the outbound checks (FD-137; no prompt change); FD-136's no-time texts forbid offering other
  times and say "contact", not "call"; a narrow "we guarantee" list joins the guardrails after M5. Yours to reverse
  (`.agents/consultant/consult-10.md`).
- [ ] 2026-11-13 · The first deploy's host names (PM consult 53; put to the user at 18:41): the session cookie is
  Secure in production (`server/src/auth/sessions.ts:22`), so sign-in needs HTTPS, and the installable app and push
  need a trusted certificate. A Dokploy-generated `traefik.me` host may get no Let's Encrypt certificate.
  Recommendation: two names under a domain you control, one for the app and one for the hosted website (for example
  under vyxlo.com, which already serves your Dokploy), pointed at the server before the deploy. Or say "generated
  host" to accept a browser warning for a first look.
- [ ] 2026-11-13 · Go-ahead to push main to `origin` and deploy to Dokploy2 once the deploy files pass review. The
  hosted demo then calls the real model with the DeepInfra key whenever someone uses the assistant, outside FD-36's
  test budgets (recommendation: yes; the domain later, a Dokploy-generated host until then).

## Decisions
- Moved to `docs/handoff-archive.md`, newest first, each under a "Moved <time>" heading (`grep -n '^## Moved'`),
  with the spec-phase, plan and contract decisions. Its "## Open in this archive" list, at the top, names what
  is still open there; FD-89 and each file's next owner read it.
- FD-2's union merge keeps both sides of a list line silently: eyeball the barrel and registry diff at each merge
  (archive, "Moved 2026-11-11 16:02" and its open list).
- 2026-11-11 00:37–16:25 · Standing roles (full lines: archive, "Moved 2026-11-11 19:02"): a fresh Opus PM per
  consult (`.agents/PM/charter.md`, with its floors) and a fresh Opus consultant who decides in the user's place
  while they are away (`.agents/consultant/charter.md`), both at effort max. Neither pushes, deploys, handles
  credentials, accounts or money, or relaxes a hard rule, a gate or a floor.
- 2026-11-13 01:13 · The user's effort and review rules (relayed at 01:15): max only for the PM, the consultant,
  design and rulings; every build role at high, SEC included; scoped reviews, with the close gate as a task's one
  full suite. In the charters and `~/.claude/rules/pipeline.md`; full line: archive, "Moved 2026-11-13 04:21".
- 2026-11-13 03:24 and 04:01 · The user: the LLM key (in `.env`, never printed); every SEC fix dispatch counts as a
  round; the domain later; more agents by the system's capacity and load. Ruled: 7 slots, at most 5 building; no
  building dispatch above a 5-minute load of 12; one slot fewer after two load-forced gate re-runs in an hour; 5
  slots at the first usage-limit message (full line: archive, "Moved 2026-11-13 05:52").
- 2026-11-13 17:17 · The orchestrator, on the load: from now on every agent runs its builds, typechecks, test runs
  and plant scripts under the gate lock (`flock -w 2700 MAIN/.agents/gate.lock -c '…'`, never nested), so none
  overlaps a full gate; FD-76's gate 82 is the first so covered. The running FD-77 and FD-135 reviewers were told by
  message; FD-72's dispatch carries it, and so does every brief after.
- 2026-11-13 18:27 · PM consult 53 (by message): FD-137 also takes FD-136's m1 (decision 6:
  `searchedBothEmergencyDays` compares the window `FIND_SLOTS` searches, `MAX_SPAN_DAYS` exported) and the
  routine-refusal hand-off (decision 7: a not-bookable refusal is handed to the front office in every scenario at the
  scenario's priority, with a new note `not_bookable_visit`; a conflict stays with the model; `engine.test.ts:3203`'s
  old rule is replaced under a new title). Decision 8: `NOT_BOOKABLE` tells the model the front office is told
  automatically. Brief amended at 18:25; it dispatches at FD-136's squash.
- 2026-11-13 18:34 · FD-72's stale test (orchestrator): FD-74's `visibility/model.test.ts:183` pins SEO as the first
  campaign tab, and FD-72 registers SMS first (order 1); its brief barred `features/visibility/`, and a fresh fix
  agent for one line is waste. The orchestrator commits the line and its comment on `task/fd-72` (red at the tip on
  its own assertion before), and FD-72's reviewer checks it like any commit. FD-73's tab may move the first tab again
  at its close.
- 2026-11-13 18:46 · PM consult 53 (by message): FD-73's Q1 is Part 2's wording (FD-66's stop sentences, no
  consultant), gap 1 moves the greeting into `030` in place, gap 5 stores a late reconciled lead as `late` and never
  texts it; Part 3 takes these with items 1, 2 and 5, Part 4 items 3 and 4. FD-138's minors go to a "guarantee
  follow-ups" chore. FD-72's review needs no review merge.
- 2026-11-13 19:03 · PM consult 53 (by message, 19:03): FD-72's m1 and m2 go to a test-only "campaign tabs' tests"
  chore after FD-139's squash; m3 becomes a check at FD-73's close; m4 and m5 are accepted (m5-common §4: a plan
  title is one `it` string). Its 30 plan rows are on main as `39551a2` (the orchestrator's parser; row 5's joined
  line rewrapped at 120).
- 2026-11-13 19:08 · PM consult 53 (`.agents/PM/consult-53.md`): FD-137 also reads an emergency search's default window
  as find_slots fills it, and hands every routine booking the practice system refuses to the front office in code
  (NOT_BOOKABLE's hint no longer says hand off); new FD-139 (jsdom and Testing Library), FD-140 (the deploy files,
  SEC, out of FD-88) and FD-141 (FD-72's two test gaps); FD-73 keeps a lead's greeting in its row and never texts a
  lead reconcile finds over 10 minutes late; plan rows 1-32.
- 2026-11-13 18:09-18:10 · The user answered three Needs-you items: hosting ("hosting: server: 91.107.180.92,
  dokploy2 api key: …, do the most logical way"); the DOM test environment ("test browser ok"); and a refused routine
  booking ("also for dentrix not having a booking slot, do the most logical way"). Rulings in Needs you. The deploy
  plan: PM consult 53 briefs the deploy files (two services, app and mocks, from one image; SEC, deploy/infra); the
  orchestrator checks the Dokploy API read-only, and pushes and deploys only on the user's go.
