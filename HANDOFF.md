---
status: active
phase: FD · M3a, the Demo 1 path (Today v1, the dry run, the waitlist fill)
next: full gate 19 (FD-31's merge-in) → FD-31 merge → FD-111 ‖ FD-36 ‖ plants pre-run → M3a gate (plants on two worktrees from FD-111's merge)
tests: main · quick gate = FD-110's review gate at 282f980 (= 426a769's code) · server 1323 passed | 3 todo · web 156/156 · smoke 2/2 (2026-11-11 10:36); full gate 18 at 09:57
updated: 2026-11-11 12:23 +04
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
- **Main is green: full gate 18 passed at 09:57** on `c6e6325`, FD-34's merge-in, whose whole tree main's `d9a6625`
  carries (`.agents/full-gate-18.log`: server 1317 | 3 todo, smoke 2, web 156).
  - An alone run for the load exception is one run under the lock, with `--reporter=verbose` and `uptime` before and
    after. Its result stands.
- **In flight** (3 of 3 build agents):
  - **FD-31** (waitlist fill): re-review 1 APPROVED (12:21, `rereview1.md`, checked; plants 19 of 19, gate green at
    `ed00e30`, no new findings). Main merged in again after FD-35's merge: `c149caa` (FD-35's 29 files, registries
    checked). **Full gate 19** (12:23, `b3dpd0fgp`) at `c149caa` in `.claude/worktrees/gate`, under the lock →
    `.agents/full-gate-19.log`: it is FD-31's merge gate and the full gate after three merges. On exit 0: squash FD-31,
    check its code tree equals `c149caa`, remove the worktree and branch, then dispatch FD-111.
  - **FD-36** (Demo 1 end to end): implementer, opus, high (12:23, `a5c29a78e0b623ac8`), in `.claude/worktrees/fd-36` on
    `task/fd-36` from main `41272d4`; `brief.md` filled. The LLM key is still missing: its item 6 applies. Its report →
    `report.md`.
  - **M3a plants pre-run** (`b7ffyj0em`, from 12:23 at `426a769`, as PM consult 17 ruled): `actions` 37 of 37 and
    `assistant` 14 of 14 caught. The script now runs the changed files first (`gate guardrails whatsapp inbox staff
    patients audit integrations migrations`), then `channels connectors crm passwords mock`, and it stops when the
    gate's plants start. Resume: rerun `bash .agents/M3a/plants-pre.sh` in the background (it skips `done` files) →
    `.agents/M3a/plants-pre.log`.
  - Watchdog `bdvjed67e` (12:25, cap 17:25): the task numbers in `.agents/watch.list` (now 36), a 45-minute stall
    each. Edit the list as tasks start and merge; restart it after a session restart.
  - When main moves under a task: merge main in, and apply consult 10's diff-stat rule (§ 1).
- **Next** (PM consult 16, `consult-16.md`):
  - Each fix's hand-back: its re-review by SendMessage to the task's reviewer (each under ~400K), opus, high, with
    `.agents/FD-N/rereview1-brief.md` and `{{FIX_TIP}}` ×6 filled → `rereview1.md`. Std: no further round; a
    CHANGES REQUIRED goes to a consultant.
  - Main's code moved with FD-110 (`426a769`), so after each fix's hand-back the orchestrator merges main into the
    task branch first; the re-review reviews the fix range and runs its gate at the merge (consult 10's rule). FD-31's
    re-review brief's merge-tree against `task/fd-110` reads main now. Then merges in verdict order; the next
    merge-in gate after FD-31's is full gate 19.
  - FD-36 (implementer, opus, high; `{{MAIN}}` ×4) after FD-35's and FD-110's merges; FD-111 (implementer, sonnet,
    high; `{{MAIN}}` ×4) after FD-31's and FD-35's. The M3a milestone gate once FD-36, FD-31, FD-110 and FD-111 have
    merged; FD-42 starts at FD-36's merge and merges only after that gate.
  - The M3a gate (PM consult 17, plan `29c5fe2`): at FD-111's merge, stop the pre-run, re-point `plants-pre` and add
    `plants-b` (both detached there, installed offline, server built), split the 16 files by the pre-run's minutes,
    and run both, a file at a time each, no lock → `.agents/FD-36/milestone-gate.log`. At FD-36's merge: the full
    gate under the lock, and log `git diff --quiet <plants commit> <merged> -- server web plants package.json
    pnpm-lock.yaml pnpm-workspace.yaml`; if it fails, every plants file runs again on the merged commit.
- PM consults 1–17: `.agents/PM/consult-{1..17}.md`. Each consult is a fresh PM.
  - Plan amendments: `git log --oneline -- docs/superpowers/plans/` (latest `29c5fe2`, PM consult 17).
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each of these, reading the charter, `state.md`, `decisions.md` and the last consult file:
- an agent's question, or a hand-back that is not clean;
- a red gate;
- a queue with fewer than 3 ready dispatches;
- a milestone gate;
- every 4 merges.

- **Merged.** The Tasks table marks each merged task done, and each merge commit's body has its report and gate.
  The list up to FD-99 is archived ("Moved 2026-11-11 01:46").
  - 2026-11-11 (earlier ones in the archive): FD-110 `426a769` (11:40) and FD-35 `41272d4` (12:22): each one's
    review gate ran on the same code tree as its merge, so it is main's quick gate.
  - Last full gate: 18, on `c6e6325` (the tree of `d9a6625`), green at 09:57 (`.agents/full-gate-18.log`): server
    1317 passed | 3 todo, web 156/156, smoke 2/2. Gate 17 (`4bad2ee`, 09:26) was green too. Merges since gate 18:
    none.

Next steps:
1. As each agent returns, save its hand-back to the path above.
   - A clean hand-back goes straight to the next stage, in the same worktree. Fill in `{{FIX_BASE}}`, `{{FIX_HEAD}}`
     or `{{HEAD}}`.
   - A std review runs on `reviewer`. A SEC review runs on general-purpose, opus, high, with plants.
   - A fix round goes back to its agent by SendMessage while that agent is under ~120K tokens, else to a fresh one.
     Re-reviews go to fresh agents. Std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents, in the order and on the agents the PM sets. Re-read
   each contract's file map against main first. In build: the FD-35 and FD-31 fixes and
   the plants pre-run (3 of 3).
   Ready next: the PM's latest dispatch table (consult 16, else 15). FD-89 runs last.
5. Contracts in the plan: FD-1–FD-88 and FD-90–FD-107 (M7 added 22:58, `acaab2e`; M5 22:05, `7b5f2da`; M6 21:0x,
   `1145fce`); FD-89's is written at its dispatch. Dispatch orders for M3b, M4a, M4b, M5 and M6 are in the plan's
   notes; M7's is its contract order, never FD-83, FD-85 and FD-87 at once. Notes for FD-78, the connectors
   plants and agents' scratch files: archive, "Moved 2026-11-11 10:55".
6. Articles: the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh and the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (data at 2026-11-10 23:04). Refresh only when the user asks;
   leave old assets unless asked. The refresh procedure is in the archive, "Moved 2026-11-10 22:47".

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
| FD-31 | Waitlist and cancellation fill | review | 2026-11-11 09:32 | |
| FD-32 | Staff callbacks | done | 2026-11-11 06:39 | 2026-11-11 09:27 |
| FD-33 | Atlantic install seed: assistant, scenarios and policies, guardrails, teams, promises, callback hours | done | 2026-11-11 08:27 | 2026-11-11 09:51 |
| FD-34 | Playground with step trace | done | 2026-11-11 06:39 | 2026-11-11 09:59 |
| FD-35 | Today v1 | done | 2026-11-11 09:59 | 2026-11-11 12:22 |
| FD-110 | Dry run on an unsaved subject: the greeting and rule 6's last offer come from the subject | done | 2026-11-11 09:59 | 2026-11-11 11:40 |
| FD-111 | Today: the waitlist fill on each open-time gap | todo | | |
| FD-36 | Demo 1 flows end to end; milestone gate | active | 2026-11-11 12:23 | |
| FD-37 | Scenario editor with the @action picker | todo | | |
| FD-38 | Guardrails screen | todo | | |
| FD-39 | Knowledge documents and retrieval | todo | | |
| FD-40 | Assistant setup screen and setup score | todo | | |
| FD-41 | Teams, labels, routing, reply-time promises and callback hours | todo | | |
| FD-42 | Test cases and suites | todo | | |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | todo | | |
| FD-109 | Emergency path: the classifier behind a code card; the 911 past rule 3's conversion and the reply cap | todo | | |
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
- 2026-11-11 · FD-35's re-review N1 (minor; `.agents/FD-35/rereview1.md`): on the engine path the Needs row previews
  the assistant's own offer or holding message, since FD-24's `previewOf` takes the newest message; the design shows
  the patient's question. For the next PM consult (preview the latest inbound, or keep FD-24's rule and fix the
  `seedDay` fixture), then FD-111 or FD-36.
- Open, detail in the archive ("Moved 2026-11-11 12:05"): FD-106's re-review N2 for FD-64 (the next edit of
  `gate/scan.test.ts`); FD-110's review minors m1-m5 for the next edit of `assistant/engine.ts` or
  `playground/sessions.ts` (FD-37 or FD-42), m1 a PM decision.
- Older open follow-ups: see Decisions, first bullet.

## Needs you
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key for the live Demo 1 run (FD-36's manual step): DeepInfra, which the plan uses until FD-83
  (`LLM_PROVIDER=deepinfra`, `LLM_MODEL=google/gemini-3.1-flash-lite`).
  - This Linux server has no clipboard (`pbpaste`), so the PM recommends one of two routes (consult 1). Either you add
    `DEEPINFRA_API_KEY=…` to `/home/coder/projects/medical-revops-dental/.env` yourself, or you leave it in a file
    that I move into `.env` without printing it.
  - It never goes into a committed file.
  - All tests use a scripted model, so the build does not wait on it. FD-36's manual run may need it from about 15:00
    (PM consult 17): the app does not boot without it. If it is missing then, FD-36 finishes everything else and
    rehearses the runbook's model-free steps with a placeholder key in a scratch env; the orchestrator runs the rest
    when the key arrives.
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
- FD-2 union merge: two branches editing or deleting the same list line keep both sides silently. Duplicates
  are caught for `API_ROUTES`, `ROUTE_MODULES` and the barrel's four lists; a doubled `import type { … }` barrel line
  is not (`contracts.test.ts:55` matches only `import { `). Eyeball the barrel and registry diff at each merge.
- 2026-11-11 00:37 · A project manager agent (the user's call, 00:36: "have an opus xhigh agent as the project manager
  and it can decide the effort level of all the other agents and keep the project on track and move toward goals").
  - An Opus xhigh PM decides what runs next, each agent's model and effort, and the rulings on findings and questions.
    It keeps the build on track against the spec's goals, and writes the briefs it orders.
  - This session carries out its decisions: a subagent can't wait on agents it starts.
  - Floors it can't lower: SEC work on opus at high or above, with up to 2 fix rounds; every task reviewed; gates never
    relaxed; at most 3 build-running agents.
  - Charter `.agents/PM/charter.md`. Its state and decision log are in `.agents/PM/`. The plan's Orchestration section
    says so (amended 00:42).
- 2026-11-11 05:45 · The user is away: "continue i am going to bed have a opus xhigh as a consultant to make decisions
  when i am far".
  - Until their next message, a fresh Opus xhigh consultant decides what would otherwise wait for them.
    - Charter: `.agents/consultant/charter.md`. Log: `.agents/consultant/decisions.md`.
    - The PM's charter now routes its questions for the user there (amended 05:45).
  - It never pushes, deploys, handles credentials, accounts or money, or relaxes a gate or the PM's floors. Those still
    wait for the user.
  - Each ruling is logged with its cost and how to reverse it, for the user's review.
- 2026-11-11 12:01 · PM consult 17 (`consult-17.md`, plan `29c5fe2`): FD-35 finishes as built. Its open question 1
  (a hand-off after an unanswered one plus an `assistant` event, such as a lapsed pause or staff switching the
  assistant back on, owes no reply) is a narrow miss of spec §11.1 that no Demo 1 case reaches; it goes to FD-109 with
  an exact `readFacts` rule and two tests, beside the lapsed-pause question. Question 2 (`seedDay` leaves out the
  card's message) is accepted. The M3a gate's 374 plants take 7.5 h or more on one worktree, so they run on two from
  FD-111's merge, and count for FD-36's merged commit when server, web, plants and the lockfile are identical. The
  pre-run takes the changed files first and stops when the gate's plants start. Estimates (unbounded): FD-31 merges
  ~13:00, FD-35 ~13:30 (full gate 19), FD-111 ~15:20, FD-36 ~16:20; the gate's plants end ~19:00-20:30.
