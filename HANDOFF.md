---
status: active
phase: FD · M3a, the Demo 1 path (inbox web, the assistant engine)
next: FD-30 review phase 2b ‖ FD-32, FD-34 implement (from d4b8104) → FD-30 merge, full gate 17 → FD-32/34 reviews, merges → FD-31 ‖ FD-33
tests: main · full gate 16 at cb973fc · server 1184 passed | 3 todo · web 146/146 · smoke 2/2 (2026-11-11 05:10)
updated: 2026-11-11 07:15 +04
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

**On the coding server since 2026-11-11 00:42** (`/home/coder/projects/medical-revops-dental`).
- The Mac copy stays as it was; /movetomac brings work back.
- `.agents/` and `brand-kit/` arrived by hand.
- This clone has only `origin`, no `prima` remote.
- Briefs written before 00:42 name Mac paths; the PM's charter maps them.

In flight. Each task works in `.claude/worktrees/fd-<n>` on `task/fd-<n>`; its briefs and logs are in
`.agents/FD-<n>/`. Each stage writes `<stage>-progress.md` and `<stage>-report.md`, and its hand-back is saved to
`<stage>-handback.md`; the implement stage drops the prefix.
- **Main is green: full gate 16 passed at 05:10** on `cb973fc`, FD-106's merge (see Merged).
  - An alone run for the load exception is one run under the lock, with `--reporter=verbose` and `uptime` before and
    after. Its result stands.
- **FD-30** (SEC, the Demo 1 path): worktree `fd-30` on `task/fd-30`; brief `brief.md`, checklist `tests.md`.
  - **History:** implement 1 and 2, review phases 1 and 2a, and consult 9 are in `docs/handoff-archive.md`, under
    "Moved 2026-11-11 06:39".
  - **Fix 1** (`ade1caa8393be8a61`, 255K tokens) handed back DONE at 06:10 (`fix1-handback.md`).
    - Eight commits to `d4b8104`: Q5 landed, F1–F6 fixed, nine plants (374 plants, all clean).
    - Gate exit 0: server 1262 passed | 3 todo, smoke 2/2, web 147/147.
    - One deviation: a stale staff link's verified-only action answers `needs_dob`, the existing `refusal()` code,
      not `not_allowed`. It still does not run.
  - **In flight:**
    - **Review phase 2b,** the reviewer by SendMessage at 06:12, at `d4b8104`.
      - Its verdict is also re-review 1. Hand-back → `review.md`.
      - CHANGES REQUIRED → fix 2, FD-30's last SEC round. A failed re-review 2 goes to the consultant (user away).
    - **PM consult 10** (`ae846bd7e24063b11`), dispatched 06:12: the FD-31, FD-32 and FD-34 briefs, against
      `d4b8104`. Hand-back → `.agents/PM/consult-10.md`.
  - **On 2b APPROVED:** squash-merge FD-30, run the quick gate, then full gate 17 (a SEC merge). Then consult 10's
    dispatches.
- **FD-32** (std, staff callbacks) and **FD-34** (std, the Playground).
  - PM consult 10 (06:36, `consult-10.md`) starts both now, beside 2b, on branches made from `task/fd-30` at `d4b8104`.
    Neither merges before FD-30.
  - **FD-32:** implementer (`a83afffa2f9415ec0`, 304K tokens) handed back BLOCKED at 07:13 (`handback.md`).
    - Four commits to `537c3d0`. Its gate fails only on `db/migrations.test.ts`'s 015 test: L238 applies every later
      migration, so 017's new tables break the comparison.
    - Q1 proposes L238 → `migrate(db, upTo('016'))`. FD-34 committed exactly that as `890987d`, outside its list.
    - PM consult 11 (dispatched 07:15) rules on it → `.agents/PM/consult-11.md`.
  - **FD-34:** implementer, opus, high (`a6699a1328e6303d0`), dispatched 06:39.
    - Worktree `fd-34` on `task/fd-34`; brief `.agents/FD-34/brief.md`.
    - The same files under `.agents/FD-34/`, and screenshots in `screens/`.
  - Each implementer reads the plan from the main checkout. The briefs' line numbers are main's, and the branch
    predates consults 9 and 10.
  - **Then:** each review (reviewer, opus, high; `review-brief.md`) may run before FD-30's merge. After that merge,
    merge main in, and apply consult 10's diff-stat rule (§ 1).
  - FD-31 follows FD-32's merge (both edit `services.ts`), with FD-33 beside it. PM consult 11 at FD-32's approval.
  - Consult 10 also: FD-36 case 3 expects FD-32's callback offer (§11.1); FD-44 waits on FD-109; a fix 2 for FD-30
    leaves its seams and `services.ts` alone.
- PM consults 1–10: `.agents/PM/consult-{1..10}.md`. Each consult is a fresh PM.
  - Plan amendments: `c451757`, `fa505f6`, `7c2b133`, `5bc2919`, `5997e1e`, `48a1c50`, `a867712`, `cf1917b`,
    `b477688` and `08bbb9c`.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

A fresh PM rules on each of these, reading the charter, `state.md`, `decisions.md` and the last consult file:
- an agent's question, or a hand-back that is not clean;
- a red gate;
- a queue with fewer than 3 ready dispatches;
- a milestone gate;
- every 4 merges.

- **Merged.** The Tasks table marks each merged task done, and each merge commit's body has its report and quick gate.
  The list up to FD-99 is archived ("Moved 2026-11-11 01:46").
  - 2026-11-11: FD-25 `a70ac70`, FD-98 `566bc91`, FD-101 `03b2a7d`, FD-107 `10e2008`, FD-26 `25ffd2c`, FD-108
    `8df70a5` and FD-106 `cb973fc` (05:06).
  - Last full gate: 16, on `cb973fc`, green at 05:10 (`.agents/full-gate-16.log`): server 1184 passed | 3 todo, web
    146/146, smoke 2/2, with no timeout. Gate 15 (`03b2a7d`, 02:40) was green too.
  - Merges since gate 16: none.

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
   each contract's file map against main first. In build: FD-30 review phase 2b, FD-32 and FD-34 (3 of 3 slots).
   Ready next, in order:
   - On 2b APPROVED: FD-30's merge, then full gate 17.
   - FD-32's and FD-34's reviews as each hands back. Their merges come after FD-30's.
   - Then FD-31 (after FD-32) beside FD-33; PM consult 11 at FD-32's approval. Then the rest by their dependencies.
     FD-89 runs last.
5. Contracts in the plan: FD-1–FD-88 and FD-90–FD-107 (M7 added 22:58, `acaab2e`; M5 22:05, `7b5f2da`; M6 21:0x,
   `1145fce`); FD-89's is written at its dispatch. Dispatch orders for M3b, M4a, M4b, M5 and M6 are in the plan's
   notes; M7's is its contract order, never FD-83, FD-85 and FD-87 at once. Before FD-78: only `generate.test.ts`
   L284 and L607 pin a generated `booked_by: 'staff'` (checked 22:58; other tests set it as input).
   - The next SEC review brief that runs `plants/connectors.plants.json` runs `routes-forget-reload` too: retargeted
     on main (`c0d1c04`) and in FD-92 (`264627c`), not yet seen caught. FD-92's review runs it.
   - Briefs tell each agent to keep scratch files in `.agents/FD-N/`, never the shared scratchpad.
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
| FD-30 | Assistant engine: identify, scenarios, policies, completion check, guards, trace | review | 2026-11-11 02:43 | |
| FD-31 | Waitlist and cancellation fill | todo | | |
| FD-32 | Staff callbacks | active | 2026-11-11 06:39 | |
| FD-33 | Atlantic install seed: assistant, scenarios and policies, guardrails, teams, promises, callback hours | todo | | |
| FD-34 | Playground with step trace | active | 2026-11-11 06:39 | |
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
- 2026-11-11 · Two follow-ups from PM consult 2:
  - FD-26 copies the WhatsApp-available rule from the channel registry's `whatsappReady`. Unify it in a public
    registry method, updating FD-98's export tripwire and FD-106's member list on purpose (FD-83 or FD-89).
  - The kind-B timing bounds are not yet measured on this server. The next task that edits one of those files
    measures its bound, if it fails.
- 2026-11-11 · FD-101 review minor, for the deploy (FD-88). On a database that has already finished a full sync,
  rows stored before FD-101 keep their phone's old spelling until the next nightly full sync, or longer if that sync
  fails. In that window a staff link set to `verified` stays verified.
  - Deploy step: after deploying FD-101, run an admin full sync (`POST /api/crm/sync`, kind `full`).
  - Before a real Dentrix install, re-check existing `verified` staff links. The mock's phones are already
    canonical, so this install is unaffected.
- 2026-11-11 · FD-26's questions (PM consult 4):
  - FD-89: link search results show no date of birth (contract L69); the confirm fetches it (Q2).
  - FD-54: `ops_type` and a created time for operations items (Q3).
- 2026-11-11 · FD-26's review minors and observations (PM consult 5):
  - FD-89: m3, the start route's three writes are not one transaction; patient search terms in URLs (`?q=`).
  - FD-88: the proxy's access log drops query strings.
  - FD-54: m5, the "Created" format in OpsDetails.
  - FD-58: the web's clock follows the demo clock (the snooze presets).
  - Accepted: m2 (contract L63 amended) and m4.
  - Watch: "a payer outage clears…" (5.2 s alone), "about 8%…" (4.6 s) and "a full sync drops…" (~6 s).
- 2026-11-11 · FD-108's review minors. They go to the next task that edits `server/src/mocks/eligibility/`, else FD-89:
  - No test pins the seed term of the eligibility mock's `hash`. The review's plant 4 is missed at HEAD, and at the
    base it only timed out. Plans also differ by seed through the dataset's insurance.
  - The nested `beforeAll` takes every entry of `running` and `clients` (`splice(0)`). Both are empty there today.
- 2026-11-11 · FD-106's re-review N2 (nit). `gone` is judged on the merged members, so an unrelated `interface
  ChannelRegistry` elsewhere could hide a deleted registry member.
  - It is for FD-64, the next task that edits `gate/scan.test.ts`.
  - N1 was accepted under m1 (PM consult 9), and its comment fix is in FD-64's contract (amendment D).
- Older open follow-ups for FD-89 and later tasks are in `docs/handoff-archive.md` (see Decisions).

## Needs you
- [ ] 2026-11-10 · Hosting and a domain for the demo (recommended: a new Dokploy project with two services, app and
  mocks). Not needed until the first deploy.
- [ ] 2026-11-10 · An LLM key for the live Demo 1 run (FD-36's manual step): DeepInfra, which the plan uses until FD-83
  (`LLM_PROVIDER=deepinfra`, `LLM_MODEL=google/gemini-3.1-flash-lite`).
  - This Linux server has no clipboard (`pbpaste`), so the PM recommends one of two routes (consult 1). Either you add
    `DEEPINFRA_API_KEY=…` to `/home/coder/projects/medical-revops-dental/.env` yourself, or you leave it in a file
    that I move into `.env` without printing it.
  - It never goes into a committed file.
  - All tests use a scripted model, so the build does not wait on it.

## Decisions
- Moved to `docs/handoff-archive.md`, newest first, each under a "Moved <time>" heading (`grep -n '^## Moved'`).
  These items there are still open:
  - the FD-25 access consultant's owner-writes-patients follow-up (23:58), for FD-89;
  - FD-97's re-review N1 (22:08): the next task that edits `web/src/brand.test.ts`, else FD-89;
  - FD-29's N2 and item 9 (22:05), and FD-24's m2 and m4 (21:4x): FD-89 reads them;
  - FD-16's send window still uses real time before any real mode (21:06);
  - FD-16's re-review D, for FD-44's dispatch (moved 2026-11-11 03:24).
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
