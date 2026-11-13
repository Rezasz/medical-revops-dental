---
status: active
phase: FD · M5/M7: FD-77 merged (dbd6dbc); FD-138 closing (gate 86); FD-78 Part 1, FD-137 and FD-140 build; FD-72 in review
next: FD-138's squash; FD-73 Part 3; FD-139's review; FD-72's verdict; FD-137's, FD-140's and FD-78 Part 1's hand-backs
tests: server 2809/2812 (3 todo) · e2e 20/20 · web 756/756 (2026-11-13, full gate 83)
updated: 2026-11-13 18:46 +04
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
- **Main is green: full gate 85 passed at 18:43** on `eb7234e`, FD-77's close, whose code tree main carries as
  `dbd6dbc` (server 2863 passed | 3 todo in 360 files, tests 20, web 762 in 96; 6 min 0 s). M6's plants run joins
  M5's own run after M5's last merge, as a reviewer's dispatch (consult 51's ruling 9).
- **Real-model budgets** (FD-36; the user ratified 120 for Part A and 250 for Part B): Part A has 51 left and Part B
  151, after the moment-1 rerun's 10 calls (15:53). Spend beyond them is never the PM's or the orchestrator's to
  decide.
- **In flight** (6 slots from 16:49, after the second load-forced gate re-run within the hour, FD-104's at 15:50 and
  FD-74's at 16:49; at most 5 building agents, with a load gate): FD-137, FD-140 and FD-78 Part 1 (3 building),
  FD-72's review and PM consult 53: 5 of 6. Gate 86 (FD-138's close) runs. Next: FD-73's merge and typecheck, then
  Part 3 at a free slot; FD-139's review brief from the PM. Every agent's heavy runs take the gate lock. The
  orchestrator runs no local tests while a gate holds the lock.
  - **FD-78** (M7, std; `task/fd-78` in `fd-78` from FD-77's squash `dbd6dbc`): the demo history generator (consult
    53's brief `.agents/FD-78/brief.md`), in five parts on one branch, each a fresh implementer · sonnet · high on
    the same brief plus the earlier parts' reports: 1 the base layer (the clock helper, the moved random module, 052,
    Dentrix's stream 78, history's types, mix, context, parts and env); 2 the four pure planners; 3 the writer
    (execute, run, notice); 4 the server's surfaces (contract, routes, the night's block, boot, CLI, audit, Today's
    and the lifecycle's `demo` field); 5 the web (`DemoDataNote`; after FD-72's squash too). Before Parts 2-5 main is
    merged in (typecheck under the lock). Part 1 (`a82c977a7f1ed6f2a`) from 18:46 → `report-part1.md` (saved by the
    orchestrator). Then one review and at most one round.
  - **FD-137** (M5, std; `task/fd-137` in `fd-137` from FD-136's squash `ae96706`): the model's replies in plain text
    (consult 10, Q1), plus by consult 53's amendment FD-136's m1 (decision 6: the window `FIND_SLOTS` searches) and
    the routine-refusal hand-off (decisions 7-8) (`.agents/FD-137/brief.md`). From 18:34 on implementer · sonnet ·
    high (`ad2f6b9c4f0e0288d`), one stage, no rig → `report.md`. Then one review (reviewer · sonnet · high, 3 plants,
    1 held out; its brief from the next consult) and at most one fix round. The close's command chain first cut the
    worktree at `cbb957f` when the squash refused; it was fast-forwarded to `ae96706`, and the brief's base
    corrected, before the dispatch.
  - **FD-138** (M5, std; `task/fd-138` in `fd-138` from main `dda8894`): consultant consult 10's Q3, the guarantee
    words in `guardrails/detect.ts` (PM consult 52's brief `.agents/FD-138/brief.md`, 17:55). Moved ahead of M5's
    last merge by consult 52: consult 10's reason to wait (FD-76's and FD-77's reviews on a fixed lexicon) holds, and
    no running branch adds a guarantee word; a plan row moves its dependency. From 17:57 on implementer · sonnet ·
    high (`aff7bd1168c688c73`), one stage, no rig → `report.md`; its call 2 (the tests of `detect.js`'s 29 importers)
    runs under the lock. Handed back at 18:09 (about 99K; `report.md`): `d856334`, 3 commits, 4 files (+93/-2), red
    then green; checks green under the lock (typecheck and build; its call 2 ran the whole server suite by a path
    slip, 350 files, 2812 | 3 todo; web 40; tests 20; the clock check 73). Review from 18:22 on consult 53's
    `review-brief.md` (18:20; reviewer · sonnet · high, fresh, `a3d48fb56e5ae3d79`; at `d856334`, no review merge, no
    app; 3 plant runs, p3 held out: the clause cut dropped from the outcome window, expected missed, its ready test
    then going in by the orchestrator's test-only commit, with no round) → `review.md`. Accepted: "we guarantee"
    hitting non-result promises, and call 2's whole-suite run. Follow-ups: `website/booking/model.ts:240` and
    `content/GenerateSheet.tsx:128` wording, the "sin duda" window limit. Review (about 108K) at 18:35: CHANGES
    REQUIRED for the ready test only (`review.md`), as consult 53 foresaw: p1 and p2 caught, the held-out p3 missed;
    minors m1-m4 to consult 53. The ready test is the orchestrator's test-only commit `6a907c7` (green, 74 | 3 todo).
    Minors m1-m4 go to a proposed std chore, "guarantee follow-ups", after M5's last merge (consult 53; Follow-ups).
    Closing: main merged in at `258e60f` (main `dbd6dbc`; no shared file; check a clean, 4 files +102/-2 against
    main); close gate (full gate 86) from 18:46 under the lock → `close-gate.log`; then the squash.
  - **FD-72** (M5, std; `task/fd-72` in `fd-72` from main `8b17b96`, after plan rows 15-18 `8b17b96`): the SMS and
    chat campaign tabs (consult 51's brief `.agents/FD-72/brief.md`: the shell's helpers stay in
    `visibility/model.ts`; two shared stores in FD-74's pattern, no interval; FD-45's `WorkflowCard` with
    `SwitchDialog`; `SmsCompact` is FD-45's phone rows; 422 hits with FD-69's `hitWords`). Built from 17:17
    (implementer · sonnet · high, `af171868ebe46b609`, about 243K); handed back at 18:31 (`report.md`): `80546d6`, 2
    commits, 14 files (+1638), all in `web/src/features/campaigns/`, red then green, shots in `F/screens/`. One check
    red: FD-74's `visibility/model.test.ts:183` expects `/campaigns` to open SEO, and SMS now registers first (order
    1); the orchestrator's one-line test commit by the 18:34 ruling (Decisions). The orchestrator's test-only commit
    `d8e592c` (red at `80546d6` on its own assertion, 1 failed | 10 passed; green, 11). Review from 18:46 on consult
    53's `review-brief.md` (18:41: reviewer · sonnet · high, fresh, `af09c4da8c1927976`, at `d8e592c` against
    `8b17b96`; no review merge, since main's merges touch none of its paths; all 16 shots opened; plants p1 the
    cadence filter, p2 the view's admin forced, p3 held out the stale-read guard) → `review.md`. At most one round,
    by message to the implementer if its notice is under about 120K.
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
    hour) go to the SEC review brief. Consult 53 (18:44, the brief's new section "Consult 53"): Q1 is the
    implementer's wording, word for word; gap 1: `030` changes in place, `ad_leads` gains `greeting_name` and
    `locale`; gap 5: a lead reconcile finds more than 10 minutes late is stored `late`, keeps its thread, note,
    event, attribution and web request, and is never texted; gaps 2-4 and 6-9 go to the SEC review brief. Part 3
    (item 0: Q1 and gaps 1 and 5; then items 1, 2 and 5): gp · opus · high, fresh, on `ad39deb` with main merged in
    (typecheck under the lock), at a free slot. Part 4 (items 3 and 4, the delivery and the simulator, with its shot)
    at Part 3's hand-back. Then one SEC review (5 runs, the PM's brief), at most two rounds.
  - **FD-139** (M5 chore, std; `task/fd-139` in `fd-139` from main `ae96706`): the web's DOM test environment (the
    user's 18:09 "test browser ok"; consult 53's brief `.agents/FD-139/brief.md`): jsdom, @testing-library/react and
    @testing-library/dom as exact-pinned web devDependencies, each the newest at least 14 days old, by one online
    `pnpm add`; DOM tests opt in per file; its first tests are FD-65's single fetch and FD-104's m4. From 18:36 on
    implementer · sonnet · high (`a50b2f3c1f47cfa99`), one stage, no rig → `report.md` (saved by the orchestrator).
    Handed back at 18:45 (about 102K; `report.md`): `a89e66e`, 3 commits, 4 files (+555/-6): jsdom 30.1.3,
    @testing-library/react 16.3.3 and @testing-library/dom 10.4.2 pinned (each 14 or more days old, none with an
    install script); the lockfile only adds, bar re-keyed vitest and openai peers; `PatientCalls.dom.test.tsx` and
    `LifecycleMap.dom.test.tsx`, 4 titles; web 97 files, 760. Review brief from a PM consult. Its lockfile lands on
    main; each running branch runs `pnpm install --frozen-lockfile --offline` after its close merge, before the
    typecheck.
  - **FD-140** (M5 chore, SEC; `task/fd-140` in `fd-140` from main `ae96706`): the deploy files, moved out of FD-88
    by consult 53 (`.agents/FD-140/brief.md`): `Dockerfile`, both compose files, `.dockerignore`, `.env.example` and
    a new `server/src/deploy.test.ts`. One image, two services: the mocks on an internal network only, with one
    loopback tunnel port; the app on `dokploy-network` with routers for `PUBLIC_HOST` and `SITE_HOST`; node 24.22.0
    images. Checked here by a red-first test, `docker compose config`, a build and a smoke run as project
    `fd140smoke`, torn down; this machine's 16 other containers are never touched. From 18:40 on gp · opus · high
    (`aeeb377593ede75b3`), one stage → `report.md` (saved by the orchestrator), ending with deploy notes. It never
    deploys, pushes or calls Dokploy. Then one SEC review.
  - Shared rules for every M5 brief: `.agents/PM/m5-common.md`.
  - **PM consult 53** from 18:13 (gp · opus · max, `a78b6da6b6d27e594`; `.agents/PM/consult-53-brief.md`): FD-138's
    review brief (and FD-72's at its hand-back), FD-78's brief before FD-77's squash, the user's 18:09 decisions as
    tasks (the deploy files, the DOM test environment, the routine-refusal hand-off), the plan rows. Written so far:
    FD-138's review brief (18:20), FD-137's amendment (18:25), FD-78's brief (18:29: five parts on one branch, Part 1
    at FD-77's squash, Part 5 also after FD-72's squash). Still to come: FD-72's review brief, Q1 for FD-73, the
    DOM-test-environment and deploy-files briefs, the plan rows. Consult 52 (17:31-18:08) closed: `consult-52.md`;
    its plan rows 1-11 landed on main.
  - Watchdog `brl3e51fr` (14:26, cap 5 h: restart at 19:26): `bash .agents/watchdog.sh` wakes on a 45-minute stall of
    a task in `.agents/watch.list`; edit it as tasks move.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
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
| FD-72 | Campaigns: SMS view and live chat | review | 2026-11-13 17:14 | |
| FD-73 | Mock ads; paid ads, speed-to-lead and attribution | active | 2026-11-13 17:03 | |
| FD-74 | Mock visibility; SEO·GEO·AEO·AIO | done | 2026-11-13 15:38 | 2026-11-13 17:00 |
| FD-75 | Content library, generation and approval | done | 2026-11-13 12:38 | 2026-11-13 15:27 |
| FD-76 | Content calendar and automations | done | 2026-11-13 15:57 | 2026-11-13 17:24 |
| FD-77 | Mock social; connected accounts; comments and DMs to the inbox | done | 2026-11-13 15:38 | 2026-11-13 18:44 |
| FD-134 | A crown candidate on every demo date (PM consult 48) | done | 2026-11-13 13:41 | 2026-11-13 15:01 |
| FD-135 | Picks: reschedule with no visit gives way; ordinals follow the order shown | done | 2026-11-13 16:41 | 2026-11-13 17:43 |
| FD-136 | Emergency with no time left; a refused completion goes back to the model | done | 2026-11-13 17:43 | 2026-11-13 18:31 |
| FD-137 | The model's replies in plain text: `*` lines become dashes, `**` pairs go (consult 10, Q1) | active | 2026-11-13 18:34 | |
| FD-138 | Outcome guarantees: a narrow "we guarantee" list in the guarantee key (consult 10, Q3) | review | 2026-11-13 17:57 | |
| FD-139 | DOM test environment for the web: jsdom and Testing Library (the user's 18:09 answer) | review | 2026-11-13 18:36 | |
| FD-140 | Deploy files for the app and the mocks (moved out of FD-88; the user's 18:09 hosting answer) | active | 2026-11-13 18:40 | |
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
- 2026-11-13 18:09-18:10 · The user answered three Needs-you items: hosting ("hosting: server: 91.107.180.92,
  dokploy2 api key: …, do the most logical way"); the DOM test environment ("test browser ok"); and a refused routine
  booking ("also for dentrix not having a booking slot, do the most logical way"). Rulings in Needs you. The deploy
  plan: PM consult 53 briefs the deploy files (two services, app and mocks, from one image; SEC, deploy/infra); the
  orchestrator checks the Dokploy API read-only, and pushes and deploys only on the user's go.
