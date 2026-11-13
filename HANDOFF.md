---
status: active
phase: FD · M7: FD-102 Part 3 and FD-83 Part 4 build; FD-79's review; PM consult 59; deployed to Dokploy2 (temporary hosts); the plants run
next: FD-79's review verdict, then its fix round (B0); FD-102 Part 3's and FD-83 Part 4's hand-backs; the plants run's hand-back with the seven stale plants and the widened plants test; a real domain when the user wants one
tests: server 2996 | 3 todo · tests 20 · web 810 (full gate 99, 2026-11-14 00:09)
hosting: dokploy:medical-revops/medical-revops-hrltqo
live: https://revops-app-27f2e4-91-107-180-92.traefik.me
updated: 2026-11-14 02:38 +04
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
- **Main is green: full gate 99 passed at 00:09** on `6427487`, FD-78's close, whose code tree main carries as
  `50119b7` (server 2996 passed | 3 todo in 386 files, tests 20, web 810 in 105; 6 min 27 s). FD-78, the demo history
  generator, is merged. **Every M5 task is merged:** FD-143's squash `aa0fb07` is M5's last merge. M5's and M6's
  plants gate is the plants run (from 21:34 at `36c3874`), whose step 5 tops up at main's commit, `aa0fb07` or later,
  when its run ends. **The deploy files are on main** (FD-140) and deployed (next bullet).
- **Deployed** (the user's go at 01:41; first deploy 01:48-01:49 of main `8b1b2d2`, pushed to `origin` with 393
  commits): the staff app https://revops-app-27f2e4-91-107-180-92.traefik.me and the hosted site
  https://revops-site-27f2e4-91-107-180-92.traefik.me (temporary traefik.me hosts; the user's real domain comes
  later). Sign-in: owner `owner`, the password in Dokploy's Environment tab and in the git-ignored `.env.prod` (mode
  600, also the copy of `SETTINGS_KEY`). Dokploy2 project `medical-revops` (`S_dZR0xhVjA8UZqx938sr`), compose
  `D_Qt0RgmOOZFXeO5Vs66f` (`medical-revops-hrltqo`), GitHub source `main`, auto-deploy off: each later push and
  deploy waits for the user's go. **Tested 01:49-01:56, all passing** (the list: archive, "Moved 2026-11-14 02:38",
  and commit `60902f8`). **Open:** both hosts serve Traefik's self-signed certificate (traefik.me is not on the
  Public Suffix List), so a desktop browser clicks through once, and the service worker, the installable app and push
  need a real domain; FD-140's m3, the egress probe and the Docker version, need the host (no SSH alias here); FD-88:
  the README's Deploy section still describes Prima's project. IndexNow: not applicable (no real domain).
- **Real-model budgets** (FD-36; the user ratified 120 for Part A and 250 for Part B): Part A has 51 left and Part B
  151, after the moment-1 rerun's 10 calls (15:53). Spend beyond them is never the PM's or the orchestrator's to
  decide.
- **In flight** (6 slots from 16:49, after two load-forced gate re-runs in an hour; at most 5 building agents, with a
  load gate): FD-102 Part 3 and FD-83 Part 4 (building), FD-79's review and the M5 and M6 plants run (reviewing), and
  PM consult 59: 5 of 6. Every agent's heavy runs take the gate lock. The orchestrator runs no local tests while a
  gate holds the lock.
  - Shared rules for every M5 brief: `.agents/PM/m5-common.md`.
  - **FD-79** (M7, std; `task/fd-79` in `fd-79` from `50119b7`; `.agents/FD-79/brief.md`, PM consult 57): Reports,
    live operations, in two parts, each an implementer · sonnet · high. **Part 1 done 01:47** (`2189ed6`;
    `report-part1.md`) and **Part 2 done 02:23** (`80fc960`; `report-part2.md`): the branch is 39 files +3498/-4, and
    each part's checks passed as its report gives them (the parts' lines: archive, "Moved 2026-11-14 02:38").
    **Review from 02:34** (reviewer · sonnet · high, fresh; `review-brief.md`, PM consult 59 at 02:32; no review
    merge, main gained only HANDOFF) → `review.md`. **B0 ruled blocking, so one fix round is certain:** the reports
    route loads on demand (FD-79's import line in `routes.tsx` becomes a `lazy()` line, its two route lines wrap the
    page in `Suspense`; the entry chunk within 10 KB of 983,055 bytes, recharts only in the reports chunk). Accepted
    as built: the callout, `ChartTooltip`'s type (a plan row), the tile links (inbox filters to FD-89's list), the
    `rpt-` prefix (a collision guard to FD-86's list), Sparkline untested (FD-80 tests it). Plants p1, p2 and p3
    (held out). Shared files (`nav.ts`, `routes.tsx`, `routes/index.ts`, `contracts.ts`, `access.ts`,
    `.gitattributes`) merge with the union driver.
  - **FD-83** (M7, SEC; `task/fd-83` in `fd-83` from `50119b7`; `.agents/FD-83/brief.md`, PM consult 56): the
    integrations screen, and every LLM key in FD-11's encrypted store, in four parts on one branch, each a fresh gp ·
    opus · high: 1 keys and models; 2 the screen's server; 3 the network edges; 4 the web, with shots on rig ports
    3983, 4983 and 5983. **Parts 1-3 done** (`8900f25` 01:29, `91c7bf9` 02:05, `bf7cc88` 02:30; `report-part1.md` to
    `report-part3.md`), each part's checks passing as its report gives them (the parts' lines: archive, "Moved
    2026-11-14 02:38"); plants 1-10 committed, unrun. Main merged as `7fc1867` before Part 3 (docs only; main has not
    moved since). **PM consult 59's Part 4 notes** (02:36, `part4-notes.md`, which win over the brief): decision A
    accepted, `mock_voice` exempt from the live-call refusal as from the dial (plan L11248, consult 41's 9.3; a plan
    row records it). Items first, each red first: 1 the model Check answers an error class only (Part 2's gap 7, the
    hard rule: `llmErrorClass` in `llm/index.ts`, `CheckResult` narrowed, the screen's words per class in
    `errorLabel`); 2 a contract tool a listing leaves out keeps its row and its block (Part 2's edge); 3 the two
    plants Part 2 broke (`connectors.plants.json` `tester-deadline-removed` and `contract-check-ignores-missing`, 0
    matches in `registry.ts` since `91c7bf9`) re-anchored; then the brief's web. **Part 4 from 02:38** (gp · opus ·
    high, fresh, at `bf7cc88`) → `report-part4.md`. **For the SEC review's brief** (PM consult 59 records them in
    `review-notes.md`): Part 2 wrote its code before its tests (each red is one line of its own code switched off,
    `F/scratch/part2-red.py`); the `integration.models` audit splits its task list over several entries (the
    64-character cap); Part 3 put six existing voice tests' fictional callers on the allowlist, and its "before any
    connect" title spies on `net.Socket.prototype.connect`; the four tries' shared `timeoutMs` is untested; the
    tester's and index tests' provider responses are typed from the SDK's parse shapes, not captured;
    `routes/integrations.test.ts` unregisters the real LLM testers; `demo/history/cli.ts:67` changed one line
    (`initSettings(db)`) inside FD-102's folder, so check it at both merges. Never beside FD-85 or FD-87. Then its
    SEC review (brief from a PM consult at Part 4's hand-back), at most 2 rounds.
  - **FD-102** (M7, std; `task/fd-102` in `fd-102` from `1bffce6`; `.agents/FD-102/brief.md`, PM consult 58): the
    demo history for Growth (website, ads, reputation, content, social), in four parts, each an implementer · sonnet
    · high. **Parts 1 and 2 done** (`a558cc4` 01:33, `407cce5` 02:14; `report-part1.md`, `report-part2.md`), each
    part's checks passing as its report gives them (the parts' lines: archive, "Moved 2026-11-14 02:38"). One red
    title at Part 2's tip, FD-78's `planners.test.ts` › "the planners are the four parts, in the plan order", which
    Part 3 replaces. Ads over 91 days: L 105, B 32; cost per booked patient $1,074 (Sep), $275 (Oct), $232 (Nov),
    which Part 3's report explains by month. **PM consult 59's notes** (02:28, `part3-notes.md`, which win over the
    brief): Part 3 moves FD-78's run test onto the growth rig with floors over 0 (Q1); `growth` stays optional (Q2);
    no speed-to-lead run rows, ruling 13 amended (Q-A); the planners title becomes nine keys in the commit adding
    Part 3's three lines (Q-B); one invented person per number (`personOf`, a new `growth.test.ts` title); `run.ts`'
    `planPart` is `growth.ts`' `replay`; both long `beforeAll`s stand. Main merged as `bee026e` (docs only). **Part 3
    from 02:30** (implementer · sonnet · high) → `report-part3.md`. For the review: `growthRun.test.ts`'s `beforeAll`
    runs three 28-day histories (15 s, a 180 s hook timeout); a resumed run whose ads read fails plans with `ads:
    null`. Part 4 at Part 3's hand-back, after main is merged in: the web notes, FD-78's m4 and the shots on rig
    ports 3902, 4902 and 5902. Its one shared file is the union `demo/history/parts.ts`. Never beside FD-85 or FD-87.
    Then one review (reviewer · sonnet · high, brief from a PM consult at Part 4's hand-back), at most one round.
  - **The M5 and M6 plants run** (reviewer · sonnet · high, fresh; `.agents/M5/plants-run-brief.md`, PM consult 56)
    from 21:34 at `36c3874`: every committed plant (574 in 27 files) run on main in its own worktree `m5-plants`, in
    chunks of at most 8 under the lock with 20 s between holds; about 3 to 4 h → `.agents/M5/plants-report.md`.
    `touch .agents/M5/plants-run.pause` stops it before its next chunk; it resumes from `plants-run.log`. It tops up
    at main's commit when it ends. A missed plant's ready test, or a stale plant's new entry, is landed by the
    orchestrator's test-only commit. The watchdog does not watch it (its folders are not FD-N). **Seven committed
    plants are stale on main** (the orchestrator's count over all 580 at 02:31, after FD-83 Part 3's report): their
    `find` occurs 0 times (`booking` `not-bookable-handoff-removed`, `channels`
    `registry-member-added-by-augmentation`, `content` `content-excerpt-keeps-hit-sentences`, `emergency`
    `em09-emergency-ignores-reply-window`, `social` `social-imports-while-routing-off`, `whatsapp`
    `trigger-without-debounce`) or twice (`gate` `rr-second-stop-keeps-old-time`). `devtools/plants.test.ts` checks
    only some plants files. They go with this run's hand-back, with `devtools/plants.test.ts` widened so every plants
    file's `find` occurs exactly once (red first on these seven), as one test-only change (PM consult 59).
  - **PM consult 59** (gp · opus · max) from 02:17: `.agents/PM/consult-59-brief.md` → `consult-59.md` (PM consult
    58's closed bullet: archive, "Moved 2026-11-14 02:38"). Written: FD-102 Part 3's notes (02:28), FD-79's review
    brief (02:32) and FD-83 Part 4's notes (02:36). To come: FD-83's SEC-review notes
    (`.agents/FD-83/review-notes.md`), the ads figures, plan rows (decision A's among them), and its decisions-log
    line. Ruled for the orchestrator: the seven stale plants and a widened `devtools/plants.test.ts` (every plants
    file's `find` occurs exactly once, red first on main's seven) land as one test-only change at the plants run's
    hand-back.
  - Watchdog (restarted 00:27 after its 5-hour cap; cap again at about 05:27): `bash .agents/watchdog.sh` wakes on a
    45-minute stall of a task in `.agents/watch.list`; edit it as tasks move.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1). If main's lockfile
    changed since a branch's base, the branch runs `pnpm --dir <W> install --frozen-lockfile --offline` under the
    lock after merging main, before its typecheck or gate.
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
| FD-73 | Mock ads; paid ads, speed-to-lead and attribution | done | 2026-11-13 17:03 | 2026-11-13 21:09 |
| FD-74 | Mock visibility; SEO·GEO·AEO·AIO | done | 2026-11-13 15:38 | 2026-11-13 17:00 |
| FD-75 | Content library, generation and approval | done | 2026-11-13 12:38 | 2026-11-13 15:27 |
| FD-76 | Content calendar and automations | done | 2026-11-13 15:57 | 2026-11-13 17:24 |
| FD-77 | Mock social; connected accounts; comments and DMs to the inbox | done | 2026-11-13 15:38 | 2026-11-13 18:44 |
| FD-134 | A crown candidate on every demo date (PM consult 48) | done | 2026-11-13 13:41 | 2026-11-13 15:01 |
| FD-135 | Picks: reschedule with no visit gives way; ordinals follow the order shown | done | 2026-11-13 16:41 | 2026-11-13 17:43 |
| FD-136 | Emergency with no time left; a refused completion goes back to the model | done | 2026-11-13 17:43 | 2026-11-13 18:31 |
| FD-137 | The model's replies in plain text: `*` lines become dashes, `**` pairs go (consult 10, Q1) | done | 2026-11-13 18:34 | 2026-11-13 20:06 |
| FD-138 | Outcome guarantees: a narrow "we guarantee" list in the guarantee key (consult 10, Q3) | done | 2026-11-13 17:57 | 2026-11-13 18:54 |
| FD-139 | DOM test environment for the web: jsdom and Testing Library (the user's 18:09 answer) | done | 2026-11-13 18:36 | 2026-11-13 19:42 |
| FD-140 | Deploy files for the app and the mocks (moved out of FD-88; the user's 18:09 hosting answer) | done | 2026-11-13 18:40 | 2026-11-13 20:29 |
| FD-141 | Campaign tabs' tests: FD-72's review m1 and m2, test-only (consult 53) | done | 2026-11-13 19:44 | 2026-11-13 20:14 |
| FD-142 | Guarantee follow-ups: FD-138's review m1, m3 and m4 (consult 55) | done | 2026-11-13 20:50 | 2026-11-13 21:29 |
| FD-143 | Deploy files' follow-ups: `PUBLIC_URL` pinned, no merge keys, one token rule (consult 55) | done | 2026-11-13 21:15 | 2026-11-13 23:20 |
| FD-144 | Campaign tabs' staff tests: every failing view, trigger cards, the admin's fetches, paid ads (consult 55) | done | 2026-11-13 21:18 | 2026-11-13 21:39 |
| FD-145 | The crash reapers: a dead process's `posting` post retried, an unsubmitted automation draft submitted, an idle tick reads no consent (consult 56) | done | 2026-11-13 21:29 | 2026-11-13 22:56 |
| FD-146 | FD-73's follow-ups: strict ad-lead webhook events, a webhook bucket that unsigned requests cannot fill, the mocks' stale `ad.lead`, FD-70's m8 (consult 56) | done | 2026-11-13 21:48 | 2026-11-13 23:33 |
| FD-147 | Reaper and log-check follow-ups: a failed post says who tries it again, the reaper's refused draft tested, three never-logs checks bounded (consult 57) | done | 2026-11-13 23:25 | 2026-11-13 23:57 |
| FD-78 | Demo history generator: conversations, calls, workflows | done | 2026-11-13 18:46 | 2026-11-14 00:09 |
| FD-102 | Demo history for Growth: website, ads, reputation, content | active | 2026-11-14 00:27 | |
| FD-79 | Reports: live operations | active | 2026-11-14 00:11 | |
| FD-80 | Reports: roadmap KPIs | todo | | |
| FD-81 | Setup checklist | todo | | |
| FD-82 | Help centre | todo | | |
| FD-83 | Integrations screen; LLM keys in the store | active | 2026-11-14 00:11 | |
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
- Guarantee follow-ups: FD-138's review m1, m3 and m4 merged as FD-142 (`41be67f`). Open, for FD-89 or a chore that
  touches `detect.ts` first (PM consult 56): FD-142's review m1, "money back guarantee" without the hyphen and the
  plural "money-back guarantees" have no hit; add both forms to the guarantee phrases, with a test each.
- Log-check flake (gate 96's run 1): FD-147 bounds the three exposed checks (PM consult 57). **Open:** the wide fix,
  `captureLogger().text()` (`server/test/helpers.ts:164`) without pino's own `time`, `pid` and `hostname`, goes to
  the first task that edits `helpers.ts` after FD-83's close (FD-78 and then FD-83 hold it), else FD-89 (plan row 8).
  FD-147's review m2: the narrowed `555` check passes a re-spaced number (`555 0142`); the wide fix covers it too.
- FD-78's review minors (PM consult 58, 23:56), open: m3 to FD-86's follow-ups (`todayNotice` sits between
  `demoStrip`'s doc comment and `demoStrip`, `today/model.ts:232-236`); m4 to FD-102 Part 4 (untested:
  `useDemoNotice` swallowing a failed fetch, and `SmsTab` showing the note). Closed: m1 and m2 in FD-78's squash
  `50119b7`, m5 and m6 in FD-102 Part 1 (archive, "Moved 2026-11-14 02:38").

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
- 2026-11-14 00:27 · PM consult 58 (`.agents/PM/consult-58.md`): FD-102 (std) in 4 parts (`.agents/FD-102/brief.md`;
  Part 1 at `1bffce6` beside FD-79 and FD-83 Part 1). History posts no review reply (the mock's seeded replies give
  the 24 h share) and writes no booking: booked ad leads ride FD-78's assistant SMS bookings, `routesOf` unchanged.
  Ad leads come from lead-form spend, 30 % book, and leads follow the supply. Leads that do not book get a follow-up
  run exited `replied`. Plan rows 1-12 committed as `74dc785`.
- 2026-11-14 01:42 · The user answered the last two Needs-you items: "use a temp url for it , also ok for push and
  deply and test". So the first deploy uses a Dokploy-generated host (no custom domain yet; a browser warning is
  accepted if the host gets no trusted certificate), main is pushed to `origin`, deployed to Dokploy2 and tested
  there. The orchestrator does it in-session (agents never read `.env` or `.env.deploy`), touching only this
  project's Dokploy project and containers.
