---
status: active
phase: Live demo · LIVE-SIM defect fixes (FD-160 to FD-164)
next: FD-160 re-review 2 and FD-162 re-review, then merge 160 then 162 into integ/fix-live, gate, push, deploy, live re-check
tests: server 3335 | 3 todo · flows 20 · web 1069 (integ/demo 6974b49, 2026-11-18 06:38)
hosting: dokploy:medical-revops/medical-revops-hrltqo
live: https://medrev.qualibot.pro
updated: 2026-11-18 22:20 +04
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
- **In flight (2026-11-18 22:20), RESUME HERE.** The user's "fix them" (LIVE-SIM D1-D5). Rules for every agent:
  `.agents/FIX-LIVE/common.md` (never `git stash`, never `cd` into a worktree). Each task is in
  `.claude/worktrees/fd-N` on `task/fd-N`, branched from main `814793c`, committed and clean.
  - **Running at write time (2026-11-18 22:20)** (dead if the session restarted; re-dispatch from their briefs):
    - The FD-165 review (reviewer · high), brief `.agents/FD-165/review-brief.md`, writes `.agents/FD-165/review.md`.
    - The full gate on `integ/fix-live` `fb5991a` (background, under the lock), per package; log
      `.agents/FIX-LIVE/integ-gate-2.log`, outputs `.agents/FIX-LIVE/gate2-*.out`. If it is missing after a restart,
      re-run step 3.
  - **Branch state (2026-11-18 22:20):** `integ/fix-live` `fb5991a` = main + FD-160 (`f9eff87`), FD-161 (`3f6c91b`),
    FD-162 (`47e2fe4`), FD-164 (`0402ab8`) and FD-165 (`ae77846`). FD-160 to FD-164 are DONE and reviewed; FD-165 is
    in review. FD-163 was done with no code. The first integration gate failed 4/20 e2e flows at `2f3ebce`; FD-165
    fixes those.
  - **Next steps, in order:**
    1. If `rereview-2.md` / `rereview.md` exist, read their verdicts; if not, re-dispatch the re-review(s) from the
      brief(s). CHANGES REQUIRED → write `fix-N-brief.md` with rulings and dispatch a fresh gp · opus · high
      implementer on that branch (the original implementers are gone after a restart), then a scoped re-review.
    2. (Done) all four branches are merged into `integ/fix-live`. Expect conflicts in `engine.ts`,
      `complete.ts`, `engine.test.ts`. Then convert FD-160's test "after a booking completed this turn, the same
      replies go out…" to offer first, then pick (FD-162 forbids same-turn find-and-book; review I1). Scripted
      outbound answers on other branches need `claims_action: false`.
    3. (Running) the full gate under the lock: `flock -w 2700 .agents/gate.lock -c 'pnpm -r typecheck && pnpm -r build && pnpm -r
      test'` in the integration worktree (log to `.agents/FIX-LIVE/integ-gate.log`). Known flakes: boot test under
      load; `mocks/voice/scripts.test.ts` "1987".
    4. Fast-forward main to `integ/fix-live`, update README/HANDOFF, commit; push origin only when the user asks
      (they have asked "update github" after each process; /ug pushes), listing the files first.
    5. Deploy: `python3 -I $SP/dokploy/deploy.py .env.deploy D_Qt0RgmOOZFXeO5Vs66f`, then `wait-deploy.py … 1500`;
      check `/api/health` and the bundle.
    6. Live re-check as Sim Tester (`.env.sim-admin`), re-running LIVE-SIM's failed steps
      (`.agents/LIVE-SIM/report.md`): D1 the Tara sequence; D3 Noor's name+DOB; D2 Eusebio's "move my dec 8 appt"
      then "2nd one pls"; D5 a Spanish first text; D4 Reset then Play the night (expect replies > 0). Then report to
      the user.
  - **Open for the user:** the demo time (asked, unanswered); Infobip top-up then real SMS setup; the Play-the-night
    "replies never arrived" message (behaviour change, needs OK). `$SP` =
    `/tmp/claude-1000/-home-coder-projects-medical-revops-dental/622d821f-3e10-433e-a5b8-d334c729eea5/scratchpad`
    (lost on reboot; deploy scripts there; if missing, rewrite from the Dokploy API).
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
- FD-160 re-review 4 F2: fix 1's held lines over-block a few non-claims with no visits on the books ("Once you're set
  up…", "Once you're on the schedule…", "If we have you on Tuesday at 9, would that work?"); "You're all set — I've
  updated your phone number." claims either way. Each blocks and hands off; nothing false is sent.
- Two sentence splitters now live in `complete.ts` (FD-160's claim day reader, FD-162's `shownOptions`); both must
  treat "AM."/"PM." as a sentence end. Unify into one helper later.
- Flaky test: `server/src/mocks/voice/scripts.test.ts` "the log must not contain \"1987\"" matches a bare 1987
  anywhere in the log (an id or timestamp can carry it); seen once in FD-161's full run, passed 3/3 alone. Match the
  fictional date of birth in context instead.
- FD-161: in the Playground a new number's dry `register_new_patient` doesn't carry its identity to later turns, so a
  pick there can't book in code; the real path books.
- FD-163: a stored mock webhook secret that drifts from the env makes Play the night silently get 0 replies. Proposed
  (behaviour change, needs agreement): the night names unreached replies when its waits time out, or a Mock SMS Test
  that has the mocks send a signed ping. Also: one local Reset failed at its history step right after a boot's
  history ended (not investigated).
- FD-164: Assistant setup has no field for the Spanish greetings (`greetings_es`); only the seed and the code default
  supply them. A patient whose preferred language is Spanish but who writes in English gets the English greeting.
- `tests/smoke/boot.test.ts` "a night left running is interrupted at boot" failed once under load (server exited 1
  before listening; stderr not captured), passed alone and on rerun. Capture the child's stderr in the test so the
  next flake names its cause.
- Claim guard, pre-existing at main: "You're set up for Tuesday at 9 and all set!" is not a claim. The wait-list
  CLAIMS pattern grows quadratically (17 ms at 6,000 characters; about 50 ms near 9,000), safe while model replies
  are length-capped.
- FD-159 review minors (`.agents/FD-159/review.md`): the note wording under draft/blocked, the untested draft,
  screening and runDry paths, and a brittle hint pin.
- FD-155 review minors after the demo: a null entry in `results[]` 400s the whole batch; 19-digit ids log as
  `[unloggable]`; capture a real Infobip inbound, HMAC and delivery report to replace the provisional fixtures; spec
  §6.3 still says WhatsApp for the allowlist.
- REV-156-157 minor 5: `DELETE /api/gate/demo-allowlist/:phone` puts the phone in the URL path, so a failed remove
  shows it in the browser console; move it to a body or an id. After the demo.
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
| FD-154 | Real SMS through Twilio for the live demo (allowlisted numbers) | done | 2026-11-18 02:42 | |
| FD-155 | Infobip SMS as a switchable fallback to Twilio | done | 2026-11-18 03:13 | |
| FD-156 | A demo allowlist screen in Settings | done | 2026-11-18 03:13 | |
| FD-157 | Demo blockers: workflows dead after Reset demo; the claim guard after registration | fix | 2026-11-18 03:15 | |
| FD-158 | The Help Centre guide merged into the in-app help | done | 2026-11-18 03:47 | |
| FD-159 | A search that found no time answers and hands off instead of failing the turn (side session) | done | 2026-11-18 05:39 | 2026-11-18 05:39 |
| FD-160 | D1: false booking claims pass the guard | done | 2026-11-18 17:36 | |
| FD-161 | D3: a follow-up drops out of its scenario | done | 2026-11-18 17:36 | |
| FD-162 | D2: reschedule to an unoffered time | done | 2026-11-18 17:36 | |
| FD-163 | D4: no fictional replies in Play the night on live | done | 2026-11-18 17:36 | |
| FD-164 | D5: Spanish texters get the English intro | done | 2026-11-18 17:36 | |
| FD-165 | The demo flows (e2e, Play the night) follow FD-162's offer-first rule | review | 2026-11-18 22:00 | |

## Last commit
`49c7871` docs: update readme and handoff (code at `6974b49`; live runs `4fc3bf2`, same code). This docs commit
follows it. The Tasks table and the decisions log carry over; closed material is in `docs/handoff-archive.md`.

## Decisions
- Older decisions: `docs/handoff-archive.md` (moved up to 2026-11-18).
- 2026-11-18 17:36 · The user: "fix them" (LIVE-SIM D1-D5). Dispatched from main `814793c`, common rules
  `.agents/FIX-LIVE/common.md`: FD-160 D1 claim patterns plus a `claims_action` flag in the outbound classifier (gp ·
  opus · high); FD-161 D3 a thread keeps its active scenario for follow-ups (gp · opus · high); FD-162 D2 book and
  reschedule only to an offered slot, no second write after a failure (gp · opus · high); FD-163 D4 night replies,
  reproduce locally, config or code (gp · opus · high); FD-164 D5 Spanish intro and after-hours (implementer · sonnet
  · high). Then reviews for 160-162, integration, gate, push, deploy, a re-run of LIVE-SIM's failed steps.
- 2026-11-18 17:58 · FD-164 closed by the orchestrator (one commit, 12 files +197/−13, server only): a Spanish first
  message gets the configured `greetings_es` or the code's Spanish default; the Atlantic seed gains `greetings_es`
  (staff name in the install seed only, allowed). assistant+seed 375 pass; full server 3343 pass with 1 timing flake
  (kpis 1595 ms vs 1500 ms at load 10), rerun alone 7/7. Two of eight reds were TypeErrors (missing text keys), not
  assertions; the six assertion reds cover the behaviour. Follow-up: a Spanish greetings field in Assistant setup.
- 2026-11-18 18:19 · FD-163 (`.agents/FD-163/report.md`): not reproducible locally under any production setting
  (11-12 replies each); reproduced exactly (about 90 sent, 0 replies, 48 s) only when the app's stored Mock SMS
  webhook secret differs from the mocks' `MOCK_SMS_WEBHOOK_SECRET`. The app seals it at first boot (13 Nov);
  `.env.prod` last changed 14 Nov 18:15 (the domain move). No code change. Fix: replace the live Mock SMS, email and
  voice `webhook_secret` with the env values via `PUT /api/integrations/:id/secrets/webhook_secret`, as Sim Tester,
  by `$SP/fix-mock-secrets.py` (prints statuses only). Verify in the live re-check (Play the night).
- 2026-11-18 18:19 · Live mock secrets restored as Sim Tester: Mock SMS (id 10), email (11), voice (12)
  `webhook_secret` each 204. FD-163 closed with no code change (config drift); confirm in the live re-check that Play
  the night gets replies. Follow-up (needs the user's agreement, a behaviour change): Play the night names "N replies
  never reached the app" when its waits time out.
- 2026-11-18 18:22 · FD-160 done (`f5927ed`, `883a9b4`; full gate on its branch green: server 3341, web 1069, flows
  20): wider CLAIMS (EN "I have you set for", ES "he reservado" and kin) and an outbound-classifier flag
  `claims_action`, fail-closed, ignored when an action completed. The staff name in the live wording was swapped for
  an invented one in the fixtures. Merge note: other branches' scripted outbound answers need `claims_action: false`.
  Review dispatched (gp · opus · high, `.agents/FD-160/review-brief.md`), with the reminder exemption in the
  classifier prompt as the main question.
- 2026-11-18 18:41 · FD-161 done (`c454a41`, 9 files +439/−16; full server 3342 green): a thread keeps the scenario
  its newest replied turn placed, for 24 h (`SCENARIO_HOLD_MS`), ended by completion, hand-off, draft, block or
  resolve; the Playground and the suite runner hold it too. Safety cards act first. Review dispatched (gp · opus ·
  high, `.agents/FD-161/review-brief.md`). Incident: FD-161 used `git stash`, which every worktree shares; its stash
  may have been popped into FD-162 once, but FD-162's `runner.ts` is clean at 18:41. The leftover `stash@{0}` (WIP on
  task/fd-161) equals `c454a41`'s runner change: drop it once FD-162 is done. FD-162 warned. FD-161 also `cd`'d into
  its worktree in a few calls (no harm). Future briefs say: never `git stash`. Gap left: in the Playground a dry
  registration's identity doesn't carry to later turns, so a pick there can't book in code.
- 2026-11-18 18:51 · FD-160 review: CHANGES REQUIRED (`.agents/FD-160/review.md`; plants 3/3). B1: the classifier's
  reminder exemption has no facts (it sees only the reply). N1: the new "have you … for" pattern blocks the demo's
  move step for a patient with a visit. Ruling (fix 1, `.agents/FD-160/fix-1-brief.md`, resumed implementer): pass
  the patient's live upcoming visits (or "none") to the classifier; reminder-shaped patterns block only for a patient
  with no visits, otherwise the visit-aware classifier decides; done-verb patterns always block; N2: the Spanish
  "anotado/cambiado/…" verbs count only when the sentence names a visit or a time.
- 2026-11-18 18:59 · FD-162 done (`b9b8efb`, 18 files +770/−492; full server 3343 green). Cause of live's `invalid`:
  a later turn's model had no slot ids (history is text only) and rule 6 covered only `book_slot`; it re-searched
  unseen and moved to that list's 2nd time. Fix: `seenOffer` (the latest offer, filtered to options the latest
  delivered message carries) is listed with ids in the prompt ("Times on offer") and passed to every action;
  `checkedSlot` refuses any other id (`expired`, NOT_OFFERED hint); the list empties after a failed write. Ruling:
  the three behaviour changes (no same-turn find-and-book, a recall "yes" offers times first, an unlisted time never
  books) are the rule's intent and stay; the user is told. Leftover stash (FD-161's, equal to `c454a41`) dropped.
  Review dispatched (gp · opus · high, `.agents/FD-162/review-brief.md`).
- 2026-11-18 19:09 · FD-161 review: CHANGES REQUIRED (`.agents/FD-161/review.md`; plants 2/3, the scope plant
  survived). B1 a held scenario beats a later workflow message (e.g. review request → auto instead of human); B2 a
  hold overrides a low-confidence different pick and gives it auto; B3 no test for the hold's conversation scope.
  Rulings (fix 1, `.agents/FD-161/fix-1-brief.md`, resumed implementer): the hold ends on any outbound no assistant
  turn sent (workflow, staff, broadcast); hold only when the classifier names no scenario or the held one; add the
  scope test red under P3; fix the window's doc comment; end on a patient change if small; one `COMPLETING` list.
- 2026-11-18 19:26 · FD-160 fix 1 done (`7329647`; full server 3348 green): the classifier gets the verified, linked
  patient's upcoming visits (or "none"); reminder-shaped lines (`HELD`) block only with no visits, done verbs
  (`CLAIMS`) always; Spanish soft verbs need a visit or a time within 160 chars. Open demo question: the visit list
  goes only to a verified writer, so the move step must run as one. Scoped re-review dispatched (gp · opus · high,
  `.agents/FD-160/rereview-brief.md`).
- 2026-11-18 19:46 · FD-162 review: CHANGES REQUIRED (`.agents/FD-162/review.md`; plants 2/3, P2 survived). B1:
  `shownOptions` matches a bare clock time and `seenOffer` pairs the newest offer with the newest delivered message
  even when that message isn't its reply, so rule 6 can book an unread time (reproduced). Rulings (fix 1,
  `.agents/FD-162/fix-1-brief.md`, resumed implementer): an offer counts only if the newest delivered message is that
  offer's own reply; a time-only match needs no overlap and the option's day in the same sentence. I1: FD-160's
  same-turn booking test conflicts with FD-162's rule; the orchestrator merges FD-160 first and converts that test at
  integration.
- 2026-11-18 19:53 · FD-161 fix 1 done (`9cd2b2e`, 3 files +172/−15; full server 3347 green on re-run): the hold ends
  on any outbound no assistant turn sent and on a sent workflow step; it holds only when the classifier names no
  scenario or the held one; scope test (red under P3); a re-link ends it; one `COMPLETING` list. My brief wrongly had
  the implementer run P3; the re-review re-runs the plants. Scoped re-review dispatched (gp · opus · high,
  `.agents/FD-161/rereview-brief.md`).
- 2026-11-18 19:57 · FD-160 re-review: CHANGES REQUIRED, test only (`.agents/FD-160/rereview.md`; plants 2, P2 caught
  only by its probe). Code correct; the demo's move step sends on both paths (real SMS from a known number,
  Playground as a patient). Fix 2 (`.agents/FD-160/fix-2-brief.md`, resumed implementer): commit probes 1-4 (B1'
  shared-number scoping); ruling R2: a reminder line defers to the classifier only when the day or date it names is a
  listed visit's, otherwise it blocks.
- 2026-11-18 20:16 · FD-161 re-review: CHANGES REQUIRED, test only (`.agents/FD-161/rereview.md`; plants 4/5, P4
  "drop the after-the-held-turn bound" survived). Fix 2 (resumed implementer): add the review's ready test "a staff
  reply or workflow message sent before the held turn keeps the hold" as written, and rename the three-case test. The
  orchestrator checks the test matches and runs it; the reviewer already watched it fail under P4 on each leg.
- 2026-11-18 20:20 · FD-161 closed (`3f6c91b` adds the re-review's ready test, 37/37 lines verbatim, checked by the
  orchestrator; assistant 354 green). Integration branch `integ/fix-live` started in
  `.claude/worktrees/integ-fix-live` from main: FD-164 and FD-161 merged; FD-160 (after fix 2) merges next, then
  FD-162 (after fix 1) with FD-160's same-turn booking test converted.
- 2026-11-18 20:32 · FD-162 fix 1 done (`9d6657f`; full server 3349 green): `seenOffer` counts an offer only when the
  newest delivered message is one its own turn sent (`lastOfferSent`, by gate step ids; unsaved subjects tie by
  time); `shownOptions` needs the full label, or a bare time with no overlap and its day in the same sentence.
  FD-135's "newest message whoever wrote it" test rewritten: a staff message after the offer leaves nothing on offer.
  My brief again had the implementer run P2 (caught). Open demo risk: a first-contact turn sends the greeting and the
  offer as two messages; the time tie may leave nothing on offer. Scoped re-review dispatched (gp · opus · high,
  `.agents/FD-162/rereview-brief.md`), demo steps first.
- 2026-11-18 20:42 · FD-160 fix 2 done (`422b6bc`; full server 3357 green): probes 1-4 committed (B1′ shared-number
  scoping); R2: `claimsCompletion(reply, { books })`, a reminder line defers only when every day its sentence names
  fits one listed visit (weekday, month-day, weekday number, today/tomorrow/mañana; clock times ignored). Scoped
  re-review 2 dispatched (gp · opus · high, `.agents/FD-160/rereview-2-brief.md`).
- 2026-11-18 21:03 · FD-160 re-review 2: CHANGES REQUIRED (`.agents/FD-160/rereview-2.md`; plants 2/2 caught). B1
  (demo blocker) the splitter's short-word rule keeps "AM."/"PM." from ending a sentence; B2 ordinal, bare and
  numeric dates are not read. Fix 3 (`.agents/FD-160/fix-3-brief.md`, resumed implementer): an abbreviation list
  instead of the short-word rule; read "the 17th", "el 20", "11/20"; this/next weekday; esta tarde = today; R3 held
  lines if small.
- 2026-11-18 21:11 · FD-162 re-review: CHANGES REQUIRED, B2 only (`.agents/FD-162/rereview.md`; plants 5/5 caught).
  Both demo booking steps pass end to end (reschedule first contact on SMS, Playground, Spanish greeting; new patient
  on the merge). The greeting is prefixed to the offer reply, one message. B2: "PM." doesn't end a sentence in
  `shownOptions`, so a reworded offer can mark an unread time as read; the review's two-line fix and ready test apply
  as written. N1: in the Playground a new number can never book (registration runs dry, `book_slot` needs a verified
  patient): the demo's new-patient booking must run on real SMS or the simulator. I2 at merge: FD-162's hint test
  expects `recall`, under FD-161 it is `scenario`: change that one expectation.
- 2026-11-18 21:21 · FD-160 fix 3 done (`1191f75`, `complete.ts` and its tests; full server 3361 green): the splitter
  uses an abbreviation list (AM./PM. end a sentence before a capital); ordinal, bare and M/D dates are read;
  this/next weekday, esta tarde = today; R3 held lines for "we have you on <date>" and "le tenemos para …". Scoped
  re-review 3 dispatched; it blocks only on a false block of an ordinary reply or a false pass of a read shape.
- 2026-11-18 21:28 · FD-162 closed: `47e2fe4` applies re-review B2's fix and ready test as written (test 8/8 lines
  verbatim; the fix is the review's line; assistant/playground/suites 413 green). Merged into `integ/fix-live`
  (`ddfd18b`) ahead of FD-160 to save time: conflicts resolved per review I2 (import union, shared COMPLETING plus
  READ_STATES/BOOKING_WRITES, both describes kept, the recall-hint test expects `scenario`); FD-161's describe lost
  its closing braces at the join, restored. Typecheck 0; 73 files, 740 passed.
- 2026-11-18 21:35 · FD-160 re-review 3: CHANGES REQUIRED (`.agents/FD-160/rereview-3.md`; plants 2/2): four
  regressions from fix 3, B1 'a.m.' splits a sentence (false pass), B2 '8th of January' and dates with a year (false
  pass), B3 Spanish 'le tengo 2 opciones' (false block), B4 ordinals and 'St' (false block); F1 'Le tengo mañana a
  las 9 o a las 11, ¿cuál prefiere?' blocks. Ruling: the day reader does not converge (third round of new gaps) and
  is not needed for safety now that FD-162 refuses unread writes and the classifier sees the visit list; remove it
  and return to fix 1's rule. Round 5 for FD-160, so a fresh implementer.
- 2026-11-18 21:55 · FD-160 fix 4 done (`cceb0e7`; full server 3357 green): the day reader removed, fix 1's rule
  back, `le tengo` offers no longer held (B3, F1); the orchestrator accepts keeping "le tengo reservado" as held.
  Re-review 4 dispatched. FD-160 merged into `integ/fix-live` (2f3ebce) in parallel: test-file conflicts only; I1
  conversion done; affected areas 762 passed. Full gate started.
- 2026-11-18 22:00 · Full gate on `integ/fix-live` `2f3ebce`: typecheck 0, build 0, web 1069/1069, flows 16/20
  (`.agents/FIX-LIVE/integ-gate.log`, `gate-test.out`; server totals cut short by pnpm's first failure). The 4
  failures follow from FD-162: demo 1's emergency books in the same turn (refused `expired`); Play the night's
  recall-yes patient gets times offered and never picks, so the night books one fewer, and a thread stays open.
  Ruling: keep FD-162's rule; the night's fictional patients pick from an offer and the e2e scripts offer first
  (FD-165). This affects the live Play the night too.
- 2026-11-18 22:01 · FD-160 re-review 4 APPROVED `cceb0e7` (`.agents/FD-160/rereview-4.md`; 42 ordinary replies with
  0 false blocks; done verbs 17/17; plants 2/2). Ruling on F1: turn off the Spanish dated held line ("Le tenemos el
  martes a las 9. ¿Le sirve?" is an ordinary offer, and a block hands off); fix 5. F2 (older over-blocks: "Once
  you're set up…", "If we have you on Tuesday at 9, would that work?") → follow-up. The reviewer's one `cd` was
  denied by the harness; it read the commit through git instead, no retry.
- 2026-11-18 22:08 · FD-160 closed: fix 5 `f9eff87` turns off the Spanish dated held line; re-review 4's ready test
  is committed verbatim (checked); three tests that pinned that line as a claim were adjusted. Merged into
  `integ/fix-live` (`4547a81`, no conflicts); assistant + playground 419 passed.
- 2026-11-18 22:20 · FD-165 done (`75c16f5`: the night script lets a recall or VA patient pick again from each new
  offer until booked, up to 4 times; `ae77846`: in the e2e, demo 2's model offers every time it found and never books
  itself, and demo 1's emergency offers, gets a yes, then books; no app code). Its worktree gate: server 3395, web
  1069, flows 20/20. Merged into `integ/fix-live` (`fb5991a`); the full gate has started, with the reviewer in
  parallel.
