---
status: active
phase: FD · M4 (workflows) under way; M3b closing (FD-93, FD-117); M3a's manual run waits on the LLM key
next: FD-93 fix 3 → re-review 2 ‖ FD-47, FD-119 reviews → close ‖ FD-45, FD-54 implement ‖ PM consult 29
tests: main be69e5d green (full gate 31 on 7d384bf, FD-117's close, the same code tree) · server 1650 passed | 3 todo · tests 8/8 (smoke 2, e2e 6) · web 242
updated: 2026-11-12 06:29 +04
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
- **Main is green: full gate 31 passed at 06:21** on `7d384bf`, FD-117's close, whose code tree main `be69e5d`
  has (server 1650 passed | 3 todo, tests 8, web 242).
- **In flight** (5 of 6 slots: FD-45, FD-54 implementing; FD-47's and FD-119's reviews; FD-93's fix 3):
  - **FD-93** (the guardrail lexicon; SEC, M3b): re-review 1 CHANGES REQUIRED 06:25 (`rereview-1.md`: N1
    blocker, B2's fix clears a whole sentence, six base emergencies lost; N2-N4 three missed plants, ready
    tests; plants 50/50, baselines, timings and gate fine). Fix 3 from 06:29 (fix 2's agent resumed,
    `a3609a6d511e5c033`): `fix3-brief.md` → `fix3-report.md`; then re-review 2.
  - **FD-45, FD-54** (M4; from `35ed146` at 06:00, each in `fd-<n>` → `report.md`): FD-45 the workflow pages
    (implementer, sonnet, high; `af0080872ac218532`); FD-54 the exceptions' server half (implementer, sonnet,
    high; `a3240be81336f9d75`; sent the registry-test edit at 06:26; its review opus).
  - **FD-119** (keys with no free text, the channel fallback; SEC, M4): implement DONE 06:16 (`report.md`; 3
    commits to `12a5b09`, and `edb6e23` retiring two plants; gate 1657 passed | 3 todo). Review from 06:18
    (gp, opus, high; `a522e66c99d1dbe5c`) at `edb6e23` → `review.md`.
  - **FD-47** (Recall; std, M4): implement DONE 06:24 (`report.md`; 6 commits to `259c7c2`; its gate red only
    on FD-44's store test, fixed by the orchestrator at `2065b8b`, seen red under a duplicate key). Review
    from 06:29 (reviewer, sonnet, high; `ae3e1cc32cd550a6d`) at `2065b8b` → `review.md`; its other questions
    go to consult 29.
  - **PM consult 29** from 06:29 (gp, opus, xhigh; `aaa60ea750f89f7f7`; trigger: FD-93's re-review not clean):
    `.agents/PM/consult-29-brief.md` → `consult-29.md`, with briefs for FD-46, FD-48, FD-49, FD-118.
  - **Queue** (6 slots): at FD-47's merge, FD-50 and FD-61; the rest from consult 29.
  - Watchdog `b4r1fztby` (02:45, cap 5 h): `bash .agents/watchdog.sh` wakes on a 45-minute stall of a task in
    `.agents/watch.list` (`93`, `45`, `47`, `54`, `119`). Edit the list as tasks start and merge;
    restart it after a restart or at its cap.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- **Next:** FD-93's fix 3 → re-review 2; FD-47's and FD-119's reviews → close; FD-45, FD-54 → reviews; consult
  29 → its dispatches; at FD-47's merge, FD-50 and FD-61.
- PM consults 1–23: `.agents/PM/consult-N.md`. Plan amendments: `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each consult trigger in its charter (`.agents/PM/charter.md`, narrowed 2026-11-11 18:56),
reading the charter, `state.md`, `decisions.md` and the last consult file.

- **Merged.** Each merged task is done in Tasks, and its merge commit's body has its report and gate. Earlier
  merges: archive ("Moved 2026-11-11 01:46", "Moved 2026-11-12 04:23", "Moved 2026-11-12 05:55").
  - 2026-11-12, each on its close gate, which stands as that full gate: FD-37 `ab27ea1` (04:56; 26), FD-40
    `bdf03b6` (05:05; 27), FD-116 `6ed45ad` (05:21; 28), FD-43 `e2af120` (05:53; 29), FD-44 `35ed146` (05:59;
    30, SEC), FD-117 `be69e5d` (06:25; 31).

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
6. Articles: the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh and the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (data at 2026-11-11 16:40). Refresh only when the user asks;
   leave old assets unless asked. Procedure: archive, "Moved 2026-11-10 22:47"; this server's notes: "Moved
   2026-11-11 19:02". Prospect storyboard (2026-11-12 03:30, the user's request for the prospect meeting): a Design
   canvas https://claude.ai/artifact/XL41tNhaRLLRsFTLcCfQCS, 35 artboards, fictional names;
   private until shared.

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
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | fix | 2026-11-12 03:37 | |
| FD-109 | Emergency path: the classifier behind a code card; the 911 past rule 3's conversion and the reply cap | done | 2026-11-11 17:08 | 2026-11-12 03:36 |
| FD-113 | Dataset tests inside the timeout: one generation or boot per test; mock reads byte-identical | done | 2026-11-11 17:18 | 2026-11-11 19:09 |
| FD-114 | Promises after a hand-off: a later hand-off's own clock; an unanswered emergency keeps its first reply | done | 2026-11-11 17:26 | 2026-11-11 19:20 |
| FD-115 | A later hand-off never moves an unanswered emergency off its team or below urgent | done | 2026-11-11 19:25 | 2026-11-11 19:39 |
| FD-116 | M3b review minors (FD-38, FD-39, FD-42, FD-94) | done | 2026-11-12 04:30 | 2026-11-12 05:21 |
| FD-117 | M3b review minors 2 (FD-40's refusal, invented names in tests) | done | 2026-11-12 05:46 | 2026-11-12 06:25 |
| FD-118 | Exception card, action form and workflow diagram (FD-54's web half) | todo | | |
| FD-119 | Workflow keys with no free text; an opted-out channel falls to the other | review | 2026-11-12 06:00 | |
| FD-94 | Macros | done | 2026-11-12 03:14 | 2026-11-12 03:57 |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | done | 2026-11-12 03:37 | 2026-11-12 05:59 |
| FD-45 | Workflows pages with live diagrams | active | 2026-11-12 06:00 | |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | todo | | |
| FD-47 | Recall workflow (call steps fall back to SMS) | review | 2026-11-12 06:00 | |
| FD-48 | Play the night | todo | | |
| FD-49 | Treatment follow-up with reasons | todo | | |
| FD-50 | Balance reminders | todo | | |
| FD-51 | Report engine and the morning huddle | todo | | |
| FD-52 | Treatment list, AR aging and weekly summary | todo | | |
| FD-53 | Mock eligibility, payer portals and referral network | done | 2026-11-10 09:58 | 2026-11-10 10:40 |
| FD-54 | Exception engine and eligibility | active | 2026-11-12 06:00 | |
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
- Older open items, detail in the archive ("Moved 2026-11-11 12:05", "Moved 2026-11-12 03:31", and its "Open in
  this archive" list): FD-106's N2 (FD-64), FD-110's m3, FD-88's quoted-911 guard, FD-113's minor 2, FD-115's
  two (FD-58, FD-60).
- 2026-11-12 · PM consult 27: before any real install (FD-88's deploy files, checked by FD-89), a fresh install
  outside the fictional Atlantic profile starts with outreach paused (`011_send_gate.sql` seeds `false`; a fresh
  Atlantic install sends, as FD-48 needs).
- 2026-11-12 · PM consult 27: FD-81 lands `channels/status.ts` (one store read of a channel's readiness) and
  moves `routes/inbox.ts`'s `whatsappOffered` and FD-40's channels check to it; FD-62's `tests/e2e/stack.ts`
  mirrors `main.ts`'s `seedWorkflows`; FD-46 shows a scenario a workflow names that FD-37 deleted; Lead Desk's
  unused `FlowDiagram` and `buildFlow` go at FD-89.
- 2026-11-12 · Still open from FD-94: `readablePhone`'s private copies (FD-47 replaces FD-44's; the rest at each
  file's next edit, else FD-89) and the `macros` table in `RESET_TABLES` or `KEEP_TABLES` with FD-85 and FD-87.
- 2026-11-12 · PM consult 28: before any real channel provider, a SEC gate task: an orphaned reservation
  (provider accepted, process killed before the gate recorded it) reads `unknown`, never `failed`; the engine
  records it as sent and does not retry; staff surfaces say "We couldn't confirm it went through"; the assistant
  hands off (FD-44's review m7). Beside FD-16's real-time send window and FD-88's quoted-911 guard; FD-89 checks
  it.
- 2026-11-12 · PM consult 28: request lines log the matched route pattern, never the raw path (FD-37's minor 4:
  no live breach; the query string is already dropped). The first minors batch after FD-44's merge, else FD-89.
- 2026-11-12 · FD-43's review (`.agents/FD-43/review.md`): the Tests page reads `?suite=` (finding 1);
  `ApiError` carries the response body (3); a render test for `Languages.tsx` (4). The next task on `suites/` or
  `lib/api.ts`, else FD-89.
- 2026-11-12 · FD-117's review minor 1: no test runs the forms' own predicates (`PersonaForm.tsx`
  `WHO_FIELDS.test`, `GreetingsForm.tsx` `startsWith('greetings.')`); a render test or exported predicates. The
  next task on `assistant-setup/`, else FD-89.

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
  - FYI: Demo 1 shows best inside Phoenix opening hours, 18:30-03:30 here; outside them Today reads Closed. Demo-time
    controls come with FD-58 (M4).

## Decisions
- Moved to `docs/handoff-archive.md`, newest first, each under a "Moved <time>" heading (`grep -n '^## Moved'`),
  with the spec-phase, plan and contract decisions. Its "## Open in this archive" list, at the top, names what
  is still open there; FD-89 and each file's next owner read it.
- Each later task that adds a `recordAudit` call site: its review checks that no request value reaches a detail
  value or target id (FD-5 re-review minor 3: phone numbers written with separators pass the digit-run refusal).
- FD-2's union merge keeps both sides of a list line silently: eyeball the barrel and registry diff at each merge
  (detail in the archive, "Moved 2026-11-11 16:02"; the union list is in the plan's Conventions, A3).
- 2026-11-11 00:37–16:25 · Standing roles (full lines: archive, "Moved 2026-11-11 19:02"): a fresh Opus xhigh PM per
  consult (`.agents/PM/charter.md`, with its floors; the user, 00:36), and a fresh Opus xhigh consultant who decides
  in the user's place (`.agents/consultant/charter.md`; 05:45, renewed 16:25: "keep deciding"). Neither pushes,
  deploys, handles credentials, accounts or money, or relaxes a hard rule, a gate or a floor.
- 2026-11-11 18:21, 18:56 · The user, on the efficiency review: the charter's "Amended 2026-11-11 18:56" section
  holds it (`.agents/PM/charter.md`; full line: archive, "Moved 2026-11-12 03:31").
- 2026-11-12 05:50 · PM consult 28 (`.agents/PM/consult-28.md`; full line: archive, "Moved 2026-11-12 06:18"):
  the FD-93 rulings confirmed; FD-44's m4 and m6 became FD-119 (SEC) after its clean re-review, m7 the real-mode
  list; FD-37's minor 4 no live breach; FD-117 took the free slot; FD-54 split (web half FD-118); 6 slots from
  FD-44's merge; consult 29 at FD-47's merge: FD-46, FD-48, FD-49, FD-118.
- 2026-11-12 06:12 · Ruling (orchestrator) on FD-117's review minor 2: real staff names still typed in tests
  (lowercase in `generate.test.ts`, an address in `atlanticSetup.test.ts`, identifiers in `write.test.ts` and
  `book.test.ts`) go to a fix round now, not a follow-up: the hard rule covers them and they are this task's
  purpose; tests only, one short round.
- 2026-11-12 06:18 · Rulings (orchestrator) on FD-119's report: its points 1-2, two FD-44 plants retire
  (`edb6e23`: ruling 4 makes the first's defect the contract, `fd119-5` supersedes it; no `<kind>_<n>` key is
  `blank`); point 3, the send path's own `opted_out` exit is out of reach, so the review judges it dead code or
  backstop; points 4 (a resumed claim whose channel vanished errors every tick, at base too) and 5 (the
  digit-run rule at create only) go to the review to rate; point 6 is ruling 4's.
- 2026-11-12 06:29 · Rulings (orchestrator): FD-47's question 1, FD-44's store test pinned the union registries
  empty; it now pins their shape (`2065b8b`, red under a duplicate key; the same edit sent to FD-54). FD-93's N1
  is a lost catch under the first rule: fix 3, narrowest first (clear only when every bleeding phrase is mild; a
  fall, hit, faint or dizzy word keeps the base's reading), with the three ready tests. Consult 29 starts on its
  trigger.
