---
status: active
phase: FD · M1 Practice system and channels → M2 Patients
next: FD-29 fix 1, FD-24, FD-96 re-review 2 running; FD-97 fix 1 next; then FD-98, FD-92, FD-25, FD-26, FD-99
tests: main · server 1286 passed | 3 todo · web 152/152 · smoke 2/2 (2026-11-10 18:59, quick gate at f760be9 after FD-21; full gate green at 288adf2)
updated: 2026-11-10 20:40 +04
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
- FD-29 · Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers (SEC) — worktree
  `agent-a9d0dba7bc7133e2a` (branch `worktree-agent-a9d0dba7bc7133e2a`), base `a80ddae`. Implement `a9d0dba7bc7133e2a`
  done 18:39: 3 commits to `6f0c546`, gate green (server 1348 passed | 3 todo), 16 plants (`report.md`). SEC review
  general-purpose opus high `ab8daeea57a0d009c` 19:06: CHANGES REQUIRED — Major 1 `confirm_visit` replays a stale
  `confirm:<id>` answer after a reschedule; Major 2 a household pick never expires; minors 3–7; plants 16/16 shipped,
  20/27 extra (`review.md`). Consultant general-purpose opus xhigh `a3be679f49d70165c` dispatched 19:08 decides D1 pick
  lifetime, D2 lock per number, D3 register disclosure, D4 refreshPatient gap → `consultant.md` (19:12, see Decisions).
  Fix 1 general-purpose opus high `ae8ac1f5f91f960be` dispatched 20:14 → `fix1-report.md`, brief `fix1-brief.md`.
- FD-96 · Opt-out words past the 256-character guard (SEC) — worktree `agent-a7f32a925a517e40b` (branch
  `worktree-agent-a7f32a925a517e40b`), base `3dc9ba6`. Implement `a7f32a925a517e40b` done 18:36: 4 commits to `72fb583`,
  gate green (server 1313 passed | 3 todo); it removed FD-16's plant `fix2-a-keyword-length-unbounded` and times the
  padded shapes to the first `await` (`report.md`). SEC review `a1a8d0edd2a4a2574` 18:56: CHANGES REQUIRED, tests only
  (M1: four planted defects in the code-point walk uncaught; m1: `STOP ❤️` missed, from FD-16, put in this round; the
  code matches the old trim on every code point; 13.81 ms worst at 262,144 characters, bound 50). Fix 1 general-purpose
  opus high `aeecbe64995c368a3` done 19:06: `02ca504`, `efca475`, gate green (server 1314 passed | 3 todo). Re-review
  general-purpose opus high `a6cdb654fcb012256` 20:07: CHANGES REQUIRED, tests only — M1 and m1 closed, 45/45 project
  plants, but 8 of its 12 check-2 plants survive (N1 marks inside the word, N2 the selector ranges' far ends, N3 a
  literal U+2028 in the test source); 15.39 ms worst, bound 50 (`rereview.md`; its plants in `rereview-plants/`).
  Fix 2 (the last) general-purpose opus high `ae1194ac0443daf2d` done 20:21: `764f5dc` tests only (N1 new test, N2 cases,
  N3 escapes; 4 plants; all 8 missed plants red by hand), gate green (server 1315 passed | 3 todo) (`fix2-report.md`).
  Re-review 2 (SEC) general-purpose opus high `a19651d9cbbb18ca8` dispatched 20:27 → `rereview2.md`, brief `rereview2-brief.md`,
  plants in `~/Developer/fd96-rr2-plants`.
- M6 contracts (FD-63–FD-66) · consultant general-purpose opus xhigh `ae054bd26e26c457b` dispatched 20:24 → drafts
  `.agents/FD-N/contract-draft.md`, calls in `.agents/M6-contracts/decisions.md`; brief `.agents/M6-contracts/brief.md`.
  Then: review and integrate into the plan (`docs(plan): …`), and draft M5 on M6's interfaces, then M7.
- FD-24 · Inbox API (std) — `implementer` `a7d3ed438772ab97e`, worktree `agent-a7d3ed438772ab97e`, base `a2b7782`, dispatched 20:24 →
  `report.md`; brief `.agents/FD-24/brief.md`.
- FD-97 · The brand kit in the web app (std) — worktree `agent-a8a0bb9c22d8c5a22` (branch
  `worktree-agent-a8a0bb9c22d8c5a22`), base `f760be9`. Implement `a8a0bb9c22d8c5a22` done 20:07: 3 commits to `97b1758`,
  gate green (web 157/157); visual check had Patients only empty (mock CRM sync never imported in 80 s) (`report.md`).
  Review `reviewer` `aceb054354195c5c1` 20:25: CHANGES REQUIRED — major: dark `--muted` on `--accent-2-50` 4.48:1 (agent
  bubble meta), missing from the test's pairs; minors: `--accent` used as text (`.big-number`, `.stat-tile--gold`),
  apple-touch-icon transparent corners, a doubled precache entry; plants 6/6; gate green (`review.md`). Fix 1 waits
  for a slot: brief `fix1-brief.md`. Outside FD-97: `MOCKS_URL=http://localhost:…` never syncs on macOS (safeFetch dials
  only the first address, `::1`; the mocks listen on IPv4) — examples moved to 127.0.0.1, fix filed for FD-83.
- Merged (merge notes: `docs/handoff-archive.md`, the merge commits and `.agents/FD-N/merge-gate.log`): FD-8, FD-1,
  FD-2, FD-4, FD-3, FD-7, FD-9, FD-91, FD-13 (`1227e0d`), FD-27 (`585437d`), FD-10 (`487c1dc`), FD-53 (`4e98d4e`), FD-17 (`009fe87`), FD-5 (`b8f14f6`), FD-11 (`816bf8d`), FD-6 (`b2d8763`), FD-14 (`5751261`), FD-90 (`2e8db19`), FD-23 (`2765ada`), FD-12 (`5220d85`), FD-28 (`d040e57`, then `33db86c` for its re-review's minor 1), FD-15 (`3c96983`), FD-18 (`aa26735`, then `1033d4b` for its re-review 2's minor 1), FD-19 (`04e8725`), FD-16 (`57cfd9e`), FD-95 (`b226aa6`), FD-20 (`238bd2e`, then `472c47e` for its re-review's minor B), FD-22
  (`288adf2`), FD-21 (`f760be9`). Last full gate: `288adf2` (after FD-22) green 18:33 (`.agents/FD-22/full-gate.log`): server 1286
  passed | 3 todo, web 147/147, smoke 2/2. The server count fell from 1305 because FD-22 replaced the leads-core WhatsApp tests.
Uncommitted: HANDOFF.md (this note).

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `~/Developer/dental-gate` after every SEC merge and every 3–4 merges (last: see Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents. Re-read each contract's file map against main
   first (FD-22 checked 17:34: the contract's `gate/send.ts` is `gate/gate.ts`; `auth/pins.ts` and `handover/index.ts`
   already call `sendToNumber`, settled in its brief). In build: FD-29 fix 1, FD-24, FD-96 re-review 2; FD-97 fix 1 waits for a slot. Ready next, in order:
   FD-24 (std, on the Demo 1 path: FD-24 → FD-92 → FD-30) and FD-98 (SEC); briefs ready in `.agents/FD-24/brief.md` and
   `.agents/FD-98/brief.md`; replace `BASE_SHA` and `MERGED_UP_TO` at dispatch. FD-24's contract took FD-16's
   reconcile of sends left reserved (`25628a1`). FD-97 fix 1 (brief `.agents/FD-97/fix1-brief.md`) takes the next free
   slot. FD-92 (SEC) after FD-24 merges: brief ready in `.agents/FD-92/brief.md` (fill `BASE_SHA`, `MERGED_UP_TO`).
   FD-92 and FD-98 share `gate/scan.test.ts`, `wa/sender*.ts` and `plants/whatsapp.plants.json`: never at once, and
   FD-92 (Demo 1 path) goes first when both are ready. Then FD-25, FD-26, FD-99 and on, by their dependencies. FD-89
   runs last.
5. Contracts in the plan: FD-1–FD-62, FD-90–FD-99 (FD-99 added 20:2x, `8d81fdd`, with FD-29's and FD-30's amendments) (M4b integrated 13:4x). Next to write: M6 (drafting since 20:24), then
   M5 on M6's interfaces, then M7, before their dispatch. Dispatch orders for M3b, M4a and M4b are in the plan's notes.
6. Mockup article (the user's 17:36 request, published 18:1x): https://claude.ai/artifact/VGyLSmFnexcccrqCihRxmh —
   the finished app's screens through one practice day, fictional names. Version 2 (18:27) wears the brand kit and
   fixes a phone-width overflow; its parts are `p1`–`p9` in the session scratchpad's `finished/` folder. To change it from another session, read it
   by URL and publish to that `url`. Its "merged so far" list dates from FD-20's merge.
   Progress article https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW — refreshed 19:13 at the user's 19:00 request
   (snapshot 19:09: 29 of 98 build tasks merged, 3 in flight; median finish 2026-11-11 19:27). It wears the brand look
   (`dash/look`: our colors in both themes, a validated five-color chart order, Manrope and Plus Jakarta Sans where a
   reader has them) with 700-weight titles. Data script, page copy and render harness in `.agents/article/`
   (`python3 -I .agents/article/progress-data.py <out-dir> --print`; set BRANCHES to the open branches that have a gate
   log first; merged tasks come from main's `Task:` trailers; a running consultant counts as its task's pending fix).
   To refresh: upload the 8 JSON files as assets (one Artifact call each), then one ArtifactData batch `update` of the
   eight `datasets/<id>` docs (new `/_blob/<id>`, `updated`, `edit`) and `files/index.html`, pinned with `if_version`;
   render-check with `harness/build.py` first. The user declined deleting replaced assets (19:13): the 16:34 refresh's
   8 files remain, unreferenced; leave old assets unless asked. Refresh only when the user asks.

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
| FD-96 | Opt-out words past the 256-character guard | review | 2026-11-10 18:20 | |
| FD-97 | The brand kit in the web app: tokens, type, mark and icons | fix | 2026-11-10 19:00 | |
| FD-98 | Gate scan: provider modules reach only the registry; FD-22 re-review minors | todo | | |
| FD-99 | refreshPatient re-reads the visits the overview left out | todo | | |
| FD-22 | WhatsApp into conversations; the assistant trigger; fictional-mode inbound drop | done | 2026-11-10 17:34 | 2026-11-10 18:31 |
| FD-23 | Reply-time promises in business minutes; teams and labels API | done | 2026-11-10 12:38 | 2026-11-10 13:19 |
| FD-24 | Inbox API | active | 2026-11-10 20:24 | |
| FD-25 | Inbox web: list and thread | todo | | |
| FD-26 | Inbox web: record panel, notes, drafts, resolve | todo | | |
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | done | 2026-11-10 06:34 | 2026-11-10 09:56 |
| FD-28 | Scheduling rules and slot finder | done | 2026-11-10 14:17 | 2026-11-10 15:09 |
| FD-29 | Action catalog: PMS actions, redaction, dry-run, signed slots, identity tiers | fix | 2026-11-10 18:03 | |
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
- [ ] 2026-11-10 · A new GitHub repository for this product, then point `origin` at it (recommended: a private
  `Rezasz/medical-revops-dental`). Until then nothing is pushed.
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key for the live Demo 1 run (FD-36's manual step): DeepInfra, which the plan uses until FD-83
  (`LLM_PROVIDER=deepinfra`, `LLM_MODEL=google/gemini-3.1-flash-lite`). Copy it and say "key in clipboard"; I pipe it
  into the local `.env` with pbpaste, never into a committed file. All tests use a scripted model, so the build does
  not wait on it.

## Decisions
- 2026-11-10 20:3x · FD-92 (orchestrator's call): FD-12's connector read-tool routes live in the old playground's
  `routes/playground.ts`; FD-92 moves them to `GET`/`POST /api/integrations/tools[/call]` (same behaviour, tests,
  audit and plants) instead of deleting them, and FD-83's Integrations screen gives them a UI. The old playground's
  transcribe route and `contracts/playground.ts` go (FD-34 makes a new area). Plan amended.
- 2026-11-10 19:12 · FD-29 policy, decided by the consultant in the user's place (`.agents/FD-29/consultant.md`):
  - D1: a household pick stands while no gap between the pick, each later inbound message and now exceeds 30
    minutes, within one practice day; `verify_identity` on a household number checks every member.
  - D2: one verification lock per number per practice day, across its SMS, WhatsApp and voice threads.
  - D3: `register_new_patient` once per number per practice day, counted before the Dentrix lookup.
  - D4: a new task FD-99 (std; after FD-18 and FD-29; FD-31 waits on it) re-reads visits the overview left out.
  - Dry-run: on a real turn read actions, `verify_identity` included, always run for real; only writes run dry, and
    only under the draft policy. Goes into FD-30's contract.
  - Orchestrator, for the fix: `confirm_visit` keys on the visit's current time and answers ok only when Dentrix reads
    confirmed; `slot:book:` and `slot:move:<appointment_id>:` keys (FD-29 contract amended).
- 2026-11-10 18:10 · The user: the brand kit in `brand-kit/` is for everything; 18:11 "adopt them for our own code u
  r not bound to the brand kit". Decided:
  - The kit's colors, gradient, type and MR mark become our tokens. We add what it lacks: status colors, dark tints,
    dense data styles.
  - The staff app takes them in FD-97, with the three fonts self-hosted. Global Constraints were amended (`c9d0dd4`);
    patient-facing surfaces keep the practice's own look.
  - Deliverables use the kit: the mockup article is restyled (version 2).
  - The kit (23 MB) stays out of git; the app copies only what it serves. The fonts and OFL texts are in
    `.agents/FD-97/fonts/`.
- 2026-11-10 18:36 · Follow-ups:
  - FD-20 re-review minor A: the web has no DOM test environment, so component wiring (`startSearchPause`,
    `rebaseForm`) is untested. jsdom would be a new dependency; decide with the first task that needs a component test.
  - FD-22 re-review N1–N3 and its provider-import gap are FD-98.
  - The plant `routes-forget-reload` (`plants/connectors.plants.json`) finds nothing; this predates FD-22. Fix it in
    the next task that owns `routes/integrations.ts`, else FD-89.
  - `sender.stop()` does not cut short a WhatsApp send waiting on the per-minute limit; shutdown's 10 s bound covers it.
  - README "Linking WhatsApp" still describes Lead Desk agent links (`wa/sessions.ts` ignores agent sessions): fix in
    the final README.
  - In briefs, use `git grep -w`: macOS git's ERE has no `\b`.
  - FD-21 review minor 2: the insurance line repeats a carrier equal to its plan type ("AHCCCS AHCCCS"),
    `page-model.ts:104` and FD-20's `PatientPanel.tsx:26`; cosmetic, the next task in `features/patients/`.
  - FD-29: FD-18's `refreshPatient` cannot show a cancelled future visit (the overview's `upcoming` leaves cancelled
    visits out, and `applyPatientOverview` never removes them). The FD-29 review confirms it; then a small FD-18 follow-up.
- Earlier decisions (spec phase, plan, FD-5 and FD-53 rounds, the FD-31–FD-36, M3b, M4a and M4b contracts, FD-28's review) are in
  `docs/handoff-archive.md`, newest move first.
- 2026-11-10 08:25 · Vitest keeps compiled test files in `node_modules/.vitest-cache`, keyed by the file's own content:
  a template dynamic import over a folder is globbed at compile time, so a file added later is "unknown" until the
  test file changes. Folder-scanning tests import by file URL at run time (`75fea26`); new ones must too.
- Mocks, for the M5 contracts (FD-63's simulator work): cap a simulated SMS at 1,600 characters; the app's webhook
  stores what it is sent (FD-15 review m7).
- FD-23 re-review (`.agents/FD-23/rereview.md`): n1 the `delivery IS NULL` branch in the staff-reply query is dead
  (`conversations/promises.ts:216`; migration 010's CHECK makes outbound delivery NOT NULL); n2 no rollback test for
  `setDelivery`'s recompute (`conversations/core.ts:359`). `last_outbound_at` after `sent` → `failed` is FD-16's n4.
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
- 2026-11-10 16:30 · FD-16 follow-ups (`.agents/FD-16/review.md`): FD-30's contract needs a path for opt-out intent
  inside a sentence; FD-24 reconciles reserved sends left `pending`; the send window uses real time before any real mode.
- FD-19 review follow-ups: two PATCHes to one patient at once; folding ø/æ/ß/ł in the store and the query (needs a
  re-sync).
- 2026-11-10 17:06 · FD-16 re-review D, for FD-44's dispatch: when `outreach_batch_caps` is unreadable, `GET /api/gate`
  shows `batch_caps: {}` while the gate holds every workflow at 0; FD-44's caps view must show what the gate enforces.
- 2026-11-10 17:18 · FD-19 re-review minors (`.agents/FD-19/rereview.md`): a POST retried with the same `Idempotency-Key`
  after a 502 writes a second `patient.create` row for one Dentrix patient (skip when one exists for the target; next
  task that owns `routes/patients.ts`, else FD-89); m4 matches phone-like tokens by digits, so `+1` alone now matches as `1`.
- 2026-11-10 17:54 · FD-95 review minors (`.agents/FD-95/review.md`): the edge hold leaves `recall_due` short of the
  interval (realism only); the command beside `BEFORE_FD95` needs its ids filled in; `=buildHistory` lacks a space.
- 2026-11-10 17:54 · FD-20: the web sends no `Idempotency-Key` on patient edit and add (`lib/api.ts` has no header option).
- 2026-11-10 17:56 · For FD-92: remove `handover/index.ts` and `ai/engine.ts` from `gate/scan.test.ts`'s `sendToNumber`
  allowed list when the leads core goes. For FD-30: the trigger fires for media with no text; the runner must not
  answer a bare placeholder.
- 2026-11-10 18:02 · FD-20 review minor 4: browser Back with the panel and Edit sheets open drops focus to `<body>`
  (`web/src/ui/Sheet.tsx:40-45`); for the next task that touches `Sheet`.
- 2026-11-10 18:05 · FD-22 review, outside its scope: Baileys' login folder may keep a session file per contact,
  strangers included (unverified; FD-89, then the README's WhatsApp section); FD-15's `handleInbound` ignores
  `received_at`, so offline WhatsApp messages take the arrival time (the next task owning `channels/inbound.ts`).
