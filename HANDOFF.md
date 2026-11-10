---
status: active
phase: FD · M0 Foundation
next: FD-27 narrow fix + re-review · FD-13 review · FD-10 build · then FD-53; FD-5 after FD-27
tests: main · server 705/705 · web 104/104 · smoke 2/2 (2026-11-10 09:03, quick gate after FD-7)
updated: 2026-11-10 09:30 +04
---

# Medical RevOps (dental) — HANDOFF

This repository is being pivoted from Lead Desk (Prima, real estate) into **Medical RevOps**, an AI front desk and
practice-operations product for dental practices; the first install is Atlantic Dental, on fictional patients, with
every external system mocked. Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md` (task index FD-1…FD-89; each task's contract is written
into it before its dispatch). Project rules: `CLAUDE.md`. Prima's own HANDOFF and archive:
`docs/archive/prima/`.

**Never push from this repository until `origin` points at a new repo: it is still `Rezasz/prima-lead-desk`, whose
`main` deploys Prima's live app.**

## Resume here
2026-11-10 07:00 — the user delegated decisions to an Opus xhigh consultant agent; the run is autonomous and
multi-agent. 06:58 the user asked for a progress article (graphs of work done and remaining, time estimates): it is
published at https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (Next steps 6). Design and plan are committed. Spec-phase reports: `.agents/FD-spec/` (consultant.md, builder-check.md,
reuse-map.md).

In flight (worktree `.claude/worktrees/agent-<id>`, branch `worktree-agent-<id>`):
- FD-27 · Guardrail detectors and plants runner (SEC) — worktree `agent-ac771065940d16022`. Review 06:59 CHANGES
  REQUIRED (`.agents/FD-27/review.md`); fix 1 (`d00a992`, `da6ce98`; `.agents/FD-27/fix1-report.md`); re-review 07:39
  CHANGES REQUIRED (`.agents/FD-27/rereview.md`: `$` plant missed 12/13, more emergency wordings, dates and times read
  as amounts, M2–M6, m1–m7). Fix round 2 of 2 (the last) by a fresh general-purpose opus high id `a8f77b2e82c1a8380`,
  dispatched 07:41 (progress `.agents/FD-27/fix2-progress.md`, red `fix2-red.log`, gate `fix2-gate.log`; save its
  hand-back to `.agents/FD-27/fix2-report.md`). Handed back 08:06 (`a7f3225`, `76d48f5`; gate server
  832 passed | 2 skipped, web 104/104, smoke 2/2; 18 plants, 5 new, not run). Re-review 2 by a fresh general-purpose
  opus high id `a986b8ce6f7fb3e34`, dispatched 08:08 (progress `.agents/FD-27/rereview2-progress.md`, scratch
  `.agents/FD-27/rereview2/`; report → `.agents/FD-27/rereview2.md`). No file overlap with main (merge-tree clean).
  Re-review 2 08:23 CHANGES REQUIRED (`.agents/FD-27/rereview2.md`): round 2 narrowed rules — 58 of 135 adversarial
  inputs round 1 got right are now wrong (missed emergencies when a message mentions brushing; price, diagnosis,
  guarantee leaks); 18/18 plants caught; gate green; candidate fixes F1–F6 in `.agents/FD-27/rereview2/candidate-fix.mjs`
  restore 51/58 (full gate not run on them). Fix rounds spent → stopped, under Needs you; per the user's delegation the
  consultant (general-purpose opus xhigh id `a15168871573167bb`, dispatched 08:27) decides; its answer → `.agents/FD-27/consultant.md`.
  Consultant 08:34: a third and last fix round, fixed scope and merge conditions (`.agents/FD-27/consultant.md`). Fix
  round 3 by a fresh general-purpose opus high id `ab8444fc17f373044`, dispatched 08:36 (progress
  `.agents/FD-27/fix3-progress.md`, red `fix3-red.log`, gate `fix3-gate.log`; hand-back → `.agents/FD-27/fix3-report.md`).
  Handed back 08:54 (`44a934e`, `6b3a5e3`; `.agents/FD-27/fix3-report.md`): restored 51/58, still wrong only the 7
  named, newly wrong 0, emergencies 18/18, corpus byte-identical, gate server 843 passed | 2 skipped | 3 todo; it
  reports two new over-flags (F1b `like`, M2 introductions). Re-review 3 by a fresh general-purpose opus high id
  `a551f4bcf9fde3f19`, dispatched 08:55 (progress `.agents/FD-27/rereview3-progress.md`, scratch `.agents/FD-27/rereview3/`;
  report → `.agents/FD-27/rereview3.md`): held-out set first; the 135 and the held-out set against `da6ce98`, `76d48f5`
  and round 3; merge conditions 1–9; for each failing outbound edit, the counts with that edit alone reverted.
  Re-review 3 09:14 MERGE (`.agents/FD-27/rereview3.md`): conditions 1–9 pass; 51/58 restored; plants 27/27; gate
  server 843 | 2 skipped | 3 todo. But a post-diff probe finds 16 outbound over-flags from 7 edits (fail-safe
  handoffs); a literal reading of the Fallback reverts all 7 → 18/58 restored → STOP. The reviewer recommends merging.
  Consultant 2 (general-purpose opus xhigh) id `ae43d6610d33be95e`, dispatched 09:16, decides: answer →
  `.agents/FD-27/consultant2.md`. Then act on it (merge, fallback agent, or Needs you).
  Consultant 2 09:26: NARROW — take only the dash delimiters out of F3a's `CONDITION_END` (+ comment, one test, one
  plant), keep the other six edits. Narrow agent (general-purpose opus, SEC, in the task worktree) id `<pending-narrow>`,
  dispatched 09:30 (red → `.agents/FD-27/narrow-red.log`; report → `.agents/FD-27/narrow-report.md`). Then a fresh
  general-purpose opus high re-review with consultant2.md's checks 1–5 (→ `.agents/FD-27/narrow-review.md`), then the
  SEC landing. If any check fails: squash-merge `6b3a5e3` as re-review 3 passed it, dash split to FD-38. FD-5 waits.
- FD-91 · Mock Dentrix visit history before the window — `implementer` id `a2539dec4d2e3b5e4`, dispatched 08:46 from `5d33d52`
  (worktree isolation; progress `.agents/FD-91/progress.md`, red `red.log`, gate `gate.log`; hand-back →
  `.agents/FD-91/report.md`). Handed back 08:56 (`4073f64`; 1537 history visits, 273 patients; server 673 green). Review
  by `reviewer` id `a4e7dffee1627a374`, dispatched 08:57 (progress `.agents/FD-91/review-progress.md`; report →
  `.agents/FD-91/review.md`); the fix round then also takes decision 3 (`.agents/FD-91/report.md`, end).
  Review 09:07 CHANGES REQUIRED (M1 ~50 recall patients a dataset without history; M2 child codes by today's age;
  minors; plants 3/3; gate green). Fix round 1 of 1 by a fresh `implementer` id `aa6e196045e09410c`, dispatched 09:08
  (progress `.agents/FD-91/fix1-progress.md`, red `fix1-red.log`, gate `fix1-gate.log`; hand-back →
  `.agents/FD-91/fix1-report.md`). Then a re-review by a fresh `reviewer`.
  Handed back 09:15 (`0119082`; probe bounds 0 met on 15 datasets; gate server 678/678). Re-review by a fresh
  `reviewer` id `ad832f653e14b0d78`, dispatched 09:16 (progress `.agents/FD-91/rereview-progress.md`; report →
  `.agents/FD-91/rereview.md`). No fix rounds left.
  Re-review 09:26 APPROVED (`.agents/FD-91/rereview.md`; 6/6 fixed; byte-identity 24/24; plants 3/3; gate 678/678).
  Merging 09:30 (squash), then the quick gate → `.agents/FD-91/merge-gate.log`.
- FD-9 · PMS tool contract and mock Dentrix read tools — `implementer` id `a4a41fef38a432ae1`, dispatched 09:04 from `b791dc3`
  (worktree isolation; progress `.agents/FD-9/progress.md`, red `red.log`, gate `gate.log`; hand-back →
  `.agents/FD-9/report.md`). Then a `reviewer`.
  Handed back 09:15 (`924bba6`, `e49b9fd`; gate server 728/728). Review by `reviewer` id `a1589da5994067ed5`, dispatched
  09:16 (progress `.agents/FD-9/review-progress.md`; report → `.agents/FD-9/review.md`).
  Review 09:26 APPROVED (`.agents/FD-9/review.md`; probe 45/45 within bounds; plants P3 caught, P1 and P2 survived —
  test gaps carried into FD-10 with the participation fix). Merging 09:30 (squash), then the quick gate →
  `.agents/FD-9/merge-gate.log`.
- FD-13 · Mock SMS and email providers — `implementer` id `a942eca89f114d981`, dispatched 09:16 from `eccfe02` (worktree
  isolation; progress `.agents/FD-13/progress.md`, red `red.log`, gate `gate.log`; hand-back → `.agents/FD-13/report.md`).
  Then a `reviewer`.
  Handed back 09:26 (`eed7721`, `f3d6ac4`; gate server 726/726). Review by `reviewer` id `<pending-r13>`, dispatched
  09:30 (progress `.agents/FD-13/review-progress.md`; report → `.agents/FD-13/review.md`).
- FD-10 · Mock Dentrix write tools and change log — `implementer` id `<pending-fd10>`, dispatched after FD-9's merge and
  quick gate (worktree isolation; progress `.agents/FD-10/progress.md`, red `red.log`, gate `gate.log`; hand-back →
  `.agents/FD-10/report.md`). Then a `reviewer` that re-runs FD-9's plants P1 and P2.
- Merged: FD-8 07:09, FD-1 07:11, FD-2 07:41 (quick gate on main 07:43 green: server 597/597, web 87/87, smoke 2/2,
  `.agents/FD-2/merge-gate.log`), FD-4 07:58 (re-review APPROVED 07:56, `.agents/FD-4/rereview.md`; full gate in
  `~/Developer/dental-gate` on the merge commit → `.agents/FD-4/merge-gate.log`), FD-3 08:21 (re-review APPROVED 08:20,
  `.agents/FD-3/rereview.md`; quick gate red on a stale vitest transform cache →
  `.agents/FD-3/merge-gate.log`; fixed by `75fea26`, quick gate green 08:25: server 666/666, web 104/104, smoke 2/2,
  `.agents/FD-3/merge-gate2.log`), FD-7 09:03 (re-review APPROVED 09:01, `.agents/FD-7/rereview.md`; quick gate →
  `.agents/FD-7/merge-gate.log`).
Uncommitted: HANDOFF.md (this note).

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `~/Developer/dental-gate` after the FD-27 merge (SEC) and every 3–4 merges (last: the FD-4 merge).
4. Dispatch as dependencies merge, at most 3 build-running agents (re-read each contract's file map against main
   first): FD-9 and FD-13 after FD-7; FD-10 and FD-53 after FD-9; FD-5 (SEC) after FD-27; FD-6 and FD-11 after FD-5;
   FD-90 and FD-14 after FD-6; FD-12 after FD-9 + FD-11; FD-17 after FD-10 + FD-13; FD-28 after FD-12.
5. Contracts in the plan: FD-1–FD-24, FD-27, FD-28, FD-53, FD-90, FD-91, FD-92. Next to write, in dispatch order:
   FD-25, FD-26, FD-29, FD-30, then FD-31 onward.
6. Progress article https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW — published 08:00 (snapshot 07:59, FD-4 merged).
   Data script and page in `.agents/article/` (`python3 -I .agents/article/progress-data.py <out-dir> --print`; update
   its BRANCHES / MERGED_CODE first). To refresh: upload the 8 JSON files as assets, `set` each `datasets/<id>` with the
   new `/_blob/<id>` url and `if_version`, delete the old assets. Refresh only when the user asks.

After a restart every agent listed above is dead: check `git worktree list` and each `progress.md`; keep a finished
report, otherwise judge the partial diff in its worktree and re-dispatch or finish it.

Environment (checked 06:00): permissions `defaultMode: auto`; a fresh worktree installs with
`pnpm install --frozen-lockfile --offline` in 3 s and better-sqlite3 loads. Full gates run in the detached worktree
`~/Developer/dental-gate` (`git -C ~/Developer/dental-gate checkout --detach <commit>`, then install, build, test).
This repo was copied from `~/Projects/Prima LeadDesk`: its 16 copied worktree registrations pointed at Prima's real
worktrees (a `git worktree remove` here would have deleted Prima's work), so they were moved to the session
scratchpad; `git worktree list` now shows only this repo. The `.claude/worktrees/agent-*` folders dated Oct 24 are
copies whose `.git` files point at Prima's repository: never run git inside them, never merge from them.

## Tasks

| ID | Task | Status | Started | Finished |
|---|---|---|---|---|
| FD-S | Design (spec) and consultant approval | done | 2026-11-10 05:23 | 2026-11-10 06:14 |
| FD-P | Implementation plan | done | 2026-11-10 06:14 | 2026-11-10 06:34 |
| FD-1 | Remove the real-estate integrations | done | 2026-11-10 06:34 | 2026-11-10 07:11 |
| FD-2 | Contracts by area, route registry, union merge | done | 2026-11-10 07:12 | 2026-11-10 07:41 |
| FD-3 | Clock, practice profile and local time, US phone region, fictional-data mode | done | 2026-11-10 07:42 | 2026-11-10 08:21 |
| FD-4 | Theme (light/dark), brand and navigation shell | done | 2026-11-10 07:12 | 2026-11-10 07:58 |
| FD-5 | Audit log | todo | | |
| FD-6 | Staff, roles, break-glass owner, Atlantic staff seed | todo | | |
| FD-90 | Staff password sign-in and team management | todo | | |
| FD-91 | Mock Dentrix visit history before the window | done | 2026-11-10 08:46 | 2026-11-10 09:30 |
| FD-7 | Mocks process skeleton and in-process harness | done | 2026-11-10 08:27 | 2026-11-10 09:03 |
| FD-8 | PMS entity contract and mock Dentrix dataset generator (pure) | done | 2026-11-10 06:34 | 2026-11-10 07:09 |
| FD-9 | PMS tool contract and mock Dentrix read tools | done | 2026-11-10 09:04 | 2026-11-10 09:30 |
| FD-10 | Mock Dentrix write tools and change log | active | 2026-11-10 09:30 | |
| FD-11 | Encrypted integrations store | todo | | |
| FD-12 | Connector registry, role contracts, contract check, URL safety | todo | | |
| FD-13 | Mock SMS and email providers | review | 2026-11-10 09:16 | |
| FD-14 | Conversation core (patient and operations kinds), teams, labels | todo | | |
| FD-15 | Channel abstraction and signed inbound webhooks | todo | | |
| FD-16 | Send gate: kill switch, window, caps, opt-outs, demo allowlist | todo | | |
| FD-17 | Patient simulator and Dentrix appointment book (mocks pages) | todo | | |
| FD-18 | CRM sync from Dentrix | todo | | |
| FD-19 | Patients API with view audit | todo | | |
| FD-20 | Patients list, filters, record panel | todo | | |
| FD-21 | Patient page (thin) | todo | | |
| FD-22 | Retire the leads core; WhatsApp into conversations; fictional-mode inbound drop | todo | | |
| FD-23 | Reply-time promises in business minutes; teams and labels API | todo | | |
| FD-24 | Inbox API | todo | | |
| FD-25 | Inbox web: list and thread | todo | | |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | todo | | |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | fix | 2026-11-10 06:34 | |
| FD-28 | Scheduling rules and slot finder | todo | | |
| FD-29 | Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers | todo | | |
| FD-30 | Assistant engine: identify, scenarios, policies, completion check, guards, trace | todo | | |
| FD-31 | Waitlist and cancellation fill | todo | | |
| FD-32 | Staff callbacks | todo | | |
| FD-33 | Atlantic install seed: assistant, scenarios and policies, guardrails, teams, promises, callback hours | todo | | |
| FD-34 | Playground with step trace | todo | | |
| FD-35 | Today v1 | todo | | |
| FD-36 | Demo 1 flows end to end; milestone gate | todo | | |
| FD-37 | Scenario editor with the @action picker | todo | | |
| FD-38 | Guardrails screen | todo | | |
| FD-39 | Knowledge documents and retrieval | todo | | |
| FD-40 | Assistant setup screen and setup score | todo | | |
| FD-41 | Teams, labels, macros, routing rules and promise settings | todo | | |
| FD-42 | Test cases and suites | todo | | |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-44 | Workflow engine and scheduler (claims, audience preview, batch caps) | todo | | |
| FD-45 | Workflows pages with live diagrams | todo | | |
| FD-46 | Cadence editor (blank or copy, code-defined audiences) and runs view | todo | | |
| FD-47 | Recall workflow (call steps fall back to SMS) | todo | | |
| FD-48 | Play the night | todo | | |
| FD-49 | Treatment follow-up with reasons | todo | | |
| FD-50 | Balance reminders | todo | | |
| FD-51 | Report engine and the morning huddle | todo | | |
| FD-52 | Treatment list, AR aging and weekly summary | todo | | |
| FD-53 | Mock eligibility, payer portals and referral network | todo | | |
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
| FD-78 | Demo history generator | todo | | |
| FD-79 | Reports: live operations | todo | | |
| FD-80 | Reports: roadmap KPIs | todo | | |
| FD-81 | Setup checklist | todo | | |
| FD-82 | Help centre | todo | | |
| FD-83 | Integrations screen; LLM keys in the store | todo | | |
| FD-84 | Deferred items: model comparison, lifecycle map, survey, hand-logged calls | todo | | |
| FD-85 | Mobile polish: bottom bar, sheets, More, quick actions | todo | | |
| FD-86 | Dark-mode audit and visual QA | todo | | |
| FD-87 | Demo reset | todo | | |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | todo | | |
| FD-89 | Final whole-branch security review | todo | | |

## Needs you
- [x] 2026-11-10 · FD-27: re-review 3 says MERGE (all 9 conditions pass) but 16 outbound over-flags from 7 edits
  sit outside the named sets; the literal Fallback would revert them and stop the task (recommendation: merge,
  carry the over-flags to FD-30/FD-38 — the consultant decides in your place, `.agents/FD-27/consultant2.md`).
  Consultant 09:26: NARROW — remove only the dash split, re-check, merge; the rest carried to FD-30 and FD-38.
- [x] 2026-11-10 · FD-27 (SEC) has spent its 2 fix rounds and re-review 2 found round-2 regressions (missed
  emergencies, price/diagnosis/guarantee leaks): allow a third, tightly scoped fix round — the reviewer's F1–F6 plus
  M1–M3, its inputs pinned as tests — then a fresh SEC re-review? (recommend yes; delegated to the consultant)
  — answered 08:34 by the consultant: yes, amended (`.agents/FD-27/consultant.md`).
- [ ] 2026-11-10 · A new GitHub repository for this product, then point `origin` at it (recommended: a private
  `Rezasz/medical-revops-dental`). Until then nothing is pushed.
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key (DeepInfra or OpenAI) entered in Settings → Integrations once that screen exists, to see
  the assistant live. All tests use a scripted model, so the build does not wait on it.

## Decisions
- 2026-11-10 05:19–06:12 · Spec-phase decisions (user and consultant): the pivot to a dental product, Atlantic
  alone, the CRM synced from Dentrix, channels, build order and autonomous mode, the design-handoff scope, the
  consultant's design verdict (binding MUST changes) and builder-check answers. They are in the spec (§9, §11,
  §11.1); full text moved to `docs/handoff-archive.md` (2026-11-10 08:09).
- 2026-11-10 06:32 · Plan (my calls): 89 tasks FD-1…FD-89 with a risk class each. The weekly block template lives in
  mock Dentrix (PMS tool `list_schedule_blocks`; emergency blocks carry `hold_until`, seeded 13:00) — the app keeps
  appointment-type rules (spec §6.7 updated). The practice is open Mon–Fri, matching the Mon–Fri huddle. FD-1 removes
  only the real-estate integrations; lead sources and the leads core stay until FD-22 retires them. The
  planted-defect runner is part of the server build (`node server/dist/devtools/run-plants.js`), so it is
  type-checked.
- 2026-11-10 07:00 · FD-27 guardrails (consultant): the emergency detector checks every supported language whatever
  `langs` says; the other detectors stay gated by `langs`. A missed emergency is the one failure with physical harm; a
  false one costs one handoff.
- 2026-11-10 07:58 · FD-4's composer acceptance test is named "the lead composer sits flush with the bottom edge,
  leaving no gap for the conversation to show through" instead of the contract's "…flush to the bottom of the viewport
  on phones": the orchestrator asked for a name that states the guarantee the old tab-bar test carried.

- 2026-11-10 08:06 · FD-6 / FD-90 contracts (my calls): a session's lifetime is set at sign-in from the role then (owner
  and staff admins 7 days, staff 30); a role change ends the member's sessions, as deactivation does; the
  must-change-password rule follows the member whatever the sign-in method; passwords use bcryptjs (already the PIN
  hash, no new dependency). FD-90 is added to the index (M0, SEC, needs FD-6) and to FD-36's dependencies.

- 2026-11-10 08:25 · Vitest keeps compiled test files in `node_modules/.vitest-cache`, keyed by the file's own content:
  a template dynamic import over a folder is globbed at compile time, so a file added later is "unknown" until the
  test file changes. Folder-scanning tests import by file URL at run time (`75fea26`); new ones must too.

- 2026-11-10 08:34 · FD-27 (consultant, per the user's delegation; `.agents/FD-27/consultant.md`): a third and last fix
  round limited to `detect.ts`, `detect.test.ts`, `plants/guardrails.plants.json` — F1–F6 as strict TypeScript, M2
  sign-offs, M3 passive coverage, E1 (post-op words in the heavy-bleeding list; "hard for me to breathe") — with named
  negatives and one plant per edit group. Merge only if no emergency round 1 caught is missed, nothing right at
  `76d48f5` goes wrong, ≥51 of 58 regressions restored (7 named misses allowed), over-flag bounds hold, every plant
  caught, full gate green. Fallback: an emergency rule that regresses goes back to round 1's text; an outbound edit
  that regresses goes back to round 2's. Anything else stays unmerged for the user; no fourth round. FD-30
  requirements carried to the plan's notes.
- 2026-11-10 08:35 · FD-7: the mocks store's `reset` clears documents and changes but sequence numbers keep rising, so a
  sync cursor held across a reset cannot miss new changes (implementer's call, accepted; FD-18 relies on it).

- 2026-11-10 08:47 · FD-91 added (orchestrator): the mock Dentrix holds visits only three weeks either side of today, so
  most patients would show no visit history, against G3 and the user's "all the patients and their visit histories".
  FD-91 adds three years of completed past visits to FD-8's generator in its own random stream (every existing value
  byte-identical, pinned by a hash). Additive, mocks only; FD-18's full sync walks it.
- 2026-11-10 08:47 · FD-7 fix round (`.agents/FD-7/review.md`, decision at the end): mocks modules declare their secrets
  (`MockModule.secrets`, read with `ctx.secret`), the harness generates them and takes env overrides, so later mocks
  tasks never edit the harness.

- 2026-11-10 08:57 · FD-91 (orchestrator; `.agents/FD-91/report.md`, end): a `last_visit` on a closed day keeps its
  visit there; completed treatment items newer than `last_visit` get no visit; patients last seen inside the window
  also get history, chained back from their earliest window hygiene visit (fix round).

- 2026-11-10 09:07 · FD-20 (orchestrator): the Patients screen lists Dentrix patients only; a non-patient contact is a
  conversation with no patient and stays in the inbox (spec §6.8's "adds a non-patient contact" is starting a
  conversation to an address, FD-26). FD-19 gained `recall.booked`, upcoming visits and a conversations route for
  the screens.

- 2026-11-10 09:18 · FD-22 split (orchestrator): FD-22 keeps WhatsApp into conversations, the shared assistant trigger
  (debounce and per-conversation lock) and the fictional-mode inbound drop; a new FD-92 (SEC, migration 015) retires
  the leads core — code, screens and tables — after it. FD-25, FD-30 and FD-36 now also wait on FD-92. A message
  typed on the business phone is a new actor, `business_phone` (FD-14), and resets the reply cap (FD-16).

- 2026-11-10 09:30 · FD-27 consultant decision 2 (`.agents/FD-27/consultant2.md`): the Fallback reverts an edit only for a
  failed merge condition; all nine pass, so `6b3a5e3` stands except the dash split in `CONDITION_END` (post-op care
  written with dashes read as a diagnosis), removed by a narrow change with its own checks. Over-flags and lexicon gaps
  go to FD-30 (scripted replies, times with minutes or AM/PM, four inbound emergencies that block its merge) and FD-38.
- 2026-11-10 09:30 · FD-9 merges as approved with no fix round: no runtime change was needed; the two test gaps (cross-room
  availability, summary fields), the `read.ts` handler for `list_patient_notes`, the UTC note and the participation
  answer (`in_network: null` + `plan_types` when the plan type decides it) go into FD-10; the removed-owner rule into
  FD-18; the year-of-visits windows into FD-53. FD-13: an undeliverable SMS is `failed` straight from pending.
- 2026-11-10 09:30 · FD-91 merges as approved; its minors 1, 2, 4 and 5 go to Follow-ups and minor 3 (up to five cleanings a
  year) into FD-53. FD-92 keeps the polling hook as `web/src/lib/usePolling.ts` for the inbox.

## Follow-ups
- FD-91 re-review minors (`.agents/FD-91/rereview.md`): (1) a recall visit is dropped when the hygiene chair is full
  (`generate.ts:831`; 2 gaps in 24 datasets, seed 1 / 2027-03-01; fix: widen the drift to 14 − |jitter|); (2)
  treatment visits before the patient's record (`generate.ts:803`, 19 in 24 datasets); (4) a treatment item with no
  visit when its only allowed day is closed (seed 5 / 2027-03-01 `ti_047_1`); (5) an established patient with a
  cancelled window new-patient exam keeps treatment history (seed 77 `pat_0287`).
- FD-91 (`.agents/FD-91/fix1-report.md` Q2): history visits dated before their patient existed have
  `created_at` clamped to the patient's but `updated_at` at the visit day, so `updated_at` < `created_at` on 0–22
  first visits a dataset (accepted; nothing reads history stamps).
- FD-91 (`.agents/FD-91/review.md` minors 5–8): the history test's 30-day make-up branch is a catch-all, never
  exercised (chain gaps ≥ 76 days); cancelled history visits stamp `updated_at` at the visit day 23:00 (accepted);
  the window can book a no-show or cancelled hygiene visit within 30 days of a history anchor (FD-8, accepted);
  history never touches a patient's `updated_at`, so nothing may infer visits from it.
- FD-7 (`.agents/FD-7/review.md` minor 3, decided): an MCP tool whose output is an array gets no `structuredContent`;
  every PMS tool returns an object (FD-9's contract), so nothing hits it today.
- FD-7 (`.agents/FD-7/rereview.md` minor 1): a batch with two calls sharing one id, one with non-object arguments,
  answers once with `invalid_args` and the other call never runs (invalid JSON-RPC anyway; logging only).
- FD-3 re-review minors: the wall-clock scan misses `globalThis.Date.now()` and reads after a `//` inside a string
  (`server/src/lib/clock.test.ts:18-31`; blank string literals before stripping comments); `anyPhone` turns 9 or 11+
  bare digits into foreign numbers (`server/src/lib/phone.ts:45`, reaches only `ADMIN_MOBILE`; null unless `+`/`00`);
  the agents `created_at` test was never seen red on its own assertion.
- README `ADMIN_MOBILE` row still gives UAE examples (`050…`, `00971…`); `050…` no longer parses under the US rule (FD-3
  fix report). Fix with the other UAE leftovers.
- UAE leftovers in tests and seeds (FD-3 review): `server/test/helpers.ts:60-61,162,178,233` (+971 numbers, Budget
  (AED)), `wa/sender.test.ts`, `routes/agents.test.ts`, `routes/auth.test.ts`, `tests/smoke/flow.test.ts:33,57,96`,
  `env.test.ts:64`, `web/src/lib/api.test.ts:12`, `web/src/lib/format.test.ts:6` ("Dubai Hills"); `routes/leads.ts:139`
  strips a leading 0 when searching phones (UAE rule; leads retire in FD-22). FD-6 and FD-22 replace most; FD-89 sweeps.
- Web `practiceToday()` uses the browser clock, so the demo offset doesn't reach the web — FD-58 (demo time controls).
- FD-4: the drawer-close and theme-storage hooks (`web/src/app/Shell.tsx:56-58`, `web/src/app/theme.ts:57-69`) have no
  automated test (web tests run in node; deleting either effect leaves 102/102 green) — add a Playwright case where
  the e2e harness lands (FD-85/FD-86). The composer's `env(safe-area-inset-bottom)` term is unobserved on a device.
- Server-side 'Lead Desk' strings (FD-4 review): `server/src/routes/push.ts:44`, `server/src/auth/pins.ts:34`,
  `server/src/ai/playbooks.ts:14`, `server/src/wa/baileys.ts:22` — the task that next rewrites each file renames it;
  FD-89 sweeps what is left.
- FD-2 union merge: two branches editing or deleting the same list line keep both sides silently. Duplicates
  are caught for `API_ROUTES`, `ROUTE_MODULES` and the barrel's four lists; a doubled `import type { … }` barrel line
  is not (`contracts.test.ts:55` matches only `import { `). Eyeball the barrel and registry diff at each merge.
- FD-27 → FD-30: pass the first name staff sign with as `humanName` (a full "Erika Sales" misses "Best, Erika");
  soften sign-off-only impersonation hits when the patient's first name equals `humanName`.
- 2026-11-10 · FD-1 review minors (dead code and stale comments, no behaviour): Baileys `readOnly` path
  (`wa/socket.ts:27-29`, `wa/baileys.ts:18,48,55-70`, `wa/fake-socket.ts`) and agent-privacy branches
  (`wa/baileys.ts:129-130,175-176,192`); `wa/sessions.ts:49` `authDir(_owner)`; `wa/sessions.ts:271-275` dead
  try/catch; `db/leads.ts:51` unused `insertLeadEvent` export; `routes/leads.ts:11` unused `LeadStatus` import;
  `contracts.ts:42,139,359,439` portal/observer comments; three blank lines at `web/src/features/settings/index.tsx:210`.
  Fold into FD-15 (channels touch `wa/`) or a small cleanup task. Demo leads still count in Reports with no way to
  remove them (`reports/queries.ts:36`) — FD-22 retires the flag.
- 2026-11-10 · FD-1: `docs/spec.md` and `docs/playbook-gpt.md` are Prima-era documents that still describe Bitrix and
  the portals — archive them in the final README/HANDOFF rewrite.
- 2026-11-10 · FD-8 review minor 4: the mock's birth dates are anchored to 2026-11-10, so moving the demo date
  backwards makes the youngest patients younger than 4. Matters only if a demo moves time backwards. Same root
  (re-review minor 1): `created_at` ignores `today`, so with `today` before 2025-12-11 some documents predate their
  patient (`server/src/mocks/dentrix/generate.ts` documents draw). Fix both by anchoring to `today`.
- From Prima, still relevant to the reused engine: 2026-11-01 — the model did not call the completing tool
  (mark_qualified) once every required field was in (gemini-3.1-flash-lite). The design moves completion checks into
  code; the plan adds a regression test.
