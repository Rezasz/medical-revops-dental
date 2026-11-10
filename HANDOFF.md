---
status: active
phase: FD · M0 Foundation
next: FD-27 fix 2 · FD-3 · FD-4 review running; then FD-5 (needs FD-3, FD-4, FD-27), FD-7 (needs FD-3)
tests: main · server 590/590 · web 87/87 · smoke 2/2 (2026-11-10 07:11)
updated: 2026-11-10 07:41 +04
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
built as an Artifact from HANDOFF, the plan's task index and git (data script in the session scratchpad,
`progress-data.py`); if it is not published yet, build it before the next merge. Design and plan are committed. Spec-phase reports: `.agents/FD-spec/` (consultant.md, builder-check.md,
reuse-map.md).

In flight (worktree `.claude/worktrees/agent-<id>`, branch `worktree-agent-<id>`):
- FD-2 · merged 07:41 (re-review APPROVED 07:39, `.agents/FD-2/rereview.md`: decoy untouched, plants 2/2
  caught + negative control; quick gate on main → `.agents/FD-2/merge-gate.log`).
- FD-4 · Theme, brand and navigation shell — `implementer` id `ab324aacdd1d62e20`, dispatched 07:12 from `d65baf3`
  (progress `.agents/FD-4/progress.md`). FD-4 edits `web/vite.config.ts` (manifest); FD-2 only reads it.
  Handed back 07:34 (`bfe98f9`, gate web 94/94, server 590/590, smoke 2/2; `.agents/FD-4/report.md`); `reviewer`
  id `a2c1a14cd04bf946f` dispatched 07:35.
- FD-1 · merged 07:11 (review APPROVED, `.agents/FD-1/review.md`; README drops the four variables; quick gate on
  main green: server 590/590, web 87/87, smoke 2/2 — the 2 skipped portal suites went with FD-1).
- FD-8 · merged 07:09 (re-review APPROVED, `.agents/FD-8/fix1-review.md`; quick gate on main green).
- FD-27 · Guardrail detectors and plants runner (SEC) — review 06:59 CHANGES REQUIRED (`.agents/FD-27/review.md`:
  emergency misses, narrow outbound detectors, runner has no baseline run); fix round 1 of 2 by a fresh
  `general-purpose` opus high id `a453aa533df847dff`, dispatched 07:00, handed back 07:23 (`d00a992`, `da6ce98`; gate
  820+2/104/2; `.agents/FD-27/fix1-report.md`). Fresh SEC re-review (general-purpose opus high, id `aff5120cdde08bd02`) dispatched 07:25: re-runs
  `.agents/FD-27/review/attack.mjs`, `sigint.mjs` and the 13 plants (report → `.agents/FD-27/rereview.md`) Re-review 07:39 CHANGES
  REQUIRED (`.agents/FD-27/rereview.md`: `$` plant missed 12/13, more emergency wordings, date/time shapes read as
  amounts, M2–M6, m1–m7); fix round 2 of 2 by a fresh general-purpose opus high dispatched 07:41.
Each hand-back is saved to `.agents/FD-N/report.md` before anything else. Uncommitted: HANDOFF.md (this note).

Next steps:
1. As each agent returns: save its report; dispatch the review in the same worktree (`reviewer` for FD-1 and FD-8;
   `general-purpose` opus high for FD-27, which also runs `plants/guardrails.plants.json`).
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N`; remove the
   worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test`.
3. Once FD-1 is merged: dispatch FD-2 and FD-4 (contracts already in the plan; they share no files), then FD-3
   once FD-2 is merged. Re-read each contract's file map against the merged code first (FD-1 moves line numbers).
   Then follow the task index — each task as soon as its dependencies merge, at most 3 build-running agents, a
   full gate in `~/Developer/dental-gate` every 3–4 merges and after each SEC merge.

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
| FD-2 | Contracts by area, route registry, union merge | done | 2026-11-10 07:12 || 2026-11-10 07:41 |
| FD-3 | Clock, practice profile and local time, US phone region, fictional-data mode | todo | | |
| FD-4 | Theme (light/dark), brand and navigation shell | review | 2026-11-10 07:12 | |
| FD-5 | Audit log | todo | | |
| FD-6 | Staff, roles, password sign-in, Atlantic staff seed | todo | | |
| FD-7 | Mocks process skeleton and in-process harness | todo | | |
| FD-8 | PMS entity contract and mock Dentrix dataset generator (pure) | done | 2026-11-10 06:34 | 2026-11-10 07:09 |
| FD-9 | PMS tool contract and mock Dentrix read tools | todo | | |
| FD-10 | Mock Dentrix write tools and change log | todo | | |
| FD-11 | Encrypted integrations store | todo | | |
| FD-12 | Connector registry, role contracts, contract check, URL safety | todo | | |
| FD-13 | Mock SMS and email providers | todo | | |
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
| FD-27 | Guardrail detectors (English and Spanish), cards, fixed messages, plants runner | review | 2026-11-10 06:34 | |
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
- [ ] 2026-11-10 · A new GitHub repository for this product, then point `origin` at it (recommended: a private
  `Rezasz/medical-revops-dental`). Until then nothing is pushed.
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key (DeepInfra or OpenAI) entered in Settings → Integrations once that screen exists, to see
  the assistant live. All tests use a scripted model, so the build does not wait on it.

## Decisions
- 2026-11-10 05:19 · PIVOT (user): this copy becomes a dental-clinic reception product, reusing the Lead Desk code.
  Inputs: ~/Downloads "Atlantic Dental AI Automation Roadmap (1).pdf" (problem statement; its vendor stack — Retell,
  Twilio, NexHealth, Doctible etc. — is NOT used), "Dental-Practice-workflow-patterns.pdf" (4 patterns: outreach
  cadence, inbound triage, exception queue, daily report), "QualiBot for Dental Practices — Setup Guide (1).pdf" (our
  earlier demo). Dentrix and the other external systems are mocked behind interfaces; many API settings and many MCP
  connectors (one per integration); a mini CRM in the app with every patient and their visit history. Full pipeline
  (brainstorm → spec → plan); security-critical (patient/health data). Git remote is still Rezasz/prima-lead-desk:
  never push from here until it points at a new repo.
- 2026-11-10 05:23 · Tenancy (user): at this step the install serves Atlantic Dental alone — one practice per
  install, as Prima had its own.
- 2026-11-10 05:29 · Mini CRM (user): patients and visit histories come from Dentrix (the mock); Dentrix stays the
  system of record and the CRM is a synced copy. My call, not yet contradicted: the app's own data (conversations,
  follow-up sequences, exceptions, staff notes) sits on top, and bookings are written back to Dentrix.
- 2026-11-10 05:33 · Channels (user): WhatsApp (existing, real), SMS and email (new, through mock providers with a
  play-the-patient screen, real providers plug in later), all in one inbox. Phone calls out of this build (no Retell).
- 2026-11-10 05:40 · Order and mode (user): build all four patterns in this order — inbox + scheduling + mini CRM,
  then outreach cadences (recall → treatment follow-up → balances), then the 07:00 huddle, then exception queues
  (eligibility → prior auth → referrals). The user is asleep: run it autonomously in multi-agent mode; an Opus xhigh
  "consultant" agent takes the decisions the user would take (logged here as "(consultant)"). This step runs on
  fictional patients only (mock Dentrix). Never push: the remote is still Prima's.
- 2026-11-10 05:45 · Scope (user): ~/Downloads/design_handoff_medical_revops 2 (25 desktop screens light/dark,
  tablet/phone, native-mobile frames) is the client's minimum. Deliver its functionality and software features —
  Today, Inbox, Calls, Contacts, Campaigns (SMS, live chat, paid ads, SEO/GEO/AEO/AIO), Content (library, calendar,
  automations, connected accounts), Website (page editor, booking & forms), Reputation (reviews, requests, platforms),
  Reports, AI (scenarios, knowledge, guardrails, playground), Setup, Help center, ⌘K AI assistant — not necessarily
  its menu structure, and go further on workflow design, agent/AI playground setups and workflow diagrams.

- 2026-11-10 06:04 · Design verdict (consultant): APPROVED WITH CHANGES. Full text `.agents/FD-spec/consultant.md`.
  Answers: Calls in (mock voice provider + simulator, no telephony); website chat in; brand "Medical RevOps" /
  "Atlantic Dental" with fictional site, phone and email settings; real staff names (Dr. Ashtiani, Erika Sales RDH,
  Benita) only in the Atlantic install seed, fictional elsewhere; English + Spanish automatic, Farsi hands off until a
  Farsi suite passes; admin-only for outreach workflows, scenario policies, guardrail toggles, auto-publish; forms +
  live diagram, no canvas; Calls before Growth, Growth order Website → Reputation → Campaigns → Content; WhatsApp kept
  with a "No BAA" badge.
  Binding MUST changes: (1) no review gating — same public link for everyone, private feedback offered to all, Review
  requests OFF by default; (2) recall cadence per roadmap §6 with +45 assistant outbound call; (3) pattern-3 items and
  pattern-4 deliveries are inbox items of kind "operations" (one queue, one SLA/assignment system); (4) nightly
  unsigned-notes exception to Clinical; (5) one injectable clock + admin demo-time controls; (6) "Pause all outreach"
  kill switch, audience preview + daily batch cap 50, WhatsApp demo allowlist in fictional-data mode (security-critical,
  planted-defect test); (7) public site shows no patient data — booking holds 10 min and confirms by "reply YES"; (8) no
  patient lists to ad platforms, no third-party pixels, own click id/UTM; (9) code guardrails in English and Spanish, a
  language enabled only with detector coverage and a passing suite; (10) mock Dentrix appointment book view in the
  simulator.
  Order: M0 → M1 trimmed (Dentrix mock, SMS/email mocks + simulator, channels, send gate + kill switch, signed
  webhooks, connector registry in code) → M2 → M3a (engine, scheduling, inbox, seeds, playground, Today v1) = DEMO 1 →
  M3b editors → M4 in the user's order = DEMO 2 → M6 Calls → M5 Growth → M7. Deferred past Demo 1: model comparison,
  lifecycle map, satisfaction survey, weekly-summary email, hand-logged calls, full MCP Integrations UI. Seeds and
  defaults (greetings, scenario policies, promises, send window, caps, model, staff and teams, treatment reasons,
  huddle contents): consultant.md §D.
- 2026-11-10 06:12 · Builder-check answers (consultant; `.agents/FD-spec/builder-check.md`, consultant.md round 2):
  admins can create new pattern-1 cadences (blank or copy; audience from a fixed list of code-defined conditions) and
  live-chat triggers, patterns 2–4 are the seeded set; a demo-flagged history generator is the first task of M7, and
  "Play the night" is disabled without an LLM key (never faked); identity tiers — verified only for SMS/WhatsApp from a
  number on file or a call with caller ID on file + last name + DOB, unproven channels get the same "If that number is
  in our records, we've just texted it — reply there." reply (max once per number per day, through the gate), families
  sharing a number give first name + DOB, email always unverified; staff callbacks from per-team callback hours (two
  offered times → a callback operations item due then + a Dentrix note). My calls accepted with conditions: staff
  password sign-in (change at first sign-in, ≥12 chars, rate limit + lockout, admin re-issues, break-glass env admin
  audited and never assignable); fictional-mode WhatsApp drops off-allowlist inbound (counter only; a dedicated demo
  number, never Atlantic's line); completion check (one forced round max, facts from saved data, else a staff draft;
  regression test run red first).
- 2026-11-10 06:32 · Plan (my calls): 89 tasks FD-1…FD-89 with a risk class each. The weekly block template lives in
  mock Dentrix (PMS tool `list_schedule_blocks`; emergency blocks carry `hold_until`, seeded 13:00) — the app keeps
  appointment-type rules (spec §6.7 updated). The practice is open Mon–Fri, matching the Mon–Fri huddle. FD-1 removes
  only the real-estate integrations; lead sources and the leads core stay until FD-22 retires them. The
  planted-defect runner is part of the server build (`node server/dist/devtools/run-plants.js`), so it is
  type-checked.
- 2026-11-10 07:00 · FD-27 guardrails (consultant): the emergency detector checks every supported language whatever
  `langs` says; the other detectors stay gated by `langs`. A missed emergency is the one failure with physical harm; a
  false one costs one handoff.

## Follow-ups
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
