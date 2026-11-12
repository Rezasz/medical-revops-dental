---
status: active
phase: FD · M4 (workflows) under way; M3b closing (FD-93); M3a's manual run waits on the LLM key
next: FD-93 close gate 35 ‖ FD-119 extra round (consult 30) ‖ FD-50, FD-61 reviews ‖ FD-48, FD-57, FD-118 implement ‖ PM consult 30
tests: main 73c5618 green (full gate 34 on 4fc015d, FD-54's close, the same code tree) · server 1708 passed | 3 todo · tests 8/8 (smoke 2, e2e 6) · web 328
updated: 2026-11-12 07:28 +04
---

# Medical RevOps (dental) — HANDOFF

This repository is being pivoted from Lead Desk (Prima, real estate) into **Medical RevOps**, an AI front desk and
practice-operations product for dental practices; the first install is Atlantic Dental, on fictional patients, with
every external system mocked. Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md` (task index FD-1…FD-89; each task's contract is written
into it before its dispatch). Project rules: `CLAUDE.md`. Prima's own HANDOFF and archive:
`docs/archive/prima/`.

**`origin` is this product's own private repository, `Rezasz/medical-revops-dental` (2026-11-10 23:49). Prima's
`Rezasz/prima-lead-desk` is the remote `prima`, with its push URL disabled: never push to it, its `main` deploys
Prima's live app.**

## Resume here
The run is autonomous and multi-agent. The user delegated decisions on 2026-11-10 07:00, and since 2026-11-11 00:37
a PM agent decides each dispatch (Decisions). The progress article is in Next steps 6. Spec-phase reports are in
`.agents/FD-spec/`.

In flight. Each task works in `.claude/worktrees/fd-<n>` on `task/fd-<n>`; its briefs and logs are in
`.agents/FD-<n>/`. Each stage writes `<stage>-progress.md` and `<stage>-report.md`, and its hand-back is saved to
`<stage>-handback.md`; the implement stage drops the prefix.
- **Main is green: full gate 34 passed at 07:26** on `4fc015d`, FD-54's close, whose code tree main `73c5618`
  has (server 1708 passed | 3 todo, tests 8, web 328).
- **In flight** (6 slots: FD-50's and FD-61's reviews; FD-119's extra round, from consult 30; FD-48, FD-57 and
  FD-118):
  - **FD-93** (guardrail lexicon; SEC, M3b): re-review 2 APPROVED 07:25 (`rereview-2.md`: 49/49 file plants and
    5/5 own caught, baselines unchanged; m1, two test titles, a follow-up). Close: main merged in at `df3a1d0`,
    close gate 35 (a full gate, SEC) from 07:29, then the squash.
  - **FD-119** (keys, channel fallback; SEC, M4): re-review 1 CHANGES REQUIRED 07:18 (`rereview-1.md`): held-out
    h13 and h15 missed, both test-only, each with a ready test in `review-scratch/`; tip gate green 07:14 at
    `408fb9b`. Its extra round (granted by consult 4) waits on consult 30's
    `fix2-brief.md`; re-review 2 resumes the reviewer (`a522e66c99d1dbe5c`, 306K context).
  - **PM consult 30** from 07:26 (gp, opus, xhigh; `a0bd674fe7281838c`; trigger: FD-119's unclean re-review):
    `consult-30-brief.md` → FD-119's round first (`consult-30-early.md` marks it; a background waiter wakes the
    orchestrator), then `consult-30.md` with FD-51, FD-52 and FD-58's briefs.
  - **FD-48** (Play the night; `ac3ca91582a62c9e6`), **FD-57** (records requests, unsigned notes, approval queues;
    `ae0b3925ff8d000ee`) and **FD-118** (the exception card, form and diagram; `acc4ff1d018b951bc`): implementer, sonnet,
    high, from `73c5618` at 07:28, each in `fd-<n>` → `report.md`.
  - **FD-50** (Balance reminders) and **FD-61** (Reactivation, No-show, Speed-to-lead; M4): DONE 07:24 and 07:18
    (`report.md`, gates green; FD-61's Q1-Q3 to consult 30); reviews from 07:26 (reviewer, sonnet, high; FD-50
    `a28e81d26928f840a`, FD-61 `a682b71a821485634`) at their tips (`ae241b6`, `0e93433`), no merge → `review.md`.
  - **Queue** (PM consult 29; briefs in `.agents/FD-<n>/`; implement: implementer, sonnet, high; review: reviewer,
    sonnet, high, FD-48's on opus): FD-46 (after FD-119's merge) > FD-55 > FD-56 > FD-49 as
    slots free. Consult 31's trigger: consult 30 sets it.
  - Watchdog `b4r1fztby` (02:45, cap 5 h: restart at 07:45): `bash .agents/watchdog.sh` wakes on a 45-minute stall
    of a task in `.agents/watch.list` (`93`, `119`, `50`, `61`, `48`, `57`, `118`); edit it as tasks start and merge.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- **Next:** FD-93's close gate 35 → the squash; consult 30's early file → FD-119's extra round → re-review 2 →
  close → FD-46; FD-50's and FD-61's reviews; FD-48, FD-57, FD-118 → reviews.
- PM consults 1–29: `.agents/PM/consult-N.md`. Plan amendments: `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each consult trigger in its charter (`.agents/PM/charter.md`, narrowed 2026-11-11 18:56),
reading the charter, `state.md`, `decisions.md` and the last consult file.

- **Merged.** Each merged task is done in Tasks, and its merge commit's body has its report and gate. Earlier
  merges: archive, the "Moved" sections of 2026-11-11 01:46 and 2026-11-12 04:23, 05:55 and 06:34.
  - 2026-11-12, each on its close gate, which stands as that full gate: FD-43 `e2af120` (05:53; 29), FD-44
    `35ed146` (05:59; 30, SEC), FD-117 `be69e5d` (06:25; 31), FD-47 `1af0c72` (06:52; 32), FD-45 `c59c67c`
    (07:10; 33), the union and `.gitignore` chores and consult 29's plan amendments (`cb56174`), FD-54 `73c5618`
    (07:27; 34).

Next steps:
1. As each agent returns, save its hand-back to the path above. The PM's charter and `state.md` set each next
   stage's agent, model and effort (fix rounds by SendMessage under ~120K, re-reviews by resuming the reviewer under
   ~400K); a clean hand-back whose next stage is queued goes ahead without a consult.
2. On approval: merge main in, run the close gate under the lock (`.agents/FD-N/close-gate.sh`), then `git merge
   --squash` into main with the report, review and gate in the body and `Task: FD-N` last; remove the worktree
   and branch.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 6 build agents from FD-44's merge (PM consult 28; 5 before, on the
   weekly limit), in the PM's order and on its agents; re-read each file map against main first. FD-89 runs last.
5. Contracts: the plan (FD-1–FD-115; FD-89's at its dispatch). Dispatch orders: the plan's notes (M7: never
   FD-83, FD-85 and FD-87 at once); more: archive, "Moved 2026-11-11 10:55".
6. Articles (refresh only when the user asks; procedure: archive, "Moved 2026-11-10 22:47" and "Moved 2026-11-11
   19:02"): the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh, the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (data at 2026-11-11 16:40), and the prospect storyboard
   https://claude.ai/artifact/XL41tNhaRLLRsFTLcCfQCS (2026-11-12 03:30; 35 artboards, fictional names, private
   until shared).

After a restart every agent listed above is dead: check `git worktree list` and each `progress.md`; keep a finished
report, otherwise judge the partial diff in its worktree and re-dispatch or finish it.

Environment on the coding server (`/home/coder/projects/medical-revops-dental`, since 2026-11-11 00:42): the
archive's "Moved 2026-11-11 04:42" and "Moved 2026-11-11 07:15" hold its notes (permissions, volumes, install
speed, suite speed).
- Full gates run in the detached `.claude/worktrees/gate`: `git -C <it> checkout --detach <commit>`, then install,
  build and test under the gate lock.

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
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | review | 2026-11-12 03:37 | |
| FD-109 | Emergency path: the classifier behind a code card; the 911 past rule 3's conversion and the reply cap | done | 2026-11-11 17:08 | 2026-11-12 03:36 |
| FD-113 | Dataset tests inside the timeout: one generation or boot per test; mock reads byte-identical | done | 2026-11-11 17:18 | 2026-11-11 19:09 |
| FD-114 | Promises after a hand-off: a later hand-off's own clock; an unanswered emergency keeps its first reply | done | 2026-11-11 17:26 | 2026-11-11 19:20 |
| FD-115 | A later hand-off never moves an unanswered emergency off its team or below urgent | done | 2026-11-11 19:25 | 2026-11-11 19:39 |
| FD-116 | M3b review minors (FD-38, FD-39, FD-42, FD-94) | done | 2026-11-12 04:30 | 2026-11-12 05:21 |
| FD-117 | M3b review minors 2 (FD-40's refusal, invented names in tests) | done | 2026-11-12 05:46 | 2026-11-12 06:25 |
| FD-118 | Exception card, action form and workflow diagram (FD-54's web half) | active | 2026-11-12 07:28 | |
| FD-119 | Workflow keys with no free text; an opted-out channel falls to the other | fix | 2026-11-12 06:00 | |
| FD-94 | Macros | done | 2026-11-12 03:14 | 2026-11-12 03:57 |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | done | 2026-11-12 03:37 | 2026-11-12 05:59 |
| FD-45 | Workflows pages with live diagrams | done | 2026-11-12 06:00 | 2026-11-12 07:10 |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | todo | | |
| FD-47 | Recall workflow (call steps fall back to SMS) | done | 2026-11-12 06:00 | 2026-11-12 06:52 |
| FD-48 | Play the night | active | 2026-11-12 07:28 | |
| FD-49 | Treatment follow-up with reasons | todo | | |
| FD-50 | Balance reminders | review | 2026-11-12 06:53 | |
| FD-51 | Report engine and the morning huddle | todo | | |
| FD-52 | Treatment list, AR aging and weekly summary | todo | | |
| FD-53 | Mock eligibility, payer portals and referral network | done | 2026-11-10 09:58 | 2026-11-10 10:40 |
| FD-54 | Exception engine and eligibility | done | 2026-11-12 06:00 | 2026-11-12 07:27 |
| FD-55 | Prior authorization: AHCCCS and VA | todo | | |
| FD-56 | Referrals | todo | | |
| FD-57 | Records requests, unsigned notes, approval queues | active | 2026-11-12 07:28 | |
| FD-58 | Full Today, Pause all outreach, demo time controls | todo | | |
| FD-59 | ⌘K assistant: search and answers | todo | | |
| FD-60 | ⌘K proposals that run only after OK | todo | | |
| FD-61 | Reactivation, no-show and speed-to-lead workflows | review | 2026-11-12 06:53 | |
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
| FD-78 | Demo history generator: conversations, calls, workflows | todo | | |
| FD-102 | Demo history for Growth: website, ads, reputation, content | todo | | |
| FD-79 | Reports: live operations | todo | | |
| FD-80 | Reports: roadmap KPIs | todo | | |
| FD-81 | Setup checklist | todo | | |
| FD-82 | Help centre | todo | | |
| FD-83 | Integrations screen; LLM keys in the store | todo | | |
| FD-84 | Satisfaction survey after resolution | todo | | |
| FD-103 | Hand-logged staff calls | todo | | |
| FD-104 | Patient lifecycle map | todo | | |
| FD-105 | Model comparison over a test suite | todo | | |
| FD-85 | Mobile polish: bottom bar, sheets, More, quick actions | todo | | |
| FD-86 | Dark-mode audit and visual QA | todo | | |
| FD-87 | Demo reset | todo | | |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | todo | | |
| FD-89 | Final whole-branch security review | todo | | |

## Follow-ups
- Older open items, detail in the archive ("Moved 2026-11-11 12:05", "Moved 2026-11-12 03:31", "06:34", "06:41"
  and "07:14", and its "Open in this archive" list): FD-106's N2 (FD-64), FD-110's m3, FD-88's quoted-911 guard,
  FD-113's minor 2, FD-115's two (FD-58, FD-60), consult 27's paused outreach for a non-Atlantic install (FD-88,
  FD-89) and its `channels/status.ts` (FD-81), FD-94's `readablePhone` copies, consult 28's route patterns in
  request lines (a minors batch, else FD-89) and its SEC gate task before any real channel provider (FD-44's m7;
  FD-89 checks it), FD-117's minor 1.
- 2026-11-12 · FD-43's review (`.agents/FD-43/review.md`): the Tests page reads `?suite=` (finding 1);
  `ApiError` carries the response body (3; FD-46 owns it, PM consult 29); a render test for `Languages.tsx` (4).
  The next task on `suites/` or `lib/api.ts`, else FD-89.
- 2026-11-12 · PM consult 29: the Patients page's recall labels (`crm/labels.ts` RECALL_DUE and its TS twin) count
  inactive patients (7 at the Recall test's time); a call list should hold active ones, as `dormant` does. The
  next task on `crm/labels.ts`, else FD-89.
- 2026-11-12 · PM consult 29: FD-62's runbook explains the two recall counts (Patients "Recall due" includes the
  long-overdue; Recall texts up to `overdue_max_days`, 365) and plays the real night with the LLM key when it
  arrives (FD-48's manual run joins FD-36's).
- 2026-11-12 · PM consult 29: `GET /api/exceptions` has no per-line filter, so FD-118's line boxes list the
  check's open items. The first task that needs a per-line list (FD-58 or FD-60) adds it.
- 2026-11-12 · FD-54 review m1, m2 (`exceptions/run.ts` lease edges): the first task to edit `run.ts`, else
  FD-89. m3 (`connectors/registry.ts:124` cast) and m4 (`seedRoles.test.ts`, one assertion per role): FD-89.
- 2026-11-12 · PM consult 29: FD-118's exception diagram adopts FD-46's sideways-scrolling diagram box (FD-45
  review m3) once both have merged. FD-58, or FD-89.

## Needs you
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key for the live Demo 1 run (FD-36's manual step): DeepInfra, which the plan uses until FD-83
  (`LLM_PROVIDER=deepinfra`, `LLM_MODEL=google/gemini-3.1-flash-lite`).
  - This Linux server has no clipboard (`pbpaste`), so the PM recommends one of two routes (consult 1). Either you add
    `DEEPINFRA_API_KEY=…` to `/home/coder/projects/medical-revops-dental/.env` yourself, or you leave it in a file
    that I move into `.env` without printing it.
  - It never goes into a committed file.
  - All tests use a scripted model, so the build does not wait on it. FD-36 is merged, and its runbook's model-free
    steps were rehearsed with a placeholder key; the manual run (moments 1 and 2, and the Playground) waits only for
    the key, and the orchestrator runs it when the key arrives. It is M3a's last item.
  - It also unlocks FD-48's real night (PM consult 29): the orchestrator plays it with FD-36's manual run.
  - FYI: Demo 1 shows best inside Phoenix opening hours, 18:30-03:30 here; outside them Today reads Closed. Demo-time
    controls come with FD-58 (M4).

## Decisions
- Moved to `docs/handoff-archive.md`, newest first, each under a "Moved <time>" heading (`grep -n '^## Moved'`),
  with the spec-phase, plan and contract decisions. Its "## Open in this archive" list, at the top, names what
  is still open there; FD-89 and each file's next owner read it.
- Each later task that adds a `recordAudit` call site: its review checks that no request value reaches a detail
  value or target id (FD-5 re-review minor 3: phone numbers written with separators pass the digit-run refusal).
- FD-2's union merge keeps both sides of a list line silently: eyeball the barrel and registry diff at each merge
  (detail in the archive, "Moved 2026-11-11 16:02"; the union list is in the plan's Conventions, A3). Two
  insertions 3 or fewer lines apart become one conflict, whose lines the union repeats (FD-54's `seeds.ts`, 07:17).
- 2026-11-11 00:37–16:25 · Standing roles (full lines: archive, "Moved 2026-11-11 19:02"): a fresh Opus xhigh PM per
  consult (`.agents/PM/charter.md`, with its floors; the user, 00:36), and a fresh Opus xhigh consultant who decides
  in the user's place (`.agents/consultant/charter.md`; 05:45, renewed 16:25: "keep deciding"). Neither pushes,
  deploys, handles credentials, accounts or money, or relaxes a hard rule, a gate or a floor.
- 2026-11-11 18:21, 18:56 · The user, on the efficiency review: the charter's "Amended 2026-11-11 18:56" section
  holds it (`.agents/PM/charter.md`; full line: archive, "Moved 2026-11-12 03:31").
- 2026-11-12 07:05 · PM consult 29 (`.agents/PM/consult-29.md`; full line: archive, "Moved 2026-11-12 07:14"):
  FD-93's item 9 dropped; FD-47's questions answered (STOP with email left exits `replied`); one ops_type per
  exception check; FD-48 via `WORKFLOW_PANELS`; FD-46 takes FD-45's API gaps, FD-51 key-aware `checkSettings`;
  plan amendments 1-7 at `cb56174`.
- 2026-11-12 07:18 · Consultant consult 4 (`.agents/consultant/consult-4.md`): fix 3 stands as FD-93's one extra
  round (counted by dispatch; granted after the fact, as it would have been at 06:25). If re-review 2 is not clean,
  FD-93 parks for the user: no fix 4, no ready-test commit, no re-scope. Until the user rules, every fix dispatch on
  a SEC task counts, a ruling on the fixer's own open point included, and the third goes to the consultant first;
  FD-119's `565e9a7` is its second, so a fix round after an unclean re-review 1 is its extra round, granted now.
- 2026-11-12 07:25 · FD-93's re-review 2 frees a slot: FD-118 takes it at FD-54's merge (consult 29's order: FD-46
  waits on FD-119). FD-93's m1 (two `detect.test.ts` titles name the dropped habit route): the next task on it, else
  FD-89.
- 2026-11-12 07:12 · Ruling (orchestrator): FD-48 and FD-57 branch from main after FD-54's merge (FD-48 and
  FD-54 both edit `env.ts`, `.env.example` and README); slots 5 and 6 wait for them (consult 29's next two).
 
