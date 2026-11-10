---
status: active
phase: FD · M1 Practice system and channels → M2 Patients
next: FD-99 re-review and FD-25 implement running; then FD-101, FD-30, FD-26, FD-98
tests: main · server 1158 passed | 3 todo · web 109/109 · smoke 2/2 (2026-11-10 23:05, full gate 12 at 111724c)
updated: 2026-11-10 23:13 +04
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
- FD-99 · refreshPatient re-reads the visits the overview left out (std) — worktree `agent-acc6c2c439dc801e6`, base
  `fe601d7`. Implement `acc6c2c439dc801e6` done 22:25: `1c14bde` (1 commit, 4 tests and 4 plants; gate green, server
  1382 passed | 3 todo) (`report.md`). Review `ae7d92e7d23b12fc8` 23:00 CHANGES REQUIRED (`review.md`): code right,
  11/11 probes, gate green; F1 blocker: FD-99 broke plant `patient-name-in-sync-log` (re-anchor); F2 the re-read's
  guard and F3 its abort untested (R2, R6, R1b, R5 missed); F5, the re-read set has no cap against a real Dentrix:
  a follow-up for real mode and FD-89. Fix 1 `a69eb16c371fd5573` done 23:08: `0c31bf8` (plant re-anchored; guard
  and abort tests, red with R2, R6, R1b and R5; 4 plants; gate green, server 1384 passed | 3 todo). Re-review (std)
  `reviewer` `a5dbc358fd7ac5748` dispatched 23:09 → `rereview.md`, brief `rereview-brief.md`, plants in
  `~/Developer/fd99-rr-plants`. FD-101 follows it in `crm/store.ts`.
- FD-25 · Inbox web: list and thread (std) — worktree `agent-ac20f4fe2b0688c16`, base `cf9a81f`. Implement (std)
  `implementer` `ac20f4fe2b0688c16` dispatched 23:13 → hand-back saved to `report.md`; brief `brief.md` (filled 23:13: base,
  merged up to FD-92, context checked against main; the contract's dark desktop screenshot is `desktop-dark/02-inbox.png`),
  `contract.md` equal to the plan's section. Then its review; FD-26 follows it.
- Merged (merge notes: `docs/handoff-archive.md`, the merge commits and `.agents/FD-N/merge-gate.log`): FD-8, FD-1,
  FD-2, FD-4, FD-3, FD-7, FD-9, FD-91, FD-13 (`1227e0d`), FD-27 (`585437d`), FD-10 (`487c1dc`), FD-53 (`4e98d4e`), FD-17 (`009fe87`), FD-5 (`b8f14f6`), FD-11 (`816bf8d`), FD-6 (`b2d8763`), FD-14 (`5751261`), FD-90 (`2e8db19`), FD-23 (`2765ada`), FD-12 (`5220d85`), FD-28 (`d040e57`, then `33db86c` for its re-review's minor 1), FD-15 (`3c96983`), FD-18 (`aa26735`, then `1033d4b` for its re-review 2's minor 1), FD-19 (`04e8725`), FD-16 (`57cfd9e`), FD-95 (`b226aa6`), FD-20 (`238bd2e`, then `472c47e` for its re-review's minor B), FD-22
  (`288adf2`), FD-21 (`f760be9`), FD-96 (`a15c708`; its quick gate's 12 load timeouts passed on re-run), FD-97 (`10faa5e`), FD-24 (`d0f972d`), FD-29 (`9dfa57c`), FD-100
  (`3aa28a1`), FD-92 (`9e75deb`; quick gate server 1158 passed | 3 todo, web 109/109, smoke 2/2), then the growth
  nav section (`111724c`). Last full gate: `3aa28a1` (after FD-100) green 22:31 (`.agents/full-gate-11.log`): server
  1382 passed | 3 todo, web 159/159, smoke 2/2. Full gate 12 ran on the nav commit from 23:03 →
  `.agents/full-gate-12.log`. Full gate 12 green 23:05: server 1158 passed | 3 todo, web 109/109, smoke 2/2. FD-92's
  worktree is removed.

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `~/Developer/dental-gate` after every SEC merge and every 3–4 merges (last: see Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents. Re-read each contract's file map against main
   first (FD-22 checked 17:34: the contract's `gate/send.ts` is `gate/gate.ts`; `auth/pins.ts` and `handover/index.ts`
   already call `sendToNumber`, settled in its brief). In build: FD-99 (re-review), FD-25 (implement). Ready next, in order:
   - FD-101 (SEC, contract `6fda769`) after FD-99 merges. Brief drafted 22:36 in `.agents/FD-101/brief.md` (fill
     `BASE_SHA`, `MERGED_UP_TO`; `contract.md` extracted): general-purpose opus high with its own worktree.
   - FD-30 (SEC, Demo 1 path) after FD-101 merges (FD-29, FD-92 and FD-100 are in). Brief drafted 21:3x in `.agents/FD-30/brief.md`, with
     `notes.md` (its three note entries). At dispatch: re-extract `contract.md` from the plan (it carries E1–E3, FD-24's
     approval race, `identify` before a draft's actions, and the shared-number staff link: `9ab486a`, `e830065`); fill `BASE_SHA`, `MERGED_UP_TO`, `PRE92_SHA` (the parent
     of FD-92's merge) and `CONTEXT_AT_DISPATCH` (its file map re-checked against main, as FD-92's brief did).
   - FD-26 after FD-25 merges (FD-100 is in). FD-25 is in flight (23:13).
   - FD-98 (SEC; brief `.agents/FD-98/brief.md`) after FD-30 merges. It shares `gate/scan.test.ts`, `wa/sender*.ts` and
     `plants/whatsapp.plants.json` with FD-92, and `assistant/trigger.ts`, `wa/inbound.ts` and `plants/gate.plants.json`
     with FD-30: never at once with either.
   - Then the rest by their dependencies. FD-89 runs last.
5. Contracts in the plan: FD-1–FD-88 and FD-90–FD-105 (M7 added 22:58, `acaab2e`; M5 22:05, `7b5f2da`; M6 21:0x,
   `1145fce`); FD-89's is written at its dispatch. Dispatch orders for M3b, M4a, M4b, M5 and M6 are in the plan's
   notes; M7's is its contract order, never FD-83, FD-85 and FD-87 at once. Before FD-78: only `generate.test.ts`
   L284 and L607 pin a generated `booked_by: 'staff'` (checked 22:58; other tests set it as input).
   - The next SEC review brief that runs `plants/connectors.plants.json` runs `routes-forget-reload` too: retargeted
     on main (`c0d1c04`) and in FD-92 (`264627c`), not yet seen caught. FD-92's review runs it.
   - Briefs: tell each agent to keep scratch files in `.agents/FD-N/`. FD-100's scratch script in the shared
     scratchpad was overwritten by another agent's.
6. Articles: the mockup https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh and the progress article
   https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (refreshed 23:08 at the user's 23:01 request: data at 23:04). Refresh only when the user asks; leave old
   assets unless asked. The refresh procedure (data script, assets, ArtifactData batch) is in the archive, "Moved
   2026-11-10 22:47".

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
| FD-98 | Gate scan: provider modules reach only the registry; FD-22 re-review minors | todo | | |
| FD-99 | refreshPatient re-reads the visits the overview left out | fix | 2026-11-10 22:19 | |
| FD-101 | The mirror stores each phone number in one form | todo | | |
| FD-22 | WhatsApp into conversations; the assistant trigger; fictional-mode inbound drop | done | 2026-11-10 17:34 | 2026-11-10 18:31 |
| FD-23 | Reply-time promises in business minutes; teams and labels API | done | 2026-11-10 12:38 | 2026-11-10 13:19 |
| FD-24 | Inbox API | done | 2026-11-10 20:24 | 2026-11-10 21:26 |
| FD-100 | Inbox access rules: staff link tiers, break-glass read only | done | 2026-11-10 21:42 | 2026-11-10 22:30 |
| FD-25 | Inbox web: list and thread | active | 2026-11-10 23:13 | |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | todo | | |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | done | 2026-11-10 06:34 | 2026-11-10 09:56 |
| FD-28 | Scheduling rules and slot finder | done | 2026-11-10 14:17 | 2026-11-10 15:09 |
| FD-29 | Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers | done | 2026-11-10 18:03 | 2026-11-10 22:15 |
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
| FD-41 | Teams, labels, routing, reply-time promises and callback hours | todo | | |
| FD-42 | Test cases and suites | todo | | |
| FD-43 | Language switch gated by detector coverage and a passing suite | todo | | |
| FD-93 | Guardrail lexicon pass (FD-27 carry-overs) | todo | | |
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

## Needs you
- [ ] 2026-11-10 · A new GitHub repository for this product, then point `origin` at it (recommended: a private
  `Rezasz/medical-revops-dental`). Until then nothing is pushed.
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key for the live Demo 1 run (FD-36's manual step): DeepInfra, which the plan uses until FD-83
  (`LLM_PROVIDER=deepinfra`, `LLM_MODEL=google/gemini-3.1-flash-lite`). Copy it and say "key in clipboard"; I pipe it
  into the local `.env` with pbpaste, never into a committed file. All tests use a scripted model, so the build does
  not wait on it.

## Decisions
- Moved to `docs/handoff-archive.md`, newest first ("Moved <time>"):
  - 22:47: the article refresh procedure (Next steps 6).
  - 22:34: FD-100's in-flight history (merged `3aa28a1`).
  - 22:21: the M5 contracts decision (22:05; now in the plan, `7b5f2da`).
  - 22:19: FD-29's in-flight history (merged `9dfa57c`).
  - 22:08: the M5 mocks note; FD-97's re-review N1 (open: the next task editing `web/src/brand.test.ts`, else FD-89).
  - 22:05: FD-29's 19:12 policy calls and 21:2x re-review calls (N2 and item 9 open; FD-89 reads them).
  - 21:4x: the FD-24 merge note, the M6 consultant's Q1–Q6, FD-24's m2 and m4 (open; FD-89 reads them).
  - 21:26: FD-24's in-flight history, the FD-30 consultant's dispatch and 20:59 decision, the 20:3x FD-92 decision.
  - 21:06: the 18:10 brand-kit decision, the 18:36 follow-ups, the vitest cache note, FD-23's n1/n2, the FD-16 and
    media notes (FD-16's send window still uses real time before any real mode).
- Earlier decisions (spec phase, plan, FD-5 and FD-53 rounds, the FD-31–FD-36, M3b, M4a and M4b contracts, FD-28's review) are in
  `docs/handoff-archive.md`, newest move first; open follow-ups moved at 20:4x are there too (FD-89 and each file's next
  owner read them).
- Open follow-ups for FD-89, deploy and later tasks (FD-5, FD-6, FD-12, FD-17, FD-23, FD-53 and FD-90 reviews; the
  mocks' secrets; audit budgets; PMS id checks): `docs/handoff-archive.md`, "Moved 2026-11-10 18:40" (still open;
  FD-89 reads them).
- Open follow-ups from FD-1–FD-13 and FD-91 (UAE and Lead Desk leftovers, wall-clock scan gaps, dead code, the mock's
  birth-date anchor): `docs/handoff-archive.md`, "Open follow-ups from M0–M1" (moved 2026-11-10 18:04, still open; FD-89 reads them).
- Each later task that adds a `recordAudit` call site: its review checks that no request value reaches a detail
  value or target id (FD-5 re-review minor 3: phone numbers written with separators pass the digit-run refusal).
- FD-2 union merge: two branches editing or deleting the same list line keep both sides silently. Duplicates
  are caught for `API_ROUTES`, `ROUTE_MODULES` and the barrel's four lists; a doubled `import type { … }` barrel line
  is not (`contracts.test.ts:55` matches only `import { `). Eyeball the barrel and registry diff at each merge.
- 2026-11-10 17:06 · FD-16 re-review D, for FD-44's dispatch: when `outreach_batch_caps` is unreadable, `GET /api/gate`
  shows `batch_caps: {}` while the gate holds every workflow at 0; FD-44's caps view must show what the gate enforces.
- 2026-11-10 22:08 · FD-100 review, the orchestrator's calls (`.agents/FD-100/review.md`; plan `9ab486a`).
  - M1, taken: a staff link verifies only a number holding exactly one patient. The 21:34 call below cited FD-29's D1
    for household members, but D1's pick lapses and a staff link would not. FD-30 makes a first name and date of birth
    verify a shared-number staff link, lapsing as D1's pick does; FD-26's confirm says so.
  - m1, m2: pinned in fix 1. m3 (the list throttle's unindexed scan): FD-79 adds `audit_log(action, at)`.
  - m4, accepted: the owner's team delete clears `team_id` on resolved conversations as `break_glass`. It is admin
    configuration, sends nothing and is audited.
- 2026-11-10 22:19 · FD-30 amendment (plan `e830065`): whether a staff link's number is shared is read at each
  inbound message, so a verified link on a number that later gains a second patient drops to unverified then.
- 2026-11-10 22:34 · FD-92 review and FD-100 re-review, the orchestrator's calls (plan `6fda769`).
  - FD-92 fix 1 takes the review's three findings, its R11 follow-up (no test pins the migration runner's rollback,
    which 015's drops rely on) and the last "Lead Desk" copy with a guard. Its leftovers go to their owners: the flow
    renderer's wording to FD-37, dead lead CSS to FD-86, the database file name to FD-88, recharts to FD-79, FD-80 and
    FD-89, and `isOnWhatsApp`, `last_assigned_at` and the `demo` comment to FD-89.
  - FD-100's N1 (two spellings of one number in FD-18's mirror) becomes FD-101, SEC, after FD-99; FD-30 depends on it.
  - FD-100 merged ahead of FD-92: both merge-trees were clean, and FD-92 now needs a fix round.
- 2026-11-10 22:47 · M7b's eight questions (`.agents/M7b-contracts/decisions.md`), answered as recommended, in the
  user's place: no per-kind push toggles in M7; FD-85 stays whole and carries spec §11's handoff push; the app boots
  with no LLM key (a behaviour change: FD-83 seeds keys from env once into the encrypted store); the break-glass owner
  manages integrations, audited; `SUPPORT_EMAIL` and `SIMULATOR_URL` are optional env; `voice_chat` is a ninth model
  task; FD-85 (14.5 KB) and FD-88 (13.4 KB) are accepted. The FD-59 nav amendment lands with M7's integration.
- 2026-11-10 22:58 · M7a's eleven questions (`.agents/M7a-contracts/decisions.md` §8), answered as recommended, in the
  user's place: history covers 91 days (§11.1 says about four weeks; 91 fills the 30-, 60- and 90-day ranges, and 28
  stays selectable); reset and history start are staff-admin only, the owner gets 403; site pages and forms survive a
  reset, replacing M5a's "pages return to the seed" (the seeds re-run, so missing defaults come back); a survey score
  of 1 or 2 hands the thread to the front office; the survey starts off; live operations for all staff, KPIs for
  admins; mock Dentrix's stream 78 (35 % assistant and 5 % online bookings); the splits into FD-102–FD-105; A2;
  who's online kept in memory; the 13–15 KB contracts.
  - Integration (plan `acaab2e`): FD-105 takes FD-83's `ModelChoice` (no label) and `ModelOption` (with one). M7a's
    follow-ups need nothing: FD-92 keeps `reports/range.ts`; FD-30's `createAssistantEngine` takes `AppDeps`, so a
    pinned `chatModel` works; FD-78's parity test guards `hand_off` and `book_slot`.
- 2026-11-10 21:34 · FD-25 access consultant (`.agents/FD-25/consultant.md`), in the user's place; plan `852c16e`.
  - Q1: any staff member links after an inline confirm. The link is `verified` only for an SMS or WhatsApp number on
    file for that patient, else `unverified`. The audit row names both patient ids and the tier. FD-30's
    `verify_identity` refuses an off-file staff link.
  - Q2: the break-glass owner reads the inbox only: 403 on its eleven writes; the gate refuses a send authored
    `break_glass`; its list reads are audited. FD-60's message, waitlist-text and action proposals are staff only;
    the outreach pause stays the owner's.
  - A new SEC task, FD-100 (after FD-24), puts both on the server; FD-26 and FD-30 now depend on it. FD-25, FD-26,
    FD-36 and FD-60 are amended.
  - Orchestrator: the owner can still write patient records through FD-19's `PATCH` and `POST /api/patients`. The same
    rule fits, with FD-20's Add and Edit hidden for the owner: a follow-up for FD-89, kept out of FD-100.
