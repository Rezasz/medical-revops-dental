---
status: active
phase: FD · M7: FD-83's fix round 1; FD-102's review; FD-84 Part 1 builds; PM consult 61; deployed to Dokploy2 (temporary hosts); the plants run
next: FD-102's and FD-83's review verdicts (at most 1 and 2 rounds); FD-84 Part 2 at Part 1's hand-back; the plants run's hand-back; a real domain when the user wants one
tests: server 3197 | 3 todo · flows 20 · web 979 (full gate 108, 2026-11-14 12:13)
hosting: dokploy:medical-revops/medical-revops-hrltqo
live: https://revops-app-27f2e4-91-107-180-92.traefik.me
updated: 2026-11-14 12:53 +04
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
- **Main is green: full gate 108 passed at 12:13** at FD-82's close (`9a0099c`, whose code tree main's `870c1be`
  equals: server 3197 | 3 todo in 429 files, flows 20, web 979 in 140; 7 min 37 s). FD-82 (gate 108), FD-85
  (`f7e8948`, gate 107), FD-80 (`c42ca0d`, gate 106), FD-81 (`3fb89a0`, gate 105), FD-105 (`dd49300`, gate 104),
  FD-84 (`db967c0`, gate 103), FD-83, FD-102, FD-79 and every M5 task are merged (their histories: the archive). M5's
  and M6's plants gate is the plants run's. **Branches still to take main:** FD-87 (on `966c6c6`; main has FD-82's
  code since), by a plain merge before its review.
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
- **In flight** (7 slots from 06:25, at most 6 building; the load gate and the gate lock stay): FD-86 Part 1 (from
  12:22), FD-87 Part 4b (resumed with consult 72's fix, 12:50), FD-149 and FD-88 Part 1 (from 12:51): 4 building; PM
  consults 71 (finishing) and 72 (FD-87's review brief): 6 of 7. **Plants gate (consult 71):** NOT GREEN at `a1fda8f`
  with one test gap; it closes GREEN at the third top-up, after FD-149 and FD-148. Next: FD-87's review at Part 4b
  and consult 72; FD-149 into main, then FD-148's close; FD-86 Part 2 at Part 1's hand-back. FD-148 is APPROVED and
  waits for the plants run. **Stacked branches** (on an approved tip that main then squashed) take main by
  `.agents/stack-merge.sh`: a plain merge conflicts on the squash. Every agent's heavy runs take the gate lock. The
  orchestrator runs no local tests while a gate holds the lock.
  - Shared rules for every M5 brief: `.agents/PM/m5-common.md`.
  - **FD-80** (M7, std) **done 11:37:** squashed as `c42ca0d` at full gate 106 (`7ccb92d`, 11:29-11:36: server 3181 |
    3 todo in 427, flows 20, web 881 in 119; main's tree equals the gated one). Minors: Follow-ups and PM consult
    68's rows (FD-86, FD-89). Worktree removed.
  - **FD-85** (M7, std) **done 11:54:** squashed as `f7e8948` at full gate 107 (`8d43543`, 11:46-11:54: server 3193 |
    3 todo in 428, flows 20, web 947 in 135; main's tree equals the gated one). The review's missed held-out p3
    closed by its ready test `d0514f0`, test-only. Minors: Follow-ups. Worktree removed. Its `/help` phone lines go
    in FD-82's close merge.
  - **FD-149** (M7, std, test-only; `task/fd-149` in `fd-149` from main `2dcb73e`; `.agents/FD-149/brief.md`, from PM
    consult 71's plants gate): `plants.test.ts` checks every committed plant (red first naming the 7 stale ids, then
    the 7 renewed from `.agents/M5/plants/stale-*.json`), and the photo-consent ready test. **From 12:51**
    (implementer · sonnet · high) → `report.md`; no review (the third top-up checks it). Then FD-148 merges main and
    closes; then the third plants top-up (`.agents/M5/plants-top3-brief.md`).
  - **FD-88** (M7, std; `task/fd-88` in `fd-88` from main `2dcb73e`; `.agents/FD-88/brief.md`, PM consult 71): the
    docs, two parts. **Part 1 from 12:51** (the README, ARCHITECTURE, `deploy.test.ts`' cases; not HANDOFF) →
    `report-part1.md`. Part 2 (the final check, HANDOFF's body, the smoke run) at FD-86's squash.
  - **FD-86** (M7, std; `task/fd-86` in `fd-86` from main `e845d5f`; `.agents/FD-86/brief.md`, PM consult 71):
    dark-mode audit and visual QA, three parts. **Part 1 from 12:22** (implementer · sonnet · high: the tools and the
    first sweep; rig on 3986-5986) → `report-part1.md`. Parts 1-2 never touch `api.ts`, `App.tsx`, `Maintenance.tsx`,
    `features/settings/`, `features/demo/`, `server/` or FD-87's stylesheets; Part 2 at Part 1's hand-back; Part 3 at
    FD-87's squash. FD-87 Part 4 was told (ruling 71.1) to put its CSS in new stylesheets only. PM consult 71's 12:48
    amendment relayed at 12:50: the rig waits for the history's `done` or `failed`; history-dependent screens marked
    `recheck p3`.
  - **FD-87** (M7, std; `.agents/FD-87/brief.md`, PM consult 64, 07:08): demo reset, four parts. Dispatches at
    FD-84's squash, or at its approval stacked on its tip; Parts 1 (the clear) and 2 (the pause, on
    `task/fd-87-pause` in `fd-87-pause`, merged into `task/fd-87` before Part 3) run at once if two building slots
    are free. Part 4 waits for FD-85's squash. Ports 3987-5987. Cycle-scan wording corrected 07:12: an absolute path,
    3 SCCs at the base (a relative path prints 0). **Parts 1 and 2 from 08:52**, beside each other (`fd-87` and
    `fd-87-pause`, both cut from FD-84's approved tip `5c30494`) → `report-part1.md`, `report-part2.md`;
    `task/fd-87-pause` merges into `task/fd-87` before Part 3. **Part 2 done 09:33** (`69cc9b3`, `da77578`, `5b2f942`
    on `task/fd-87-pause`, 14 files +743/-69; full server suite 3143 | 3 todo in 415, no `Errors`;
    `report-part2.md`). The rename's two extra callers (`suites/runner.test.ts`, `tests/e2e/stack.ts`) are accepted;
    one stop title never ran red (the review). Part 3 at Part 1's hand-back, after merging `task/fd-87-pause` and
    main into `task/fd-87`. **Part 1 done 09:33** (`39802fc`, `ba6ec16`, `edfb347`, 9 files +527; server 235, web 23;
    `report-part1.md`; `knowledge_fts` and its shadow tables kept; the opt-out delete runs inside the loop).
    `task/fd-87-pause` merged as `a4d2d3a` (worktree removed), main as `83b48c5` (audit lists keep both;
    `services.ts` keeps the survey import and Part 2's job imports) and `b827da1` (FD-81). **Part 3 from 09:45** →
    `report-part3.md`; its first item adds FD-105's `test_comparisons` to `KEEP_TABLES`, red first. **Part 3 done
    11:47** (`84b27a2`, `a22de92`, `64e9461`, `78572b5`, 15 files +1021/-20; server 575, web 35; clear 952 ms of 2 s,
    reset 2.02 s of 60 s; `report-part3.md`). Orchestrator allowed `quiesce.test.ts` (the stand-in routes collide).
    **PM consult 70 from 11:48** on the `visibility_sync` row, thin growth after a reset, the 16-28 s whole-reset
    test and Part 4's additions. Part 4 starts at FD-85's squash. PM consult 69 ruled Part 3's items 1-3 (stand-ins
    removed: accepted; the `visibility_sync` row stays in `run`; Part 4's rig counts the growth tables after a reset
    and adds the syncs red first if thin). Main (FD-80, FD-85) merged as `966c6c6`, no conflict; typecheck green.
    Part 4 at consult 70's `part4-additions.md`. **Part 4 from 12:00** on `966c6c6` (`part4-additions.md`, PM consult
    70: the re-insert directly under the clear, `limits.days` with the whole-reset title at 28 days, the dialog
    always sending history, the growth-count check; the last part, with the full server suite; shots on 3987-5987) →
    `report-part4.md`. **Part 4 done 12:39** (`14dfe1d`, `aa278fa`, `dfc8e8b`, `e88f6c2`, `91e275e`, `e328b3d`, 18
    files +902/-10; full server suite 3236 | 3 todo in 432, web 964, flows 20; 29 shots; item D's growth counts
    equal, no syncs added; CSS in `demo-data.css` and `maintenance.css`; `report-part4.md`). **It found a blocking
    defect on main:** `demo/history/content.ts` L200-202 index an empty week's `open` list when the 91-day window
    starts on a weekend (today), so the history throws `RangeError` on every boot and reset with history on.
    **Orchestrator's ruling: Part 4b from 12:40** (guard both pushes with `open.length > 0`, a red-first
    Saturday-start title, the full server suite) → `report-part4b.md`. **PM consult 72 from 12:40** writes the review
    brief. **Part 4b done 12:50** (`a151a8b`, the guard version; full server suite 3237 | 3 todo in 432). PM consult
    72 then ruled the better fix (plan only weeks holding a weekday, `content.ts` L167; revert the guards; the ad
    case asserts both campaigns' posts, red against the guard version): relayed at 12:50, the agent resumed.
  - **FD-82** (M7, std) **done 12:14:** squashed as `870c1be` at full gate 108 (`9a0099c`, 12:06-12:13: server 3197 |
    3 todo in 429, flows 20, web 979 in 140; main's code tree equals the gated one). B1 closed by its ready test
    `5c22aa0`; the Reports article's KPIs section `e10b9d2`; the close merge added `phone.ts`'s `/help` lines and two
    integration fixes. Minor: Follow-ups. Worktree removed.
  - **FD-148** (chore, std; `task/fd-148` in `fd-148` from `5c7ea25`; `.agents/FD-148/brief.md`, PM consult 61): four
    review minors, each red first, one commit each: FD-142's m1 (the unhyphenated and plural money-back guarantees,
    one line in `detect.ts`), FD-65's m2 (no duration on a call nobody answered), FD-65's m1 (the Spanish booked
    repeat's test) and FD-69's m1 (a stopped process's claim released at start). **Implement from 04:04**
    (implementer · sonnet · high, fresh) → `report.md`. Then one review (reviewer · sonnet · high,
    `F/review-brief.md`, no consult unless asked), at most one round. **Its close waits for the plants run's
    hand-back** (PM consult 61): it edits `detect.ts`, which 44 plants name, and the booking plants' test.
    **Implement done 05:06** (`3f9fb62`, 4 commits on `5c7ea25`, 6 files +73/-2; `report.md`; each title red first;
    server 675 | 3 todo in 61, web 62, clock shift 108). **Review from 05:07** (reviewer · sonnet · high; no review
    merge, main changed none of its files) → `review.md`. **Review APPROVED 05:24** (`review.md`): 4 of 4 titles;
    plants 3 of 3 caught (p3 held out); server 675 | 3 todo, web 62, flows 20, clock shift 108; m2 (the literal
    `hold:` key) accepted; m1 to Follow-ups. **Its close waits for the plants run's hand-back** (merge main, full
    gate, squash).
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
  - **PM consult 61** (gp · opus · max, 03:45-04:27) closed: `.agents/PM/consult-61.md`; FD-102's review brief,
    FD-148's brief and review brief, FD-84's `part2-notes.md`, FD-81's and FD-105's briefs; plan rows 1-14 as
    `868eb4f` and `509cf04`; its decisions-log line is in. Consult 60 closed 03:41 (`consult-60.md`). **PM consult
    62** (gp · opus · max, 04:29-04:40) closed: `consult-62.md`; B1 (a); m1 to FD-87, m3 to FD-85, m2 and m4
    accepted; FD-89 checks no history request stays open; a part that newly imports a module runs its tests. PM
    consult 63 (05:04-05:50) closed: `consult-63.md`, FD-80's brief, plan rows 1-11 to paste. **Next, PM consult 64**
    at the first of: the plants run's hand-back; FD-84's last part; FD-81's or FD-105's Part 2; FD-80 Part 3 or a
    question; a conflicting finding.
  - Watchdog (restarted 05:27 after its 5-hour cap; cap again at about 10:27): `bash .agents/watchdog.sh` wakes on a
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
| FD-148 | Review minors: the money-back guarantee forms, no duration on a missed call, two pinning tests (FD-65, FD-69, FD-142) | active | 2026-11-14 04:04 | |
| FD-78 | Demo history generator: conversations, calls, workflows | done | 2026-11-13 18:46 | 2026-11-14 00:09 |
| FD-102 | Demo history for Growth: website, ads, reputation, content | done | 2026-11-14 00:27 | 2026-11-14 05:03 |
| FD-79 | Reports: live operations | done | 2026-11-14 00:11 | 2026-11-14 03:11 |
| FD-80 | Reports: roadmap KPIs | done | 2026-11-14 05:50 | 2026-11-14 11:37 |
| FD-81 | Setup checklist | done | 2026-11-14 06:26 | 2026-11-14 09:42 |
| FD-82 | Help centre | done | 2026-11-14 07:29 | 2026-11-14 12:14 |
| FD-83 | Integrations screen; LLM keys in the store | done | 2026-11-14 00:11 | 2026-11-14 07:00 |
| FD-84 | Satisfaction survey after resolution | done | 2026-11-14 03:23 | 2026-11-14 09:04 |
| FD-103 | Hand-logged staff calls | done | 2026-11-13 13:19 | 2026-11-13 14:54 |
| FD-104 | Patient lifecycle map | done | 2026-11-13 14:57 | 2026-11-13 16:06 |
| FD-105 | Model comparison over a test suite | done | 2026-11-14 06:26 | 2026-11-14 09:13 |
| FD-85 | Mobile polish: bottom bar, sheets, More, quick actions | done | 2026-11-14 07:03 | 2026-11-14 11:54 |
| FD-86 | Dark-mode audit and visual QA | active | 2026-11-14 12:22 | |
| FD-87 | Demo reset | active | 2026-11-14 08:52 | |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | active | 2026-11-14 12:51 | |
| FD-89 | Final whole-branch security review | todo | | |
| FD-149 | The plants run's close: the seven stale plants renewed, a plants-file check, and the photo-consent ready test | active | 2026-11-14 12:51 | |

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
- FD-79's review minors (PM consult 59): m1 (`server/src/reports/episodes.test.ts:110` escapes the apostrophe in a
  plan title, so `grep -F` misses it; the fix round had handed back) and m3 (the after-hours bars at 0.35 opacity,
  nearly invisible in dark: at least 3:1 against `--surface`, plan row 19) go to FD-80's brief; m4 (the empty state's
  placement) to FD-86 (row 20); `usePolling`'s missing test to FD-89 (row 21); m2 and m5 need nothing.

- FD-102's review minors (PM consult 62): m1 (`demo/history/run.test.ts`' hung-rows `before` term tolerates rows hung
  on any older conversation; narrow it to the three approval items) to FD-87, else FD-89; m3 (`ReviewCard.tsx:287`
  "Private follow-up open" reads as a state on a resolved item: "View private follow-up") to FD-85, else FD-86; m2
  and m4 need nothing. FD-89: after a history run no `web_requests` row is open (one `run.test.ts` assertion, red
  first).
- FD-148's review m1 (for the PM to route): `detect.ts`' outbound guarantee check cancels a hit only on a question
  word or negation in the three words before it, so "Is there a money back guarantee?" reads as a guarantee (the
  hyphenated form did already, before FD-148). Nothing in the repo sends such a sentence; the fix is the detector's
  question list.
- Help articles (FD-82 Part 2, 10:11): `web/src/features/help/articles/reports.md` describes only Live operations;
  FD-80 squashed first (`c42ca0d`, 11:36), so FD-82's close (or its fix round) adds a short KPIs-tab section (its
  five groups, admins only), with `articles.test.ts` green. No ring-time setting exists; if one is ever built,
  `phone-line.md` gains it.
- KPIs (FD-80's review, 11:27): m1 `web/src/lib/usePolling.ts` keeps a late answer for an earlier range, so after 90d
  then 30d the KPIs tab can show a spinner until the next tick; discard an answer whose load is no longer current
  (FD-79's Live tab shares the hook; probe `.agents/FD-80/review-scratch/ready-m1.dom.test.tsx`), for FD-89. m2 the
  cards' count-up replays on each range change (plan: on first load), for FD-86.
- Mobile (FD-85's review, 11:45): m1 `web/src/app/Shell.tsx` L68 `open = opened && !wide` ignores the phone query, so
  a drawer opened at 768-1023 px leaves `<header>` and `<main>` inert when the window narrows below 768 px; `open =
  opened && !wide && !phone`, for FD-86. m2 `ReviewCard.tsx` L287's "View private follow-up" (FD-102's m3) is held by
  no test, for FD-89.
- Help (FD-82's review, 12:00): m1 `web/src/features/help/articles.test.ts` L223's slug regex excludes `?`, so a link
  like `/help/nosuch?x=1` falls through to `linkTarget`, which takes it as `/help/:slug`; cut the query before the
  regex. No article has one. For FD-89.
- Plan text (PM consult 71, 12:52): the plan's line 49 still says origin is Prima's live repository; CLAUDE.md (since
  2026-11-10) has origin as this product's own repository and Prima's as the remote `prima`. CLAUDE.md wins; the plan
  line sits inside a hard rule, so it is left for the user to reword.

## Needs you
- [ ] 2026-11-14 · FD-82's help articles: the setup-guide PDF the plan names is on your Mac, not on the build server,
  so they are written from the app's screens. To have them follow it, copy it to `.agents/FD-82/guide.pdf` before
  about 10:15 (recommendation: no action)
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
- 2026-11-14 03:41 · PM consult 60 (`.agents/PM/consult-60.md`): FD-84 brief (03:18) at e041aa1, Part 1 dispatched
  03:23: its history part waits for FD-102's squash, its responder and Settings lines for FD-83's; a 3-5 survey
  answer re-resolves the thread; FD-80's KPI route gets its own module. FD-83 SEC review brief (03:24): at bd2c455,
  no review merge, 106 committed plants + 5 own. FD-102 Part 4: the staff test allows the notice read by path prefix,
  its count pinned; September's $1,074 per booked patient is upstream and on no screen (FD-80 note). Plan rows 1-15.
- 2026-11-14 04:27 · PM consult 61 (`.agents/PM/consult-61.md`): FD-102 review brief (no review merge, p3 held out);
  FD-148, the chore of four minors, building since 04:06, closing after the plants run; FD-83 round 1 routing agreed;
  FD-84 Q1 survey job joins the scan's list, Q2 greeting kept (disclosure), Q3 reopened threads skipped
  (part2-notes.md); FD-81 and FD-105 briefs ready for FD-83's squash (real anchors; the runner gets its engine from
  compare.ts, the fingerprint carries the model); plan rows 6-14 to paste.
- 2026-11-14 04:40 · PM consult 62 (`.agents/PM/consult-62.md`): FD-102 B1 (FD-69's web-request scan fails on the
  history's form replay) closed by the orchestrator's test-only commit: `demo/history` joins the scan's callers, with
  comments and a renamed title, no fix round. Its requests are answered in their day's transaction, hours old, and no
  live sender names one. m1 to FD-87, m3 ("View private follow-up") to FD-85, m2 and m4 accepted; FD-89 checks that
  no history request stays open. Plan rows 1-3 after the commit.
- 2026-11-14 05:50 · PM consult 63 (`.agents/PM/consult-63.md`): FD-80's brief (`.agents/FD-80/brief.md`) in three
  parts: Part 1 (the KPI frame, front desk, patients) now; Part 2 (operations, money, growth, the 5 s timeout, the
  90-day bound) at its hand-back; Part 3 (web, shots on 3980-5980) after FD-84's squash. Adds `failed`; cost per
  booked shows last month's delta, no sparkline. Carries FD-79's m1 and m3 (after-hours bars at 0.8, 3:1). Plan rows
  1-11. FD-83 gate 102: likely cause sent.
- 2026-11-14 06:26 · Orchestrator, at the user's ask to check the build wastes no time (PM charter, "Orchestrator
  rulings"): the last part and every fix round run the full server suite before hand-back (three close gates failed
  on unlisted files today); a task starts stacked on an approved branch in its close (FD-81, FD-105 on `3b3cb99`);
  re-reviews resume only under ~200K tokens; briefs written ahead; 7 slots, 6 building.
- 2026-11-14 07:25 · PM consult 64 (briefs ahead): FD-85 (4 parts, 1-3 before FD-81 and FD-83; its loop in jobs.ts),
  FD-87 (4 parts, 1 and 2 may run at once; lists add site_chat_starts, integration_tools, schema_migrations,
  test_comparisons, waitlist_fill_since; boot-only jobs on first start; Part 4 may stack on FD-85's approved tip) and
  FD-82 (3 parts, Part 1 before FD-81; articles from the screens) briefed; FD-148's m1 to FD-89, and its close still
  after the plants run; cycle scan needs an absolute path; plan rows 1-17 (`3e76828`).
- 2026-11-14 08:17 · PM consult 65: FD-84's review briefed (reviewer · sonnet · high from 08:06; no review merge, no
  rig; verbose scoped calls for per-test durations; plants p1 a capped survey pushed to a later day, p2 a 73 h answer
  window, p3 held out); the history's /emergency|complaint/ accepted; the live survey after an uncarded emergency or
  complaint scenario goes to FD-89 with a red test; FD-80 Part 3 may stack on FD-84's approved tip; FD-87 Part 1 at
  FD-84's approval, or at a CHANGES REQUIRED that touches none of its files (the orchestrator accepted that reading,
  08:18), and before FD-80 Part 3; plan rows 1-2.
- 2026-11-14 08:40 · PM consult 66: FD-105's review briefed (reviewer · sonnet · high from 08:37; no review merge, no
  rig; plants p1 same_model removed, p2 the second run's state check dropped, p3 held out: the runner's fingerprint
  without the run's model); 056 confirmed free; Part 1's three choices and Part 2's seams 1-3 and 5 accepted, seam 4
  checked by reading; FD-42's m2-m4 found closed, consult 43's suite-replay item to FD-89 (plan row 1); the audit
  lists keep both lines at the later of FD-84's and FD-105's squashes.
- 2026-11-14 08:42 · Orchestrator: consult 66's ruling 7 ("if the harness also denies the plant, you run it by hand")
  is overruled. A command the permission classifier denied an agent is never run by the orchestrator in its place; if
  FD-82's reviewer is denied the `dangerouslySetInnerHTML` plant too, it goes to the user (Needs you).
- 2026-11-14 09:14 · PM consult 67: FD-81's review briefed (reviewer · sonnet · high, fresh; no review merge: main
  db967c0, FD-84's squash, merges clean; no rig, 5 shots; plants p1 an optional item counted, p2 a throw read as
  done, p3 held out: forChannel named in checklist.ts, caught by the gate scan); Part 2's seams 1, 2, 4 and 5
  accepted, seam 3 checked; the sticky card's overlap to FD-86 and the card's DOM test to FD-89; FD-84's and FD-105's
  m1-m3 to FD-89 (plan rows 1-3); FD-82 Part 2 stacks on FD-81's approved tip.
- 2026-11-14 10:40 · PM consult 68: FD-80's review briefed (reviewer · sonnet · high, fresh, running from 10:36;
  3a28cd5 against main cc2f756, no further merge; no rig, no flows, 6 shots; plants p1 previous without the
  data-start check, p2 Sparkline's flat series, p3 held out: the KPIs run one after another, caught by the hang
  window); seam 2 (hero three outside the groups) accepted; seam 7 (ellipse dot) to FD-86; seam 8 (the funnel's "29
  days") to a fix round or FD-89, with three demo minors (plan rows 1-2); the plants run at 39 of 67.
- 2026-11-14 11:55 · PM consult 69: FD-85 review brief (ac5dff6 vs 7535c56, no rig, 10 shots; p3 held out, the loop
  on nowMs(), expected missed → test-only). FD-82 std; review brief (4700936 vs 671e6ec; p3 the scan's first red; B1:
  //host has no test → test-only at close); FD-82 carries reports.md KPIs (fix round, else close). FD-87 Part 4
  starts now on FD-85's ac5dff6; an FD-85 fix round touching App.tsx, settings/index.tsx or PhoneSettings.tsx waits
  for it. /help phone lines: the first merge that joins FD-82 and FD-85 adds them.
- 2026-11-14 12:04 · PM consult 70 (FD-87 Part 3's questions; `part4-additions.md`): consult 69's rulings kept, and
  the `visibility_sync` re-insert moved directly under the clear (`14dfe1d`); `limits.days`, so the whole-reset test
  runs a 28-day history (91 in production, shown by the rig); `DEMO_HISTORY=off` with a bare POST confirmed
  (`history_failed`, the rest done), and the dialog always sends `history`; Part 4's growth-count check defined, with
  the syncs only if lower; plan rows 1-3; FD-86 in parts, its Part 1 at FD-82's squash (consult 71 writes the brief).
- 2026-11-14 12:52 · PM consult 71 (FD-86's and FD-88's briefs, the plants gate): FD-86 in three parts, Part 1 beside
  FD-87 behind a guard on its files (ruling 71.1: FD-87's CSS in stylesheets of its own); FD-88 in two, Part 1 now
  and Part 2 stacked on FD-86's approved tip; the M5/M6 plants gate NOT GREEN at a1fda8f by one test gap, closing at
  a third top-up after FD-149 (seven renewals, plants.test.ts widened, the consent ready test) and FD-148's squash;
  FD-89 in two parts, Part A at FD-87's squash; FD-86's rig waits out the weekend history defect; plan rows 1-14.
