---
status: active
phase: FD · M4 (workflows) under way; M3b done; M3a's manual run waits on the LLM key
next: FD-58, FD-123, FD-124 implement ‖ FD-56 fix 1 ‖ FD-51 review ‖ FD-125 at the next free slot
tests: main a15ee15 green (full gate 46 on 6691500, FD-55's close, the same code tree) · server 1960 passed | 3 todo · tests 8/8 (smoke 2, e2e 6) · web 537
updated: 2026-11-13 00:35 +04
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
- **Main is green: full gate 46 passed at 00:30** on `6691500`, FD-55's close, whose code tree main `a15ee15` has
  (server 1960 passed | 3 todo, tests 8, web 537).
- **In flight** (5 slots: FD-58, FD-123, FD-124 implementing; FD-56's fix 1; FD-51's review):
  - **FD-58** (full Today without the huddle, Pause all outreach, demo time controls): implementer, sonnet, high,
    from `3feb688` at 00:08 (`abe301cb6b861b985`) → `report.md`.
  - **FD-51** (report engine and the morning huddle; critical path): DONE 00:26 (5 commits to `04dc347`; gate server
    1881 | 3 todo, tests 8, web 547; edits outside its file list, for the review to judge). Review: reviewer, sonnet,
    high, from 00:28 (`a3d82d773677586b4`) → `review-handback.md`.
  - **FD-123** (held deferrals, and the treatment row's reducer; PM consult 34): implementer, sonnet, high, from
    `02bbac3` at 00:22 (`a969c9fd3f8ca0eda`) → `report.md`. Its review: reviewer, sonnet, high, with plants. FD-62
    waits on it.
  - **FD-124** (load-proof the slow tests; PM consult 34): implementer, sonnet, high, from `01a79f0` at 00:16
    (`a8a51d3de49f0fd50`) → `report.md`. Its review: reviewer, sonnet, medium, scoped.
  - **FD-125** (exception patient labels; PM consult 34): ready since FD-55's merge (00:30); implementer, sonnet,
    high, from main at the next free slot that no running stage's next stage takes. Its review: reviewer, sonnet,
    high, with plants.
  - **FD-56** (referrals, and Preview's null branch): DONE 23:52 (5 commits to `fc72122`). CHANGES REQUIRED 00:31
    (15/15 plants): F1 (four dry runs answer no preview), F2 (progress counted as clearings; consult 34 ruling 6.3)
    and F4 (two chips untested) → fix 1 by a fresh implementer (the first one's context is ~154K), sonnet, high, from
    00:35 (`acd20c953c5041bd2`) → `fix1-report.md`. F3 accepted (ruling 6.1); F5 needs no action.
  - **Queue** (consult 33; briefs in `.agents/FD-<n>/`): a running stage's next first; then FD-51 (at FD-46's merge)
    > FD-58 (after FD-46 and FD-48) > FD-59 (after FD-58, FD-51) > FD-60 (SEC; after FD-59, FD-121) > FD-62 (after
    all of M4, FD-122 included); then FD-122 (after FD-58, FD-51 and consult 34's re-check) > FD-52 (after FD-51,
    FD-49).
  - Watchdog `b6vms9nyc` (21:28, cap 5 h: restart at 02:28): `bash .agents/watchdog.sh` wakes on a 45-minute
    stall of a task in `.agents/watch.list`; edit it as tasks move.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- **Next:** each hand-back → its review, fix round or close.
- PM consults 1–32: `.agents/PM/consult-N.md`. Plan amendments: `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each consult trigger in its charter (`.agents/PM/charter.md`, narrowed 2026-11-11 18:56),
reading the charter, `state.md`, `decisions.md` and the last consult file.

- **Merged.** Each merged task is done in Tasks, and its merge commit's body has its report and gate. Earlier merges:
  archive, the "Moved" sections of 2026-11-11 01:46 and 2026-11-12 04:23, 05:55, 06:34, 22:30, 23:17 and 23:55.
  - 2026-11-12, each on its close gate, which stands as that full gate: FD-46 `618636a` (23:37; 42).
  - 2026-11-13, the same: FD-48 `3feb688` (00:07; 43; runs 1 and 2 lost to load), FD-121 `01a79f0` (00:15; 44),
    FD-49 `02bbac3` (00:21; 45), FD-55 `a15ee15` (00:30; 46).

Next steps:
1. As each agent returns, save its hand-back to the path above. The PM's charter and `state.md` set each next
   stage's agent, model and effort (fix rounds by SendMessage under ~120K, re-reviews by resuming the reviewer under
   ~400K); a clean hand-back whose next stage is queued goes ahead without a consult.
2. On approval: merge main in, run the close gate under the lock (`.agents/FD-N/close-gate.sh`), then `git merge
   --squash` into main with the report, review and gate in the body and `Task: FD-N` last; remove the worktree
   and branch.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 5 build agents (PM consult 30, on the weekly limit; 6 from FD-44's
   merge until then), in the PM's order and on its agents; re-read each file map against main first. FD-89 runs last.
5. Contracts: the plan (FD-1–FD-115; FD-89's at its dispatch). Dispatch orders: the plan's notes (M7: never
   FD-83, FD-85 and FD-87 at once); more: archive, "Moved 2026-11-11 10:55".
6. Articles (refresh only when the user asks; procedure: archive, "Moved 2026-11-10 22:47" and "Moved 2026-11-11
   19:02"): the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh, the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (data at 2026-11-12 23:41), and the prospect storyboard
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
| FD-122 | Today's huddle and reports (split from FD-58, PM consult 33) | todo | | |
| FD-123 | Held deferrals: a deferred step sends on the patient's date (FD-49's F1), and the treatment row's reducer (F3) | active | 2026-11-13 00:22 | |
| FD-124 | Load-proof the slow tests: one Dentrix sync per file, waits with room | active | 2026-11-13 00:16 | |
| FD-125 | Exception patient labels: eligibility, AHCCCS and VA (FD-55's chips, spec §6.8; PM consult 34) | todo | | |
| FD-94 | Macros | done | 2026-11-12 03:14 | 2026-11-12 03:57 |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | done | 2026-11-12 03:37 | 2026-11-12 05:59 |
| FD-45 | Workflows pages with live diagrams | done | 2026-11-12 06:00 | 2026-11-12 07:10 |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | done | 2026-11-12 21:49 | 2026-11-12 23:37 |
| FD-47 | Recall workflow (call steps fall back to SMS) | done | 2026-11-12 06:00 | 2026-11-12 06:52 |
| FD-48 | Play the night | done | 2026-11-12 07:28 | 2026-11-13 00:07 |
| FD-49 | Treatment follow-up with reasons | done | 2026-11-12 22:14 | 2026-11-13 00:21 |
| FD-50 | Balance reminders | done | 2026-11-12 06:53 | 2026-11-12 21:56 |
| FD-51 | Report engine and the morning huddle | review | 2026-11-12 23:38 | |
| FD-52 | Treatment list, AR aging and weekly summary | todo | | |
| FD-53 | Mock eligibility, payer portals and referral network | done | 2026-11-10 09:58 | 2026-11-10 10:40 |
| FD-54 | Exception engine and eligibility | done | 2026-11-12 06:00 | 2026-11-12 07:27 |
| FD-55 | Prior authorization: AHCCCS and VA | done | 2026-11-12 22:50 | 2026-11-13 00:30 |
| FD-56 | Referrals | fix | 2026-11-12 23:17 | |
| FD-57 | Records requests, unsigned notes, approval queues | done | 2026-11-12 07:28 | 2026-11-12 22:16 |
| FD-58 | Full Today, Pause all outreach, demo time controls | active | 2026-11-13 00:08 | |
| FD-59 | ⌘K assistant: search and answers | todo | | |
| FD-60 | ⌘K proposals that run only after OK | todo | | |
| FD-61 | Reactivation, no-show and speed-to-lead workflows | done | 2026-11-12 06:53 | 2026-11-12 22:07 |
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
- Older open items: the archive's "Open in this archive" list (FD-89 and each file's next owner read it).
- 2026-11-12 · PM consult 33:
  - FD-48 F5 (a hung scheduler tick keeps the night running): FD-62 reports a tick over 20 s, else FD-89.
  - FD-48 F6 (no test boots main.ts): FD-62's tests/smoke/boot.test.ts, plant A14.
  - FD-46 F5 (390 px diagram chips 7.0 px, sub lines 7.8 px): FD-85, at least 9 px on phones.
  - FD-121 finding 4 (a crash release lets another YES close the fill taken_elsewhere while the claimant holds
    the slot): FD-89.
  - FD-118 O1 (Preview could write): FD-56.
  - FD-58 split: Today's huddle and reports → FD-122.
- 2026-11-13 · PM consult 34:
  - FD-49 F5 (the open list's `LIMIT 50` comes before the "no reason yet" filter): FD-88, else FD-89.
  - FD-56's refer dialog (a bottom sheet from 768 to 1100 px, not a modal): FD-85, if ruling 6.1 stands.
  - FD-49 F1 and F3: FD-123 (running); FD-55's chips: FD-125.
  - For consult 35: FD-56's F6 (an unknown query key answers `invalid: body`), and whether a referral's start
    counts as failed in its live counts.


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
  - M4 cannot close without it (PM consult 31): FD-62's manual run, FD-48's real night and Demo 1's run wait on it.
    Best added before FD-62's dispatch, several merges away.
  - FYI: Demo 1 shows best inside Phoenix opening hours, 18:30-03:30 here; outside them Today reads Closed. Demo-time
    controls come with FD-58 (M4).
- [ ] 2026-11-12 · Ratify that every fix dispatch on a security-critical task counts as a review round (consultant
  consult 4, 07:18; PM consult 30 recommends yes). It holds until you rule.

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
- 2026-11-12 07:18 · Consultant consult 4 (`.agents/consultant/consult-4.md`): until the user rules (Needs you),
  every fix dispatch on a SEC task counts as a round, a ruling on the fixer's own open point included; one extra
  round after an unclean re-review 1; a third dispatch goes to the consultant first.
- 2026-11-12 23:12 · PM consult 33 (`.agents/PM/consult-33.md`; early rulings 23:01; full line: archive): its routes
  are in Follow-ups; FD-58 runs beside FD-51, and the new FD-122 (huddle and reports) after both; slots 5; consult 34
  at the 4th merge from 23:10, or FD-58 and FD-51 merged, or FD-59's hand-back; plan amendments 1-9.
- 2026-11-13 00:24 · PM consult 34 (`.agents/PM/consult-34.md`; early rulings 00:12; full line: archive): a deferral
  holds its step (spec §6.6) → FD-123; the load flakes → FD-124, and the load exception covers only a failure inside
  a time-bounded wait or a timeout; FD-55's chips → FD-125, and no FD-55 change for Demo 2's VA scan; slots 5;
  consult 35 at FD-58 and FD-51 merged, FD-59's hand-back, the 4th merge from FD-49's, or a red gate the load rule
  does not cover; plan amendments 1-7.
