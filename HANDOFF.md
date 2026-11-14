---
status: paused
phase: After M7 · the minors batch merged (FD-150 to FD-153, 2026-11-14 20:15)
next: the user's call — push and redeploy the minors batch; the open follow-ups
tests: server 3271 | 3 todo · flows 20 · web 1038 (full gate 114, 2026-11-14 20:15)
hosting: dokploy:medical-revops/medical-revops-hrltqo
live: https://medrev.qualibot.pro
updated: 2026-11-14 20:16 +04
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
- Every task of the plan is merged; FD-89, the final whole-branch security review, was last (`52ecc0f`, approved with
  no blocker open, full gate 113). M7 is finished. Main is pushed to `origin` through FD-89's squash and this file's
  fold (2026-11-14, on the user's "Allow and then push").
- The app is deployed on Dokploy2 (91.107.180.92; project `medical-revops`, compose `medical-revops-hrltqo`,
  auto-deploy off) on the user's domain: the staff app https://medrev.qualibot.pro (`live:` above) and the hosted
  site https://site.medrev.qualibot.pro, each with a Let's Encrypt certificate (to 2027-02-12, renewed by Traefik).
  It runs main `ebaa2f4` (M7's close), redeployed 2026-11-14 18:15 with the new hosts; the old traefik.me hosts
  answer 404. Each later deploy waits for the user's go.
- Sign-in: owner `owner`, its password in Dokploy's Environment tab and the git-ignored `.env.prod` (mode 600, which
  also holds a copy of `SETTINGS_KEY`).
- The real domain unlocks the service worker, the installable app and push; they are served (`/sw.js`, the manifest)
  but not yet tried on a phone. No IndexNow key is set up for the site.
- One app process per database file, one SQLite file per process, the mocks as a second process from the same image.
- Fictional mode only (`DATA_MODE=fictional`); WhatsApp has no BAA; every outside system is a mock.
- Real-model budgets (FD-36, ratified by the user): Part A has 51 calls left and Part B 151. Spend beyond them is never
  an agent's to decide.
- The gate: `pnpm -r typecheck && pnpm -r build && pnpm -r test`, one package at a time under
  `flock -w 2700 .agents/gate.lock`. The plants (committed defects that a test must catch) are run by reviewers, the
  fourth top-up was green at 14:31 (67 of 67 caught), and FD-89's last part caught 65 of 65 plants and reds.
- The documentation is current as of FD-88: a README test (`server/src/deploy.test.ts`) keeps its env table, the
  schemas and `.env.example` in step, and no "Lead Desk" or "Prima" string is left in `server/src` outside tests.

## What's working
By the plan's milestones (every task is in the plan's index and the archive's merge log; each squash commit's body
holds its review history and gate).
- **M0 · Foundation.** The retired real-estate parts removed; contracts by area and the route registry; the clock,
  practice profile, US phone region and fictional-data mode; light and dark theme and the navigation shell; the audit
  log; staff, roles, the break-glass owner and the Atlantic staff seed; staff password sign-in and team management.
- **M1 · The mocks and the plumbing.** The mocks process, the mock Dentrix (entities, read and write tools, change log,
  visit history), the encrypted integrations store, the connector registry with URL safety, mock SMS and email, signed
  inbound webhooks, the send gate (kill switch, window, caps, opt-outs, demo allowlist), the patient simulator and the
  appointment book.
- **M2 · Patients.** The CRM sync from Dentrix, the patients API with view audit, the list, record panel and page,
  the brand kit.
- **M3a and M3b · The inbox and the assistant.** WhatsApp into conversations, the inbox (list, thread, record panel,
  notes, drafts), teams, labels, macros and reply-time promises; the guardrail detectors, scheduling rules and slot
  finder, the action catalog, the assistant engine (identify, scenarios, policies, completion check, trace),
  waitlist, callbacks; the emergency path and its hardening.
- **M4 · Operations.** The workflow engine, pages, cadence editor, recall, Play the night, treatment follow-up,
  balance reminders; the report engine and the morning huddle; mock eligibility, payers and referrals, the exception
  engine, prior authorization, referrals, records requests; the full Today, Pause all outreach and demo time; the
  command bar (search, answers, proposals that run after OK); reactivation, no-show and speed-to-lead; Demo 2's flows.
- **M5 · The website and growth, and the deploy files.** The hosted website with its editor, online booking and forms;
  review platforms and requests with no gating; campaigns, ads and attribution; search visibility; the content library
  and calendar; social; the Dockerfile and both compose files (FD-140), the DOM test environment, and the review
  minors.
- **M6 · Voice.** The mock voice provider and call simulator, voice triage and call records, the Calls page and mobile
  call sheet, recall call steps.
- **M7 · Finish.** Demo history (conversations, calls, workflows, and the Growth screens), reports (live operations
  and the roadmap KPIs), the setup checklist, the help centre, the Integrations screen with LLM keys in the store, the
  satisfaction survey, hand-logged staff calls, the patient lifecycle map, model comparison over a test suite, mobile
  polish, Settings › Demo data › Reset demo (FD-87), and these documents (FD-88). The dark-mode audit and visual QA
  (FD-86), and the final security review (FD-89).

## What's next
1. **The user's decisions** in "Needs you" below: deploy main to the live demo first, then a real domain, then a
   minors batch or a stop at M7.
2. **After M7** (not before): the real domain with a trusted certificate and the service worker, push and the
   installable app; real providers one by one (an adapter and a connector each); a BAA for WhatsApp and 10DLC
   registration for SMS before any real patient; FD-89's before-real-patients list and the open follow-ups below.

## Needs you
- [x] 2026-11-14 · Deploy main to the live demo (recommendation: yes). The demo runs `8b1b2d2` from 01:48; main has
  FD-80 to FD-89 since, and FD-87's weekend-start history fix. Auto-deploy is off, so a push alone deploys nothing.
- [x] 2026-11-14 · After M7: one batch of the reviews' minors (FD-89's m1-m23, the 390 px tap targets, the slow test
  titles, the dead `Agent.last_assigned_at`), or stop at M7 and leave them listed (recommendation: one batch,
  test-only and small fixes, under one review).
- [x] 2026-11-14 · A real domain for the app (recommendation: when you want one; nothing blocks the demo). The
  deployment runs on temporary traefik.me hosts with a self-signed certificate; a real domain adds a trusted
  certificate, the service worker, the installable app and push, and lets IndexNow go out. Give two names (the staff
  app and the site, normally `site.` under it) and the DNS access.
- [ ] 2026-11-14 · FD-82's help articles: the setup-guide PDF the plan names is on your Mac, not on the build server,
  so they are written from the app's screens. To have them follow it, copy it to `.agents/FD-82/guide.pdf`
  (recommendation: no action; the articles stand as they are)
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
- [ ] 2026-11-13 · The manual's model behaviours, decided by consultant consult 9: yes to both. A recall "yes" read as
  reschedule, with no visit to move, goes to the thread's booking scenario and books; "the first one" means the first
  time the patient saw, else the code books nothing. Yours to reverse: "as built" (`.agents/consultant/consult-9.md`).
- [ ] 2026-11-13 · A refused emergency booking, decided by consultant consult 9 (patient safety): when Dentrix will
  not book a broken-tooth patient, the code hands off to the Front Office at high, not to Clinical: the spec's
  no-time route, a 15-minute clock instead of 30, and the team that can fix the record. Yours to reverse: "item 11 as
  the PM wrote it" (`.agents/consultant/consult-9.md`).
- [ ] 2026-11-13 · Consultant consult 10 decided: the assistant's `*` list marks become dashes and `**` bold goes, on
  every channel, before the outbound checks (FD-137; no prompt change); FD-136's no-time texts forbid offering other
  times and say "contact", not "call"; a narrow "we guarantee" list joins the guardrails after M5. Yours to reverse
  (`.agents/consultant/consult-10.md`).

## Follow-ups
The open ones. Closed items are in `docs/handoff-archive.md`, whose "Open in this archive" list FD-89 reads too.
- **From the minors batch's review** (`.agents/FD-150/review.md`): m1 a rate under 0.05 % reads "0.0 %" (the user may
  want "<0.1 %"); m2 the mocks' request log still writes `req.url` (`mocks/app.ts:128`); m3 `workflowConstants`
  misses `export { X as Y }` and a constant whose `kind` is not its first key; m4 `scrollIntoView` stubbed and never
  restored in two web tests; m5 `usePolling`'s `set` is not ordered against loads in flight. FD-153: three new 44 px
  rules never drawn by the rig's data; inbox settings' section landing may drift as sections load (unverified).
- **After M7, from FD-89** (`.agents/FD-89/review-last.md`, Lists 2-5; Part A's in `review-A.md`). No blocker is
  open.
  - Minors m1-m20 (Part A, less m13) and m21-m23. m21: the never-after rule knows an emergency or complaint scenario
    by its key's words, so an admin's scenario under another key, or a workflow step's `wf:` via, would be surveyed;
    a question for the consultant (should a scenario mark itself?). m22: the real-names scan walks `.test.ts(x)`
    only, not the test helpers and fixtures.
  - Dead code: `Agent.last_assigned_at` (`contracts/staff.ts:14`, `db/agents.ts:16` and `:37`, `staff.test.tsx:14`)
    and the `demo` field's comment (`contracts/staff.ts:20`). FD-105's m2 and m3. FD-88's m1 and m2 (the README
    reader's "first cell only", the three compose-only rows allowed but not required).
  - Slow titles against the 7.5 s bound, one run each at a 5-minute load near 3: the whole reset
    (`demo/resetRoutes.test.ts`, 10.0 s; 12.5 s under load before), the KPIs' 90 days on history
    (`reports/kpis/routes.test.ts`, 8.9 s), the webhooks flood (7.4 s).
  - Earlier items still open: `captureLogger().text()` without pino's own fields, and FD-147's m2 (`555 0142`); the
    history run's `web_requests` and hung-rows narrowing; `usePolling`'s late answer; `ReviewCard` and
    `useDemoNotice` held by no test; the help slug's `?`. Whether FD-86 closed FD-78's m3, FD-79's m3 and m4, FD-80's
    m2 and FD-85's m1 is unchecked.
- **Before real patients** (FD-89's List 3, `review-A.md`): it stands, with these deploy notes kept where a deployer
  reads: the proxy's access log drops query strings (FD-26), and a CDN in front of the site host keeps `/widget`
  cached (FD-69); consults 27 and 30 (`outreach_paused`'s default).
- **Mocks and deploy:** FD-140's m3 (the egress probe, and the host's Docker version) needs the host, which has no SSH
  alias here. The live demo gets FD-87's weekend-start history fix only with a new deploy, on the user's go.
- **Help articles:** `reports.md` describes Live operations and the KPIs tab (FD-82); if a ring-time setting is ever
  built, `phone-line.md` gains it.
- **Plan text:** the plan's line 49 still says `origin` is Prima's live repository; `CLAUDE.md` (since 2026-11-10) has
  `origin` as this product's own repository. `CLAUDE.md` wins. The plan line sits inside a hard rule, so it is left for
  the user to reword.
- **Plants:** the M5 and M6 plants gate is green through the fourth top-up; FD-89's last part caught 65 of 65.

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

## Last commit
`dec75a4` fix: the after-m7 minors batch (FD-150 to FD-153, full gate 114). Before it: `52ecc0f` (FD-89's squash).
The Tasks table and the decisions log carry over; closed material is in `docs/handoff-archive.md`.

## Decisions
- Older decisions: `docs/handoff-archive.md` (moved 2026-11-14 12:53).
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
- 2026-11-14 13:20 · PM consult 72 (FD-87's review brief, `.agents/FD-87/review-brief.md`): Part 4b's fix is
  `content.ts` L167, ranking only weeks that hold a weekday (the guards alone dropped a ranked post), and no other
  history planner has the pattern; the review (sonnet · high, 3 plants, p3 held out) runs on `3ae3624`; parts of the
  plan's FD-87 Web rules were never built (Generate, the demo time line, the danger button, the dialog's two lists,
  the step list), so one fix round is certain, with consult 70's ready test; the built copy is accepted; plan rows
  1-7.
- 2026-11-14 13:41 · PM consult 73 (FD-88's review): reviewer · sonnet · high on 289f3c7 against 2dcb73e, no review
  merge; APPROVED 13:36, no B, plants 3 of 3 (P3, the database-name red the harness denied Part 1, now watched); D1
  (compose requires SITE_HOST) and D2 (MOCKS_PUBLIC_URL's default) ride in Part 2 via part2-additions.md, still with
  no second review; D3 traefik.me stays; m1-m2 to FD-89; 2a the Prima hard-rule line stays, plus 'never change the
  git remotes'; 2b env.ts L80's stale note in Part 2; FD-89's brief moves up to FD-87's verdict; plan rows 1-6.
- 2026-11-14 13:45 · The M5/M6 plants gate is GREEN (PM consult 71's 5a): the third top-up caught 82 of 82 at END3
  9424b9d, 0 missed, 0 broken, 0 stale, with the consent plant's red watched; its one new plant
  (rr-spoken-stop-keeps-old-time) was missed and landed with its ready test as 9418fad, test-only.
- 2026-11-14 14:21 · PM consult 74 (FD-89's brief, on track): FD-89 in two parts, review stages gp · opus · max,
  rounds opus high, at most 2. Part A on df39f65 (FD-87's squash) since 14:10: items 1-5 and 8-15, C1-C7, probes Q1
  (no secret read back) and Q2 (survey after a placed emergency, an expected B), plants P1-P4. Last part at FD-88's
  squash: items 6, 7, 16, P5, A0..A1. Follow-ups judged in FD-89/followups.md. Top-up 4 moved to FD-87's squash;
  FD-88 Part 2 to FD-86 Part 3's hand-back; early re-review 1; plan rows 1-3; M7 about 20:15-00:15, unbounded.
- 2026-11-14 15:14 · PM consult 75 (FD-86 review brief, FD-88 Part 2): FD-86 review is reviewer · sonnet · high,
  fresh, at Part 3 hand-back, base 02f7ff9, tip filled at dispatch. No rig: it re-runs the pixel compare and --list,
  recounts the table, opens at most 24 shots. Plants: p1 the named drawer plant, p2 Escape focus and p3 (held out)
  the stored theme choice, the two code-that-holds titles; the named svg-part plant stands on its 12:24 red record.
  FD-88 Part 2 dispatches beside it, no consult, file-disjoint. Plan rows 1-2. M7 about 19:00-22:30, unbounded.
- 2026-11-14 16:27 · The orchestrator: FD-88's `handoff-final.md` (decision 10) is folded into HANDOFF at M7's close
  (FD-89's squash), not at FD-88's: FD-89 is in flight, and the resume note and the Tasks table must stay live until
  then (the global rules keep the front matter and the Tasks table in any case). Closed material moves to
  `docs/handoff-archive.md` at that fold.
- 2026-11-14 17:09 · The user ("Allow and then push"): FD-89 round 1's five denied or untried hand-edit reds are
  allowed, taken by FD-89's last part (a reviewer stage) in its throwaway worktree P, each edit restored; then main
  is pushed to origin. A push only, not a deploy.
- 2026-11-14 17:10 · Pushed main to origin (`8b1b2d2..bbe2179`, fast-forward, 58 commits, 439 files: FD-80, FD-82,
  FD-85, FD-86, FD-87, FD-88, FD-148, FD-149 and docs; full gate 112). Dokploy's auto-deploy is off, so nothing
  deployed: the live demo still runs the 01:41 build, with the weekend-start history bug, until the user asks to
  deploy. FD-89 is not on main yet; its merge needs another push.
- 2026-11-14 17:40 · M7 closed: FD-89 squashed as `52ecc0f` at full gate 113 (server 3256 | 3 todo in 433, flows 20,
  web 1020 in 145), approved by its last part with no blocker open. FD-88's final HANDOFF folded in; the previous
  Resume here, Follow-ups and Needs you moved to the archive.
- 2026-11-14 17:46 · The user: "medrev.qualibot.pro is pointed to the dokploy server", "for 2 do the minor edits",
  "also deploy". So: deploy main to Dokploy2 now; the minors batch runs; the staff app moves to medrev.qualibot.pro.
  At 17:46 public DNS (Cloudflare, Google) gives medrev.qualibot.pro A 91.107.179.61, while Dokploy2 is 91.107.180.92
  (seconddokploy.vyxlo.com); .179.61 serves neither host, so the record must change before the domain switch. The
  site needs a second name too (proposed site.medrev.qualibot.pro).
- 2026-11-14 17:48 · Deployed main `ebaa2f4` to Dokploy2 on the user's "also deploy": compose.deploy at 17:47, done
  17:48; containers healthy; health 200; routes new since `8b1b2d2` answer 401, not 404. The weekend-start history
  fix is in the build; not exercised live (no history run on the live demo without the user's say).
- 2026-11-14 18:17 · The user set medrev.qualibot.pro and site.medrev.qualibot.pro to 91.107.180.92 (re-pasted the
  Dokploy key: the same as stored). Dokploy env PUBLIC_HOST, SITE_HOST and PUBLIC_URL switched (and the local
  `.env.prod`), redeployed 18:15-18:16 (`DLZDVbzJRh9VIEgRpHSG0`): Let's Encrypt on both, health 200, http→https 301,
  owner sign-in, `/api/auth/me` and the KPIs 200, logout 200. No IndexNow key exists: offered, not added.
- 2026-11-14 18:32 · PM consult 76, the after-M7 minors batch: four std tasks from main's tip (e728a55 or a later
  docs-only tip), no file shared. FD-150: server logs, error bodies, dead code. FD-151: test gaps, scans, suite
  replay. FD-152: survey, history, KPIs, usePolling. FD-153: phone tap targets, section links, web tests, README.
  Each implementer · sonnet · high. Then one batch review on an integration branch, gp · opus · high (health data), 3
  plants (1 held out), one fix round. About 1,000 lines. Design, user, consultant and pre-patient items stay out
  (consult-76.md §1). Plan rows 1-2 now, row 3 at the close (`.agents/FD-150/plan-row3-at-close.md`). README stays
  off main until FD-153 merges.
- 2026-11-14 19:58 · The minors batch's review: CHANGES REQUIRED (B1, B2, both test gaps; no live leak). Its rulings:
  FD-150's integrations line sound; FD-151's narrower scan right; FD-152's "ó" right; FD-152's TaskStop after a
  denied `pkill` of its own wait loop was a second route to a denied effect (no harm; its report's "did not look for
  another route" is inaccurate). Surfaced to the user; later briefs name other tools explicitly in the denial rule
  and forbid background wait loops.
- 2026-11-14 20:16 · The minors batch closed: squashed as `dec75a4` at full gate 114 (server 3271 | 3 todo in 434,
  flows 20, web 1038 in 149); code tree equals the gated `6ccb8c7`; plan row 3 applied; five worktrees removed. Not
  pushed or deployed (the user's go).
