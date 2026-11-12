---
status: active
phase: FD · M3b (the assistant); M3a done but its manual run (the LLM key)
next: PM consult 27 → the next wave ‖ FD-37, FD-40 implement ‖ FD-44, FD-93 implement (SEC)
tests: main 912c392 green (full gate 25 on 2f596fd, FD-94's close, the same code tree) · server 1540 passed | 3 todo · tests 8/8 (smoke 2, e2e 6) · web 197
updated: 2026-11-12 04:01 +04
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

**On the coding server since 2026-11-11 00:42** (`/home/coder/projects/medical-revops-dental`): the notes are in
`docs/handoff-archive.md`, under "Moved 2026-11-11 07:15".

In flight. Each task works in `.claude/worktrees/fd-<n>` on `task/fd-<n>`; its briefs and logs are in
`.agents/FD-<n>/`. Each stage writes `<stage>-progress.md` and `<stage>-report.md`, and its hand-back is saved to
`<stage>-handback.md`; the implement stage drops the prefix.
- **Main is green: full gate 25 passed at 03:57** on `2f596fd`, FD-94's close, whose code tree main `912c392`
  has (server 1540 passed | 3 todo, tests 8, web 197).
- **In flight** (4 of 5 build slots: FD-44, FD-93, FD-37 and FD-40 implementing; PM consult 27 sets the fifth):
  - **FD-44** (the workflow engine and scheduler; SEC, M4): part 1 (gp, opus, high, from 03:37) split at step
    5 at 03:59 (decision 2; `handback-1.md`): steps 1-5 in, tip `f4ab9f3` on `5b5e219`. Part 2 from 04:01 (gp,
    opus, high; `ac79b22db412ca05a`) on the same branch: steps 6-12, the gate → `report.md`. Its two surprises (a fresh
    install is not paused; a failed retry meets the daily cap) go to consult 27. Review: gp, opus, high, full,
    with plants.
  - **FD-93** (the guardrail lexicon pass; SEC, M3b): implement from 03:37 (gp, opus, high;
    `ad13a69589ec9493d`) in `fd-93` from `5b5e219` → `report.md`. Stopped 03:56 on decision 1 with 11 items in
    (`question-1.md`); resumed 04:01 by SendMessage (context 247K) with the 03:59 ruling. Review: gp, opus,
    high, full, with plants.
  - **PM consult 27** (four merges since 26; an empty queue): from 04:01 (gp, opus, xhigh; `a49744641b9da4b31`) →
    `.agents/PM/consult-27.md`: the next wave, FD-38's M1 and M3, FD-39's M3, FD-94's f1-f3, FD-44's two
    surprises; it may override the 03:59 ruling on FD-93.
  - **FD-37** (the Scenarios screen, std, M3b): implement from 03:53 (implementer, sonnet, high;
    `aaaf5501a0d9b1911`) in `fd-37` from `acadd40` → `report.md`. Its dispatch adds FD-39's review M4 and
    FD-41's m3. Review: reviewer, sonnet, high.
  - **FD-40** (the assistant's setup screen and score, std, M3b): implement from 03:53 (implementer, sonnet,
    high; `a21b27357190f9e8d`) in `fd-40` from `acadd40` → `report.md`. Review: reviewer, sonnet, high.
  - **Queue** (PM consult 26, `.agents/PM/consult-26.md`; 5 slots): its wave is all started; consult 27 sets
    the next. Reviews: FD-40, FD-37 reviewer, sonnet, high; FD-44, FD-93 gp, opus, high, full, with plants.
    Never together: FD-37 with FD-45. Nav order: Setup, Scenarios, Knowledge, Guardrails, Playground, Tests.
    If the weekly limit bites again, hold FD-93.
  - Watchdog `b4r1fztby` (02:45, cap 5 h): `bash .agents/watchdog.sh` wakes on a 45-minute stall of a task in
    `.agents/watch.list` (`44`, `93`, `37`, `40`). Edit the list as tasks start and merge; restart it after a
    restart or at its cap.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- **Next:** PM consult 27 (the next wave and the fifth slot); FD-37, FD-40, FD-44 and FD-93 implement. The rest
  by the Queue above.
- PM consults 1–23: `.agents/PM/consult-N.md`. Plan amendments: `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each consult trigger in its charter (`.agents/PM/charter.md`, narrowed 2026-11-11 18:56),
reading the charter, `state.md`, `decisions.md` and the last consult file.

- **Merged.** Each merged task is done in Tasks, and its merge commit's body has its report and gate. Merges up to
  FD-99: archive, "Moved 2026-11-11 01:46".
  - 2026-11-11: FD-113 `82c6b13`, FD-114 `1e76553` (its merge-in gate is full gate 21), FD-115 `e9319af`; counts
    in the squash bodies.
  - 2026-11-12: FD-38 `fc094cb` (03:05) on its review gate at `8261bd0`; FD-41 `ca052a2` (03:13) on its close gate
    at `b1cf9b3`, full gate 22.
  - 2026-11-12: FD-109 `223c84c` (03:36) on gate 23 at `4eb6e19`, the same code tree; then texts E and M in
    `docs/demo-1.md` (`5b5e219`). FD-39 `acadd40` (03:52) on its close gate at `4b646d8`, full gate 24.
    FD-94 `912c392` (03:57) on its close gate at `2f596fd`, full gate 25.

Next steps:
1. As each agent returns, save its hand-back to the path above. The PM's charter and `state.md` set each next
   stage's agent, model and effort (fix rounds by SendMessage under ~120K, re-reviews by resuming the reviewer under
   ~400K); a clean hand-back whose next stage is queued goes ahead without a consult.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 5 build-running agents (back from 6 on the weekly limit), in the order
   and on the agents the PM sets. Re-read each contract's file map against main first. In build: In flight above.
   Ready next: the Queue above. FD-89 runs last.
5. Contracts: the plan, FD-1–FD-114 (FD-108 on in its notes); FD-89's is written at its dispatch. Dispatch orders are
   in the plan's notes (M7: its contract order, never FD-83, FD-85 and FD-87 at once). More notes: archive, "Moved
   2026-11-11 10:55".
6. Articles: the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh and the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (data at 2026-11-11 16:40). Refresh only when the user asks;
   leave old assets unless asked. Procedure: archive, "Moved 2026-11-10 22:47"; this server's notes: "Moved
   2026-11-11 19:02". Prospect storyboard (2026-11-12 03:30, the user's request for the prospect meeting): a Design
   canvas https://claude.ai/artifact/XL41tNhaRLLRsFTLcCfQCS, 35 artboards (cover, lifecycle map, 9 chapters of one
   practice day with story card, desktop and phone screens, guardrails close), fictional names; private until shared.

After a restart every agent listed above is dead: check `git worktree list` and each `progress.md`; keep a finished
report, otherwise judge the partial diff in its worktree and re-dispatch or finish it.

Environment on the coding server: the archive's "Moved 2026-11-11 04:42" holds the notes checked 2026-11-11
00:42 (permissions, volumes, install speed, suite speed).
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
| FD-37 | Scenario editor with the @action picker | active | 2026-11-12 03:53 | |
| FD-38 | Guardrails screen | done | 2026-11-11 19:25 | 2026-11-12 03:05 |
| FD-39 | Knowledge documents and retrieval | done | 2026-11-11 19:25 | 2026-11-12 03:52 |
| FD-40 | Assistant setup screen and setup score | active | 2026-11-12 03:53 | |
| FD-41 | Teams, labels, routing, reply-time promises and callback hours | done | 2026-11-11 19:25 | 2026-11-12 03:13 |
| FD-42 | Test cases and suites | done | 2026-11-11 14:33 | 2026-11-11 17:25 |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | active | 2026-11-12 03:37 | |
| FD-109 | Emergency path: the classifier behind a code card; the 911 past rule 3's conversion and the reply cap | done | 2026-11-11 17:08 | 2026-11-12 03:36 |
| FD-113 | Dataset tests inside the timeout: one generation or boot per test; mock reads byte-identical | done | 2026-11-11 17:18 | 2026-11-11 19:09 |
| FD-114 | Promises after a hand-off: a later hand-off's own clock; an unanswered emergency keeps its first reply | done | 2026-11-11 17:26 | 2026-11-11 19:20 |
| FD-115 | A later hand-off never moves an unanswered emergency off its team or below urgent | done | 2026-11-11 19:25 | 2026-11-11 19:39 |
| FD-94 | Macros | done | 2026-11-12 03:14 | 2026-11-12 03:57 |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | active | 2026-11-12 03:37 | |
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
- Open, detail in the archive ("Moved 2026-11-11 12:05"): FD-106's re-review N2 for FD-64 (the next edit of
  `gate/scan.test.ts`); FD-110's m3 for the next edit of `playground/sessions.ts`, else FD-89 (m2, m4 and m5
  went to FD-109, merged).
- 2026-11-11 · FD-42's review minors m2-m4 (`.agents/FD-42/review.md`; detail in the archive, "Moved 2026-11-11
  19:26"): FD-105, the next task on `suites/`, else FD-89.
- Older open follow-ups: see Decisions, first bullet.
- Open, detail in the archive ("Moved 2026-11-12 03:31"): FD-88's guard against a reply that quotes the 911 (before
  any real email provider); FD-113's minor 2 (two `actions/run.test.ts` tests at 3.5 s alone, the first suspects of
  a gate timeout); FD-115's two (Today's reason for a held emergency: FD-58; ⌘K proposals under the hold: FD-60).
- 2026-11-12 · FD-38's review minors (`.agents/FD-38/review.md`): M1 (a sign-off's span on an earlier copy of
  the name) and M3 ("goes to Front Office" only with no scenario) for PM consult 27; M2's ready test
  (`review-scratch/`) with the next task on guardrails or `messages.ts`.
- 2026-11-12 · FD-41's review minors (`.agents/FD-41/review.md`): m3 is in FD-37's dispatch; m1 and m2 were
  fixed in FD-94 (merged); m4-m7 accepted.
- 2026-11-12 · FD-94's follow-ups (detail: archive, "Moved 2026-11-12 03:59"): review minors f1-f3 for PM
  consult 27; `readablePhone`'s private copies move to `lib/phone.ts` at each file's next edit, else FD-89; the
  `macros` table goes into `RESET_TABLES` or `KEEP_TABLES` with FD-85 and FD-87.
- 2026-11-12 · FD-39's review minors (`.agents/FD-39/review.md`): M1 a PUT with no change resets `reviewed_at`
  with no audit row (record `knowledge.review`; `routes.test.ts:295`'s comment is wrong) and M2
  `REVIEW_EVERY_DAYS` is unused: the next task on `server/src/knowledge/`, else FD-89. M3 one document's title
  can fill all three passages (a cap per document changes the contract): PM consult 27. M4 the assistant tabs
  highlight only an exact path: in FD-37's dispatch (its `/assistant/scenarios/:key` needs it too).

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
- Moved to `docs/handoff-archive.md`, newest first, each under a "Moved <time>" heading (`grep -n '^## Moved'`), with
  the spec-phase, plan and contract decisions. Still open there, read by FD-89 and each file's next owner:
  - FD-25's owner-writes-patients follow-up; FD-29's N2 and item 9; FD-24's m2 and m4 (FD-89); FD-97's N1 (the next
    edit of `web/src/brand.test.ts`, else FD-89); FD-16's real-time send window (before any real mode) and re-review
    D (FD-44's dispatch).
  - FD-101's deploy step (FD-88) and PM consult 2's registry rule and kind-B bounds ("09:20"), FD-108's ("08:53"),
    FD-26's (PM consults 4, 5; "07:34").
  - Reviews of FD-5, FD-6, FD-12, FD-17, FD-23, FD-53 and FD-90, the mocks' secrets, audit budgets, PMS id checks
    ("2026-11-10 18:40"); FD-1–FD-13 and FD-91 leftovers ("Open follow-ups from M0–M1"); the ones moved at
    2026-11-10 20:4x.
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
- 2026-11-12 02:45 · Agents hit the account's weekly limit at 19:43, so build slots step back from 6 to 5 (the
  user's 18:56 rule). The user, 02:43: "move ahead": the stopped agents resume from their saved context.
- 2026-11-12 03:01 · PM consult 26 (`.agents/PM/consult-26.md`; plan `5f02df9`): briefs for FD-94, FD-44, FD-40
  and FD-37; its queue is In flight's; every std stage of the wave on sonnet high (full line: archive, "Moved
  2026-11-12 03:50").
- 2026-11-11 19:25, 2026-11-12 03:31 · PM consult 25 (replaced by 26) and the ruling on FD-109's B1 (applied as
  a test-only commit, `4eb6e19`; FD-109 merged): archive, "Moved 2026-11-12 03:53".
- 2026-11-12 03:59 · Ruling (orchestrator) on FD-93's question (`.agents/FD-93/question-1.md`): the five replies
  code now flags (items 1, 13, F2) leave FD-30's classifier-backstop list in `engine.test.ts`, in a test-only
  commit, each kept as a flagged input in FD-93's tests. Item 6's edge: a word starting the line after the name
  is a signature line, so "Best,\nDana\nSent from my iPhone" stays a sign-off (guard test). If wrong: the SEC
  review or consult 27 reverts it in one commit.
