---
status: active
phase: FD · M3b (the assistant); M3a done but its manual run (the LLM key)
next: FD-109, FD-113 and FD-114 implement → review ‖ next slot: FD-39 (after FD-113 merges) or FD-41 ‖ FD-93 after FD-109
tests: full gate 20 (M3a) green at 3c9ee1a (= 035fc9f's code) · server 1384 passed | 3 todo · tests 8/8 (smoke 2, e2e 6) · web 161/161 (2026-11-11 15:29) · M3a plants 374/374 (17:16)
updated: 2026-11-11 18:23 +04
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
- **Main is green: full gate 20, the M3a full gate, passed at 15:29** on `3c9ee1a`, FD-111's merge-in, whose whole
  code tree main's `035fc9f` carries (`.agents/full-gate-20.log`: server 1384 passed | 3 todo, tests 8 (smoke 2, e2e
  6), web 161).
- **In flight** (3 of 3 build slots: FD-109, FD-113, FD-114; the load experiment holds the gate lock):
  - **FD-109** (the assistant's emergency path and the send gate, SEC, M3b): implement DONE 18:21 (`report.md`; 6
    commits on `0a2c7d0`, items 8, 8b, 8c each its own; 25 plants in `plants/emergency.plants.json`; gate green
    there: server 1404 passed | 3 todo, tests 8, web 161). Its review (gp, opus, high, full, plants;
    `review-brief.md`) waits for FD-113's merge, then one merge-in of main (FD-42, the reshape, FD-113), so its
    plants and gate run on the fast generator (`engine.test.ts` takes 185 s on the old one). Up to 2 fix rounds,
    at opus high (the user's cap). At its merge: consultant 2's text E, then consultant 3's text M, go into
    `docs/demo-1.md` (`.agents/consultant/consult-2.md`, `consult-3.md`).
  - **FD-113** (the slow Dentrix-dataset tests, std, M3b): implement DONE 18:19 (`report.md`: the generator's
    `openDaysNear` walked the whole history window; fixed with byte-identical output, the server suite went 334.8
    s → 119.6 s and a mock boot 2.8 s → 0.26 s; the eleven tests are under 4 s). Merge-in `c107d07` (main
    `bac0375`). Review (reviewer, sonnet, high; `review-brief.md` filled) starts when the load experiment ends; 1
    fix round.
  - **FD-114** (promises after a hand-off, std, M3b): implement `3d15164`; review CHANGES REQUIRED at 18:15
    (`review.md`: F1 major, an emergency behind an earlier open hand-off loses its carry; F2 minor, two ready
    tests; F3 an observation; plants 15 of 15). PM consult 24 (`a2e54e8010304e6c2`) rules on note 1 (the urgent
    target after a money hand-off) and writes `fix1-brief.md` and `rereview1-brief.md` → a fresh fix (implementer,
    opus, high) → the reviewer resumed.
  - **Load experiment** (`bwz06hwq6`, from 18:23 under the gate lock; the user's 18:19 question, Decisions):
    `engine.test.ts` 1, 3 and 6 at a time, then a full server suite beside 5, on FD-113's code in the throwaway
    `.claude/worktrees/loadtest` (remove it after) → `.agents/loadtest/` (`samples.csv`, `phases.log`, `p*.log`).
  - **Queue** (PM consults 22 and 23): slot priority FD-39 > FD-114 > FD-41 > FD-93. FD-39 (implementer, opus,
    high) needs FD-113 merged; FD-41 (implementer, sonnet, high) is ready and takes the next free slot unless
    FD-39 is ready; FD-93 (gp, opus, high, SEC) after FD-109 merges. Never together: FD-37 and FD-39, FD-38 and
    FD-93, FD-39 and FD-113. Briefs keep `{{MAIN}}` etc.; originals to `*.pm.md`.
  - Watchdog `bes7ufz58` (15:33, cap 5 h): `bash .agents/watchdog.sh` wakes on a 45-minute stall of a task in
    `.agents/watch.list` (`113`, `114`). Edit the list as tasks start and merge; restart it after a restart
    or at its cap.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- **Next:** FD-109, FD-113 and FD-114 go to review as they report (In flight); the next free slot takes FD-39 if
  FD-113 has merged, else FD-41.
- PM consults 1–23: `.agents/PM/consult-N.md`. Plan amendments: `git log --oneline -- docs/superpowers/plans/`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each of these, reading the charter, `state.md`, `decisions.md` and the last consult file:
- an agent's question, or a hand-back that is not clean;
- a red gate;
- a queue with fewer than 3 ready dispatches;
- a milestone gate;
- every 4 merges.

- **Merged.** Each merged task is done in Tasks, and its merge commit's body has its report and gate. Merges up to
  FD-99: archive, "Moved 2026-11-11 01:46".
  - 2026-11-11 (earlier ones in the archive): FD-36 `8c085b6` (15:22): its merge-in quick gate, the same code
    tree. FD-111 `035fc9f` (15:30): full gate 20 on its merge-in, the same code tree. Last full gate: 20 (above).
    M3a gate (FD-36's plants on `035fc9f`): 374 of 374 caught, none broken, 17:16; FD-36 done. FD-42 `8fd795d`
    (17:25): its merge-in gate (`15883b6`, the same code tree) green under the lock: server 1412 passed | 3 todo,
    tests 8, web 164. Then the nav.test.ts reshape `6c19c13` (consult 21 ruling 7).

Next steps:
1. As each agent returns, save its hand-back to the path above. The PM's charter and `state.md` set each next
   stage's agent, model and effort (fix rounds by SendMessage under ~120K, re-reviews by resuming the reviewer under
   ~400K); a clean hand-back whose next stage is queued goes ahead without a consult.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents, in the order and on the agents the PM sets. Re-read
   each contract's file map against main first. In build: see In flight above.
   Ready next: the latest PM consult's §1 dispatch table (now consult 23). FD-89 runs last.
5. Contracts: the plan, FD-1–FD-114 (FD-108 on in its notes); FD-89's is written at its dispatch. Dispatch orders are
   in the plan's notes (M7: its contract order, never FD-83, FD-85 and FD-87 at once). More notes: archive, "Moved
   2026-11-11 10:55".
6. Articles: the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh and the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (data at 2026-11-11 16:40, the user's 16:25 request). Refresh
   only when the user asks; leave old assets unless asked. Procedure: archive, "Moved 2026-11-10 22:47"; on this
   server the script reads this session's transcript, `.agents/article/history/` for the first machine's runs, and
   merge messages for gates with no merge log; render-check with headless Chromium (`~/.cache/ms-playwright`).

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
| FD-37 | Scenario editor with the @action picker | todo | | |
| FD-38 | Guardrails screen | todo | | |
| FD-39 | Knowledge documents and retrieval | todo | | |
| FD-40 | Assistant setup screen and setup score | todo | | |
| FD-41 | Teams, labels, routing, reply-time promises and callback hours | todo | | |
| FD-42 | Test cases and suites | done | 2026-11-11 14:33 | 2026-11-11 17:25 |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | todo | | |
| FD-109 | Emergency path: the classifier behind a code card; the 911 past rule 3's conversion and the reply cap | review | 2026-11-11 17:08 | |
| FD-113 | Dataset tests inside the timeout: one generation or boot per test; mock reads byte-identical | review | 2026-11-11 17:18 | |
| FD-114 | Promises after a hand-off: a later hand-off's own clock; an unanswered emergency keeps its first reply | fix | 2026-11-11 17:26 | |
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
- 2026-11-11 · FD-112's note A (11 Dentrix-dataset tests at 8-16 s against vitest's 15 s timeout under load) and its
  review's minor 1 (README's probe line, `--testTimeout=120000`): FD-113 (PM consult 21). PM consults 16 and 17's
  promise items (the lapsed pause, the open hand-off after an `assistant` event): FD-114, split from FD-109.
- Open, detail in the archive ("Moved 2026-11-11 12:05"): FD-106's re-review N2 for FD-64 (the next edit of
  `gate/scan.test.ts`); FD-110's review minors: m1 closed (PM consult 20, a dry-run limit); m2, m4 and m5 to FD-109
  (plan `463cd91`); m3 for the next edit of `playground/sessions.ts`, else FD-89.
- 2026-11-11 · FD-42's review minors (`.agents/FD-42/review.md`), for FD-105 (the next task on `suites/`), else FD-89:
  m2, deleting a suite whose run is on writes no `test_run.stop` audit row (`suites/routes.ts:219-220`); m3, the suite
  view lists no cases outside edit mode (`SuiteDetail.tsx:349-354`); m4, "Handoff team" comes before the action
  pickers (`CaseEditor.tsx:89`). m5 is an observation (a timed-out case frees its worker when `runDry` honours the
  abort; the engine's 60 s bounds it), closed.
- Older open follow-ups: see Decisions, first bullet.
- FD-88: before any real email provider, a guard so a reply quoting the practice's 911 (or an emergency's `Re:`
  subject) is not a new emergency (plan `57267b2`, PM consult 23).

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
- 2026-11-11 00:37 · A project manager agent (the user, 00:36: "have an opus xhigh agent as the project manager and
  it can decide the effort level of all the other agents and keep the project on track"). A fresh Opus xhigh PM per
  consult decides what runs next, each agent's model and effort, and the rulings, and writes the briefs; this
  session carries them out. Floors it can't lower: SEC on opus, high or above, up to 2 fix rounds; every task
  reviewed; gates never relaxed; at most 3 build-running agents. Charter `.agents/PM/charter.md`.
- 2026-11-11 05:45 · The user, going to bed: "have a opus xhigh as a consultant to make decisions when i am far". A
  fresh Opus xhigh consultant decides what would otherwise wait for them (charter `.agents/consultant/charter.md`,
  log `decisions.md`; the PM routes its questions for the user there), renewed at 16:25. It never pushes, deploys,
  handles credentials, accounts or money, or relaxes a gate or the PM's floors; each ruling is logged with its cost
  and how to reverse it.
- 2026-11-11 16:25 · The user, after a check-in at 16:24: "keep deciding". The consultant keeps deciding in their
  place until they say otherwise, whether or not they are away (its charter, renewed). Questions for the user go to
  it, except what its charter never decides (push, deploy, the LLM key, money, hard rules, gates).
- 2026-11-11 16:38 · Consultant 3 (`consult-3.md`), deciding for the user: FD-109 gains item 8b (while off, a code
  emergency routes Clinical urgent with no text; the assistant stays off) and 8c (no second 911 within 60 minutes of
  one that reached the patient; the hand-off still runs; calls exempt via FD-64), each its own revertible commit
  (plan `cdc0ed3`). Consultant 2's 16:12 ruling (item 8, the 911 while paused) is in the archive.
- 2026-11-11 18:21 · The user, on the efficiency review (`.agents/PM/efficiency-2026-11-11.md`): build slots go from
  3 to 4 once FD-113 and the test-rig task have merged, with the gate lock unchanged; build agents (implement,
  review, fix, re-review) are capped at high effort, with xhigh only for the PM and the consultant (FD-89 max), and
  FD-109's current run finishing as dispatched (its fix rounds at opus high). At 18:19 the user asked to measure
  memory and load for 6 agents.
