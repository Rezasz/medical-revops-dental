---
status: active
phase: Live demo · catch-all and past-chats learning live; privacy-cards precedence merged, not deployed
next: push and deploy FD-172 on the user's word; WhatsApp QR re-link
tests: server 3425 | 3 todo · web 1084 · flows 20 (FD-172 merged, 2026-11-20 18:43)
hosting: dokploy:medical-revops/medical-revops-hrltqo
live: https://medrev.qualibot.pro
updated: 2026-12-10 21:47 +04
---

# Medical RevOps (dental) — HANDOFF

Medical RevOps, an AI front desk and practice-operations app for dental practices, rebuilt from Lead Desk (Prima).
The first install is Atlantic Dental (Phoenix), on fictional patients, with Dentrix and every other outside system
mocked (`CLAUDE.md`). Start with `README.md` (what it is, how to run it, the env table, deploy, known gaps) and
`docs/ARCHITECTURE.md` (the parts and how they connect). Design:
`docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan and task contracts:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md`. Prima's own documents: `docs/archive/prima/`; this
file's history: `docs/handoff-archive.md`.

**`origin` is this product's own private repository, `Rezasz/medical-revops-dental`. Prima's
`Rezasz/prima-lead-desk` is the remote `prima`, with its push URL disabled: never push to it, its `main` deploys
Prima's live app. Push to `origin` and deploy only on the user's go.**

## Current state
- **2026-12-10:** `scripts/windows/install-medrev.ps1` added (README › Deploy › Windows machine): a one-shot installer for a
  demo on a plain Windows host (Docker Desktop, clone, generated `.env`, build, health wait; `-Domain` adds Caddy HTTPS).
  Parsed in PowerShell 7 and its env key set checked with `docker compose config`; not yet run on a Windows machine.
- **2026-11-20 18:43:** FD-170+171 live (`7138702`, deployment `S9ebnPBobLzUTwos_wnfF` 14:39, health 200). FD-172 merged to main,
  not pushed: one fixed prompt line saying the Patient privacy and Only what's needed cards override every other
  instruction (never the 911 message or a hand-off). Review `.agents/FD-172/review.md` (changes required: M1, M2,
  L1-L4 fixed in `16601e0`; P1 and P3 now caught by new tests). Next: push and deploy FD-172 on the user's word; when the
  suites are next re-run on the live model, FD-172 changed the prompt (no fingerprint bump, as FD-129 and FD-162).
- **2026-11-20 04:30.** Live runs `73a2a76` (FD-167..169: the HIPAA cards, editable guardrails, the two HIPAA cards'
  wording locked), Dokploy deployment `JJc9jUj6c0epZwlQ0IQRB` 03:27, health 200. FD-170 (catch-all "Anything else")
  and FD-171 (answers learned from past chats) are built, reviewed twice, fixed and merged to main (not pushed). Gate:
  server 3423 | 3 todo, web 1084, flows 20 (the boot flow flaked once at load 10, passed on re-run). Next: 1) push
  and deploy only on the user's word (both change what patients receive; FD-171 sends past chats' text to the model);
  2) after a deploy, check health, the Scenarios page's Anything else card and the Knowledge page's From past chats.
- **WhatsApp (Baileys)** is the demo channel: business number +971585655001 (`WA_BUSINESS_NUMBER` in Dokploy and
  `.env.prod`), tester +971551532063 on the demo allowlist. It reads **unlinked** (last seen 2026-11-20 03:28): the user
  re-scans the QR (Settings › Integrations › Channels › My WhatsApp › Link). Why the link drops is not investigated.
  Mock SMS (10) on, Infobip SMS (16) off (parked).
- Reviews: `.agents/FD-169/review.md`, `.agents/FD-170/review.md`, `.agents/FD-171/review.md`, `rereview.md`. Known and
  accepted for the demo: the past-chats checks refuse some harmless text (24/7, ZIP codes, "Suite 1200"), a short
  patient name can block a common word, and a chat with no linked patient record has no name check (fix before real
  patient data, starting with the new-patient form's `display_name`). R4 (a screening switched off mid-screening) is
  fixed in code (`engine.ts` give-way picks are low confidence) but has no engine test.
- Stable facts: Dokploy2 (91.107.180.92; project `medical-revops`, compose `medical-revops-hrltqo`, id
  `D_Qt0RgmOOZFXeO5Vs66f`, auto-deploy off), https://medrev.qualibot.pro and https://site.medrev.qualibot.pro. Deploy
  with `$SP/dokploy/deploy.py .env.deploy D_Qt0RgmOOZFXeO5Vs66f` then `wait-deploy.py … 900` (`$SP` =
  `/tmp/claude-1000/-home-coder-projects-medical-revops-dental/622d821f-3e10-433e-a5b8-d334c729eea5/scratchpad`,
  lost on reboot). Sign-in: owner in Dokploy's Environment and `.env.prod`; Sim Tester admin in `.env.sim-admin`.
  Fictional mode only; WhatsApp has no BAA. Real-model budgets: Part A 51 calls, Part B 151. Gate: `pnpm -r typecheck
  && pnpm -r build && pnpm -r test` under `flock -w 2700 .agents/gate.lock`; plants by reviewers only.
- The code and design are the property of Aban Smart System LLC (`LICENSE`, the README's last section).

## What's working
Every milestone of the plan (M0-M7) is merged and deployed; the list as it stood is in `docs/handoff-archive.md`
(moved 2026-11-20). Since then: the HIPAA Guardrails cards (FD-167), editable guardrails with the two HIPAA cards'
wording locked (FD-168, FD-169), live on 2026-11-20.

## What's next
1. FD-172: push and deploy on the user's word.
2. Re-run the test suites on the live model (real-model spend; ask first).
3. The live re-check of LIVE-SIM's failed steps, on the user's word (`.agents/LIVE-SIM/report.md`).
4. Before any real patient: BAAs with every processor, backups and a restore drill, encryption at rest, idle sign-out,
   a channel gate outside fictional mode.

## Needs you
- [x] 2026-11-20 · Push and deploy FD-170 (catch-all) and FD-171 (answers from past chats)? Both change what patients
  receive; FD-171 sends past chats' text to the model. (recommendation: yes, after the gate)
  → 2026-11-20 14:37, the user: "Yes and yes". Pushing and deploying.
- [x] 2026-11-20 · FD-169 review M1: the lock keeps the two HIPAA sentences in the prompt but does not make them win; a practice's own rule ("tell a parent about visits") could contradict Patient privacy. Add one fixed prompt line saying those two rules override every other rule? (recommendation: yes, as its own small change)
  → 2026-11-20 14:37, the user: "Yes and yes". FD-172: the fixed prompt line; its deploy is asked separately.
- [ ] 2026-11-19 · Infobip after the top-up ($6.00 USD balance seen; the key reads SMS logs but gets 403 on numbers and 10DLC
  registration): trial banner gone? 10DLC brand and campaign for +1 203 633 8965 registered? Your phone number(s) for
  the demo allowlist. OK to switch the live app's SMS from Mock SMS to Infobip? (recommendation: yes, once 10DLC is
  confirmed; then one test text to your phone)
  - 2026-11-19 17:59 answered: trial "I think" lifted; check +1 203 633 8965 is OK; yes, switch live SMS to Infobip.
    Phone numbers for the allowlist: not yet given. 18:01: switched (Current state); 18:18: the notification
    profiles' URLs given to the user. 18:22: parked; the user chose WhatsApp (Baileys) instead.
    Done 2026-11-19 18:01: live SMS switched as Sim Tester: Infobip SMS (integration 16, base https://api.infobip.com) on and its
    Test ok; Mock SMS (10) off. Webhook secret in `.env.infobip` (INFOBIP_WEBHOOK_SECRET). Waiting on the user: the
    portal's security setting, two notification profiles and the inbound subscription (README › Deploy, Infobip steps
    3-4; the key gets 403 on subscriptions), then phone numbers for the allowlist and one test text. Undo: Settings ›
    Integrations › Channels, Infobip off, Mock SMS on.
- [ ] 2026-11-19 · The demo time (asked 2026-11-18, unanswered), and the Play-the-night "replies never arrived" message
  (a behaviour change, FD-163 follow-up; recommendation: yes).
- [ ] Standing since 2026-11-13/14: nine consultant decisions (the model, the emergency and clinical flags, the post-op
  pick, the unclear red-flag answer, the manual's behaviours, the refused emergency booking, consult 10's formatting)
  and FD-82's guide PDF. Each stands unless you reverse it; the full list is in `docs/handoff-archive.md` (moved
  2026-11-19 18:21).


## Follow-ups
- FD-171: a chat with no linked patient record has no name check; fix before real patient data (the new-patient
  form's `display_name` first). R4 has no engine test.
- Every other open follow-up (FD-155 to FD-165's minors, the flaky tests, FD-89's lists, before real patients):
  `docs/handoff-archive.md`, "Moved 2026-11-20 04:30" › "Follow-ups, still open".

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
| FD-148 | Review minors: the money-back guarantee forms, no duration on a missed call, two pinning tests (FD-65, FD-69, FD-142) | done | 2026-11-14 04:04 | 2026-11-14 13:11 |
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
| FD-86 | Dark-mode audit and visual QA | done | 2026-11-14 12:22 | 2026-11-14 16:25 |
| FD-87 | Demo reset | done | 2026-11-14 08:52 | 2026-11-14 14:06 |
| FD-88 | README, HANDOFF, ARCHITECTURE, deploy files for app + mocks | done | 2026-11-14 12:51 | 2026-11-14 16:34 |
| FD-89 | Final whole-branch security review | done | 2026-11-14 14:10 | 2026-11-14 17:39 |
| FD-149 | The plants run's close: the seven stale plants renewed, a plants-file check, and the photo-consent ready test | done | 2026-11-14 12:51 | 2026-11-14 13:01 |
| FD-150 | Minors batch: server logs, error bodies and dead code | done | 2026-11-14 17:49 | 2026-11-14 20:16 |
| FD-151 | Minors batch: test gaps, the scans and the suite replay | done | 2026-11-14 18:27 | 2026-11-14 20:16 |
| FD-152 | Minors batch: the survey, the demo history, the KPIs and usePolling | done | 2026-11-14 18:27 | 2026-11-14 20:16 |
| FD-153 | Minors batch: phone tap targets, section links and three web tests | done | 2026-11-14 18:27 | 2026-11-14 20:16 |
| FD-154 | Real SMS through Twilio for the live demo (allowlisted numbers) | done | 2026-11-18 02:42 | |
| FD-155 | Infobip SMS as a switchable fallback to Twilio | done | 2026-11-18 03:13 | |
| FD-156 | A demo allowlist screen in Settings | done | 2026-11-18 03:13 | |
| FD-157 | Demo blockers: workflows dead after Reset demo; the claim guard after registration | fix | 2026-11-18 03:15 | |
| FD-158 | The Help Centre guide merged into the in-app help | done | 2026-11-18 03:47 | |
| FD-159 | A search that found no time answers and hands off instead of failing the turn (side session) | done | 2026-11-18 05:39 | 2026-11-18 05:39 |
| FD-160 | D1: false booking claims pass the guard | done | 2026-11-18 17:36 | 2026-11-18 22:05 |
| FD-161 | D3: a follow-up drops out of its scenario | done | 2026-11-18 17:36 | 2026-11-18 20:20 |
| FD-162 | D2: reschedule to an unoffered time | done | 2026-11-18 17:36 | 2026-11-18 21:28 |
| FD-163 | D4: no fictional replies in Play the night on live | done | 2026-11-18 17:36 | 2026-11-18 18:20 |
| FD-164 | D5: Spanish texters get the English intro | done | 2026-11-18 17:36 | 2026-11-18 17:57 |
| FD-165 | The demo flows (e2e, Play the night) follow FD-162's offer-first rule | done | 2026-11-18 22:00 | 2026-11-18 22:30 |
| FD-166 | The Aegean palette (navy sidebar, Aegean blue, stone) and the attention red for what needs a person | done | 2026-11-19 15:55 | 2026-11-19 16:27 |
| FD-167 | HIPAA guardrail cards: Patient privacy, Only what's needed (from the 2026-11-19 readiness report) | done | 2026-11-19 19:49 | 2026-11-19 20:19 |
| FD-168 | Editable guardrails: reword a card's rule, add own prompt-rule cards | done | 2026-11-19 20:32 | 2026-11-19 21:07 |
| FD-169 | Lock the wording of the Patient privacy and Only what's needed cards | done | 2026-11-20 03:08 | 2026-11-20 03:26 |
| FD-170 | Catch-all "Anything else" scenario: AI replies on its own when no other scenario fits | done | 2026-11-20 03:28 | 2026-11-20 04:34 |
| FD-171 | Learn from all chats: staff-approved Q&As from past conversations as knowledge | done | 2026-11-20 03:37 | 2026-11-20 04:34 |
| FD-172 | Fixed prompt line: Patient privacy and Only what's needed outrank every other instruction | done | 2026-11-20 14:40 | 2026-11-20 18:43 |

## Last commit
Main's merge of FD-172, then this docs commit; not pushed. Live runs `7138702` (deployed 2026-11-20 14:39).
Closed material is in `docs/handoff-archive.md`.

## Decisions
- 2026-11-20 16:59 · The user: this project stays Medical RevOps only. The HIPAA PDF only fed extra guardrail cards for
  the demo; HIPAA readiness is not a workstream here. 17:59: "forget that plugin" (no plugin work).
- 2026-11-20 14:37 · The user: "Yes and yes": push and deploy FD-170 and FD-171; add one fixed prompt line saying the
  Patient privacy and Only what's needed cards override every other rule (FD-172).
- 2026-11-20 03:08 · The user: lock the two HIPAA cards' wording (finding 6), then push and deploy FD-168 with it. FD-169.
- 2026-11-20 03:17 · The user: "use previous chats as knowledge" means learn from all chats (not only the same patient's history). Recommended guard, to confirm in the design: staff approve each Q&A before it counts. FD-171.
- 2026-11-20 03:17 · The user: a catch-all scenario for messages no other scenario matches, AI replies on its own (policy auto), on by default, cannot be deleted; today such messages get a staff draft. FD-170.
- Older decisions: `docs/handoff-archive.md` (moved up to 2026-11-19 20:26 on 2026-11-20).
