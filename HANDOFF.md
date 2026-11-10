---
status: active
phase: FD · Plan
next: FD-P · plan, then FD-1 · cleanup of real-estate code
tests: baseline at fork · server 777/777 (+2 skipped) · web 104/104 · smoke 2/2 (2026-11-10 05:45)
updated: 2026-11-10 06:14 +04
---

# Medical RevOps (dental) — HANDOFF

This repository is being pivoted from Lead Desk (Prima, real estate) into **Medical RevOps**, an AI front desk and
practice-operations product for dental practices; the first install is Atlantic Dental, on fictional patients, with
every external system mocked. Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md` (not written yet). Prima's own HANDOFF and archive:
`docs/archive/prima/`.

**Never push from this repository until `origin` points at a new repo: it is still `Rezasz/prima-lead-desk`, whose
`main` deploys Prima's live app.**

## Resume here
2026-11-10 06:14 — the user is asleep and delegated decisions to an Opus xhigh consultant agent; the run is
autonomous and multi-agent. The design is approved with changes (consultant, 06:04 and 06:12) and committed. Reports
saved under `.agents/FD-spec/` (consultant.md, builder-check.md, reuse-map.md). Nothing in flight.

Next steps:
1. Write the plan `docs/superpowers/plans/2026-11-10-medical-revops-dental.md`: header, global constraints, review
   focus, the full task index with a risk class per task, detailed contracts for M0–M1; commit it.
2. Dispatch FD-1 as soon as its contract is written; then follow the index (each task as soon as its dependencies
   merge; at most 3 build-running agents).

Environment (checked 06:00): permissions `defaultMode: auto`; a fresh worktree installs with
`pnpm install --frozen-lockfile --offline` in 3 s and better-sqlite3 loads. Full gates run in the detached worktree
`~/Developer/dental-gate` (`git -C ~/Developer/dental-gate checkout --detach <commit>`, then install, build, test).
This repo was copied from `~/Projects/Prima LeadDesk`: its 16 copied worktree registrations pointed at Prima's real
worktrees (a `git worktree remove` here would have deleted Prima's work), so they were moved to the session
scratchpad; `git worktree list` now shows only this repo. The `.claude/worktrees/agent-*` folders dated Oct 24 are
copies whose `.git` files point at Prima's repository: never run git inside them, never merge from them.

Uncommitted: `HANDOFF.md` (this rewrite), the design under `docs/superpowers/specs/`, `docs/archive/prima/` (moved
Prima handoff files). They are committed together once the consultant approves the design.

Next steps:
1. Save each report as it lands. Sort the builder's questions: answered already → into the design; minor → settle and
   mark "(my call)"; theirs → send to the consultant. Update the design with the consultant's answers; log them under
   Decisions as "(consultant)"; commit the design.
2. Invoke superpowers:writing-plans and write the plan (milestones M0–M7, tasks FD-1…, risk class per task,
   contracts, file maps from the reuse map, acceptance tests). Commit it.
3. Dispatch M0 tasks per `~/.claude/rules/pipeline.md` (worktree per task, branch `fd-N`, progress and report under
   `.agents/FD-N/`), at most 3 build-running agents at once.

## Tasks

| ID | Task | Status | Started | Finished |
|---|---|---|---|---|
| FD-S | Design (spec) and consultant approval | done | 2026-11-10 05:23 | 2026-11-10 06:14 |
| FD-P | Implementation plan | active | 2026-11-10 06:14 | |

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

## Follow-ups
- From Prima, still relevant to the reused engine: 2026-11-01 — the model did not call the completing tool
  (mark_qualified) once every required field was in (gemini-3.1-flash-lite). The design moves completion checks into
  code; the plan adds a regression test.
