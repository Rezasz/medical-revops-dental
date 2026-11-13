---
status: active
phase: FD · M5: FD-74 merged (gate 81); the env seam and the stop-loop fix on main; FD-73 Part 1 and FD-135 build; FD-76 to review, FD-77 to its SEC review
next: FD-76's review and FD-77's SEC review, main merged in first; FD-73 Part 1's and FD-135's hand-backs; FD-136's and FD-72's briefs from the PM
tests: server 2749/2752 (3 todo) · e2e 20/20 · web 752/752 (2026-11-13, full gate 81)
updated: 2026-11-13 17:03 +04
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
The run is autonomous and multi-agent. The user delegated decisions on 2026-11-10 07:00, and since 2026-11-11 00:37
a PM agent decides each dispatch (Decisions). The progress article is in Next steps 6. Spec-phase reports are in
`.agents/FD-spec/`.

In flight. Each task works in `.claude/worktrees/fd-<n>` on `task/fd-<n>`; its briefs and logs are in
`.agents/FD-<n>/`: `report.md` and `progress.md` for the implement stage, `review.md` and `review-progress.md` for
its review.
- **Main is green: full gate 81 passed at 17:00** on `8746321`, FD-74's close, whose code tree main `9b30f5b` has
  (server 2749 passed | 3 todo, tests 20, web 752; 7 min 20 s; its first run timed out once under load). Since then,
  two quick-gated commits: the env seam `9950eba` (server typecheck; `env.test.ts` and `mocks/runbooks.test.ts`, 17
  of 17) and the stop-loop fix `0532543` (server typecheck; `shutdown.test.ts`; its review APPROVED, plants 3 of 3).
  The next close's full gate covers both. M6's milestone gate is full gate 72 plus every plants file, which waits for
  a lull (consult 48).
- **Real-model budgets** (FD-36; the user ratified 120 for Part A and 250 for Part B): Part A has 51 left and Part B
  151, after the moment-1 rerun's 10 calls (15:53). Spend beyond them is never the PM's or the orchestrator's to
  decide.
- **In flight** (6 slots from 16:49, after the second load-forced gate re-run within the hour, FD-104's at 15:50 and
  FD-74's at 16:49; at most 5 building agents, with a load gate): FD-135 and FD-73 Part 1 (2 building) and PM consult
  51. Next: FD-76's review and FD-77's SEC review, main merged into each first. The orchestrator runs no local tests
  while a gate holds the lock.
  - **FD-77** (M5, SEC; `task/fd-77` in `fd-77` from the seam `cc0b04d`): Part 1 handed back at 16:27
    (`a989e23d57a9f64f8`, about 230K; `report-part1.md`): `e70e6bd`, 10 commits, 50 files (+3702/-14), red then
    green; checks green but one expected red, `mocks/runbooks.test.ts`, which main's `7c32aed` fixes at the merge
    (server 1463 of 1464 in 153 files, web 27, tests 20, far-date clock 59; 6 plants written, not run). For consult
    51: gap 4 (routing turned back on backfills 7 days, which may hold items that came while it was off), gap 5
    (`social_posts.item_id` ON DELETE CASCADE), gap 12 (a `posting` row left by a crash is never re-claimed); gap 8
    expects a conflict with FD-74 on `connectors/seedRoles.test.ts:31`. Part 2 handed back at 16:47
    (`a77998c18a93d7bd4`, about 175K; `report-part2.md`): `ebb1c01`, 4 commits, 18 files under
    `web/src/features/{social,content,inbox}` (+1042/-48), red then green; checks green (server 115 in 16 files, web
    112 in 16, the cycle scan's 3 SCCs as at base); rig 16:39-16:45, torn down; console clean. Its gaps for the SEC
    review brief: Due leaves out a network with auto-publish on (a card can read Due for up to a minute); the hidden
    flag is server-only, so Hide comment shows again after a reload (409 `already_hidden`); a new
    `social/social.css`; read-only imports from `features/workflows/SwitchDialog`. Next: the SEC review on the PM's
    brief. Consult 51's SEC review brief is ready (17:02, `review-brief.md`: gp · opus · high, fresh, 5 plant runs
    with p5 held out, no app run, at most 2 rounds; `<MERGE>` and `<MAIN>` filled at the merge, which follows the
    brief's check 12).
  - **FD-135** (M5, std; `task/fd-135` in `fd-135` from FD-69's squash `f83c166`): picks, a reschedule with nothing
    to move giving way to a booking hint, and an ordinal following the order shown (consult 9's 2a and 2b). From
    16:41 on implementer · sonnet · high (consult 51's `brief.md`, one stage, no rig) → `report.md`. Then one review
    (reviewer · sonnet · high, 3 plants, 1 held out; its brief from the next consult) and at most one fix round.
  - **FD-76** (M5, std; `task/fd-76` in `fd-76` from `de79ce7`): Part 1 handed back at 16:25 (`ade16e9601adaa138`,
    about 190K; `report-part1.md`): `5730fea`, 4 commits, 34 files (+2504/-16), red then green; checks green (server
    475 in 63 files, web 23, tests 20, far-date clock 56). Two points for consult 51: `043_content_automations.sql`
    writes `ON DELETE SET NULL` on the claim's `item_id`, which the contract lacks (a declined draft's delete would
    otherwise fail on the key, a 500); and tests added to FD-75's `generate.test.ts` and `routes.test.ts` for m7's
    callers. Part 2 handed back at 16:38 (`a966e3f938ba178f6`, about 120K; `report-part2.md`): `c6e9fb9`, 2 commits,
    8 files (+960/-2), red then green; checks green (web 50 in 13 files, server 166 in 27); 12 shots looked at,
    console clean but the deliberate 429. Its points for the review brief: FD-75's `content/model.test.ts` tab line
    filtered to `library` (FD-77 also edits that file); "last run 2 h ago"; the ready chip hidden at 0; no local
    cool-down on Run now. Consult 51's review brief is ready (`review-brief.md`, 16:47; `<MERGE>` in three places;
    its check 5 holds a `stop()` that can reject as blocking until the stop-loop fix lands): main goes in after
    FD-74's squash and that fix, then the review (reviewer · sonnet · high, 3 plants, 1 held out). At the second of
    FD-76's and FD-77's merges, `web/src/features/content/model.test.ts` L122-123 takes FD-77's lines (tabs picked by
    key), not both sides.
  - **FD-73** (M5, SEC; `task/fd-73` in `fd-73` from main `9950eba`, the env seam): paid ads in parts on one brief
    (`.agents/FD-73/brief.md`, consult 51), each gp · opus · high. Part 1 (the tool contract
    `integrations/contracts/ads.ts`, `mocks/ads/`, the role and seed lines) from 17:03 → `report-part1.md`. Part 2
    (the server's `ads/`) at Part 1's hand-back, main merged in first. Part 3 (the Paid ads tab, the top-ads
    automation, shots) after FD-74 and FD-76 merge, with the outbox delivery and the simulator's Ad lead tab if FD-77
    has merged, else those in a Part 4 at FD-77's merge. Then one SEC review (5 runs, the PM's brief), at most two
    rounds.
  - Shared rules for every M5 brief: `.agents/PM/m5-common.md`.
  - **PM consult 51** from 16:23 (gp · opus · max, `ae51dd78d77ef85c5`; `.agents/PM/consult-51-brief.md` →
    `consult-51.md`): by message so far, FD-69's minors (16:28), FD-74's and FD-76's points and FD-135's brief
    (16:41), FD-73's brief and the env seam (16:46), FD-76's review brief (16:47). Asked next: FD-77's SEC review
    brief, consult 10's relay block folded into FD-136's brief and the plan, FD-72's brief, and M6's plants at a
    lull.
  - Watchdog `brl3e51fr` (14:26, cap 5 h: restart at 19:26): `bash .agents/watchdog.sh` wakes on a 45-minute stall of
    a task in `.agents/watch.list`; edit it as tasks move.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- PM consults 1–49 (each fresh, on its charter `.agents/PM/charter.md`): `.agents/PM/consult-N.md`. Plan amendments:
  `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling
  10), the orchestrator's gates included.

- **Merged.** Each merged task is done in Tasks, and its merge commit's body has its report and gate. Earlier merges:
  the archive's "Moved" sections.
  - 2026-11-13, each on its close gate, which stands as that full gate (earlier: archive, "Moved 2026-11-13 15:40"
    and "Moved 2026-11-13 11:47"): FD-68 `6b89f89` (15:09; 76), FD-75 `bb2b8a9` (15:27; 77; plan amendment 6
    `991a17d`); the seam `cc0b04d` (15:37; 78; no task; PM consult 50; its review is an item of FD-74's); FD-104
    `49790ae` (16:06; 79, its re-run; close gate 1 red on FD-70's racy test); FD-70's reviews-outbox test fix
    `43a20bd` (16:06; FD-69 `f83c166` (16:41; 80, its SEC close; fix round 1 of 2, re-review 1 APPROVED); FD-74
    `9b30f5b` (17:00; 81 on its second run; std, fix round 1, B2's plants caught by the resumed reviewer); PM consult
    50; its review `.agents/reviews-wait/review.md`); the e2e clean-log fix `cdeb8fd` (15:02; no task; PM consult 49,
    ruling 1; its review `.agents/e2e-clean-log/review.md`).

Next steps:
1. As each agent returns, save its hand-back to the path above. The PM's charter and `state.md` set each next
   stage's agent, model and effort (fix rounds by SendMessage under ~120K, re-reviews by resuming the reviewer under
   ~400K); a clean hand-back whose next stage is queued goes ahead without a consult.
2. On approval: merge main in, run the close gate under the lock (`.agents/FD-N/close-gate.sh`), then `git merge
   --squash` into main with the report, review and gate in the body and `Task: FD-N` last; remove the worktree
   and branch.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 7 agents, 5 of them building (the user and the orchestrator, 2026-11-13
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
| FD-129 · manual | The real-model rerun: Demo 1 Part A, Demo 2's Monday night (M3a, M4) | review | 2026-11-13 11:46 | |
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
| FD-72 | Campaigns: SMS view and live chat | todo | | |
| FD-73 | Mock ads; paid ads, speed-to-lead and attribution | active | 2026-11-13 17:03 | |
| FD-74 | Mock visibility; SEO·GEO·AEO·AIO | done | 2026-11-13 15:38 | 2026-11-13 17:00 |
| FD-75 | Content library, generation and approval | done | 2026-11-13 12:38 | 2026-11-13 15:27 |
| FD-76 | Content calendar and automations | active | 2026-11-13 15:57 | |
| FD-77 | Mock social; connected accounts; comments and DMs to the inbox | active | 2026-11-13 15:38 | |
| FD-134 | A crown candidate on every demo date (PM consult 48) | done | 2026-11-13 13:41 | 2026-11-13 15:01 |
| FD-135 | Picks: reschedule with no visit gives way; ordinals follow the order shown | active | 2026-11-13 16:41 | |
| FD-136 | Emergency with no time left; a refused completion goes back to the model | todo | | |
| FD-78 | Demo history generator: conversations, calls, workflows | todo | | |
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

## Needs you
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks; the website also needs its own host name, `SITE_HOST`, with DNS and TLS). Not needed until the first deploy;
  the user (2026-11-13 03:24): the domain later.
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
- [ ] 2026-11-13 · Add a dev-only DOM test environment to `web` (jsdom or happy-dom, with @testing-library/react;
  fetched once from the registry, since installs run offline), so that a component's fetches can be unit-tested?
  (recommendation: yes, after M6, in its own chore task; FD-65's single fetch is its first test; FD-104's narrow
  lifecycle list, m4, joins it)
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
- [ ] 2026-11-13 · A routine booking Dentrix refuses (a cleaning, not an emergency): should the code also hand it to
  the Front Office at normal priority, as it now does for emergencies? PM: not now. FD-136 shows the refusal to the
  model, which then hands off as told. Say yes to add it to FD-136 (`.agents/PM/consult-49.md` §2.9).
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
- 2026-11-13 16:41 · PM consult 51 (by message): FD-135's brief is ready, cut at FD-69's squash. FD-74: m1, the
  seam's stop loop, is fixed in-session on main before FD-76 and FD-77 merge (a red-first test, the helper outside
  the union file `jobs.ts`, one std review); m3, m5, m6 and m8 accepted; m4 to FD-89; m7 stays a finding. FD-76 Part
  1: `ON DELETE SET NULL` and the extra FD-75 test lines kept. FD-76's crash window and FD-77's gap 12 go to one
  follow-up, crash reapers for content claims and social posting (std after M5).
- 2026-11-13 16:41 · The orchestrator, on consult 51's FD-74 ruling 1 (that the orchestrator run B2's two plants by
  hand at the close): only reviewers run plants, the orchestrator included (the user's rule; consult 49's condition 2
  went the same way). FD-74's reviewer, resumed (231K), runs the two plants at `024dad2` → `plants-b2.md`; a test
  green under its plant holds the close.
- 2026-11-13 16:42 · Consultant consult 10 (`.agents/consultant/consult-10.md`): (1) FD-137, std after FD-136: the
  model's own replies pass through a plain-text step on every channel before the outbound checks (a line-start `*`
  becomes `- `, `**` pairs go; nothing else); no prompt rule. (2) FD-136's texts amended: NONE_LEFT adds "Do not look
  for or offer other times." and both say "contact", not "call". (3) Outcome guarantees: a narrow en+es
  guarantee-word list in FD-27's guarantee key, std after M5, with named allowed phrases and a committed plant.
- 2026-11-13 16:47 · PM consult 51 (by message): FD-73 runs in parts on one brief, each gp · opus · high (the SEC
  floor). Part 1 now, behind an env seam on main, so FD-73 never edits `env.ts`, README or the runbooks. FD-73 also
  waits on FD-77 (the outbox and the simulator), so Part 3, or a Part 4, takes those. One SEC review (5 runs), at
  most two rounds. FD-76's review brief: SET NULL and the extra test lines kept, Part 2's three choices and Part 1's
  gaps accepted, the crash window a follow-up, the wider quote check accepted. At the second of FD-76's and FD-77's
  merges, `content/model.test.ts` L122-123 takes FD-77's lines. Check 5 holds a rejecting `stop()` as blocking until
  the stop-loop fix lands. The charter's ready-test line now reads as the resumed reviewer running the plants.
- 2026-11-13 16:52 · The orchestrator: FD-74's close gate timed out once under load (`crown.test.ts`, 16.3 s against
  15 s). That is the second load-forced re-run within the hour (FD-104's at 15:50), so the cap goes from 7 slots to 6
  (the user's 04:01 rule), at most 5 building. From now on the orchestrator runs no local tests while a gate holds
  the lock (its 10-file run overlapped this gate). The env seam, a patch the PM wrote, was read before it is applied.
- 2026-11-13 17:02 · PM consult 51 (by message): FD-77's SEC review brief (gp · opus · high, fresh, 5 plant runs with
  one held out, no app run, at most 2 rounds). Check 12, the merge: `seedRoles.test.ts`'s role line keeps every role
  in `CONNECTOR_ROLES`' order, the audit lists keep main's lines first, `content/model.test.ts` takes FD-77's lines.
  Gap 4: the backfill after routing comes back on is history (old DMs and comments imported, but no old DM gets an
  assistant turn or a send). Gap 5: an item holding a `published` social post is never deleted (409). Both are probed
  with ready tests, a miss blocking. Accepted: Part 1's gaps 1-3, 6, 7 and 9-11, and Part 2's gaps 1, 3 and 4. Known
  limits for FD-89's open list: gap 12 (with the crash reapers), gap 13 (inbox search uses `titleOf`), and Part 2's
  gap 2 (Hide comment shows again after a reload). The dark-theme chip contrast goes to FD-89's design pass.
