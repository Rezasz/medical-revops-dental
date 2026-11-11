---
status: active
phase: FD · M3a, the Demo 1 path (inbox web, the assistant engine)
next: FD-30 implement 2 ‖ review phase 1 → phase 2 (SEC); FD-106 re-review 1 (SEC) → merge, full gate; PM consult 9 (FD-31/32/34 briefs) at implement 2's hand-back
tests: main · full gate 15 at 03b2a7d · server 1176 passed | 3 todo · web 133/133 · smoke 2/2 (2026-11-11 02:40); since then, quick gates: FD-107, and FD-26 at 25ffd2c (web 146/146, 4 server files 48/48); FD-108 at 8df70a5 (typecheck, eligibility 8/8)
updated: 2026-11-11 04:42 +04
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
- **Main is green: full gate 15 passed at 02:40** on `03b2a7d`, FD-101's merge (see Merged).
  - An alone run for the load exception is one run under the lock, with `--reporter=verbose` and `uptime` before and
    after. Its result stands.
- **FD-30** (SEC, the Demo 1 path): worktree `fd-30` on `task/fd-30`, from `6a0387f`; brief `brief.md`, checklist
  `tests.md`.
  - The implementer (general-purpose, opus, xhigh; 344K tokens) handed back BLOCKED at 04:09 (`report.md`, with the
    orchestrator's check).
    - It made 16 commits, to `97f4fc8`.
    - Its gate is red on Q1–Q3, three fixes outside its file list.
  - PM consult 8 (04:28; `.agents/PM/consult-8.md`):
    - Gate rule 3 (FD-16's) changes: a person's or the system's reply is compared only with messages a person sent.
      - So these stay replies: the opt-out confirmation after a 911, a staff reply after a hand-off's holding message,
        and a draft approval after its acknowledgement (Q1 and Finding 1).
      - The spec agrees. §6.3: replies to a patient's own new message are not proactive.
      - The implementer's own fix was rejected: it fails `rules.test.ts:163`.
    - "Implement 2" takes Q2, Q3, Q5 (`runDry` on an unsaved subject) and Q4's web half. It is not a review fix
      round.
    - Finding 2 goes to FD-93, as item F30-2.
  - Main is merged into `task/fd-30` at 04:42 (FD-107, FD-26 and FD-108). Then, side by side:
    - implement 2: a fresh general-purpose, opus, high (dispatching; `implement2-brief.md`; hand-back →
      `implement2-report.md`; gate → `implement2-gate.log`);
    - review phase 1, read only: general-purpose, opus, xhigh (dispatching; `review-brief.md`). It writes
      `review-phase1.md` and creates the `fd30-plants` worktree.
  - At implement 2's hand-back:
    - PM consult 9 writes the FD-31, FD-32 and FD-34 briefs, and answers implement 2's questions.
    - The reviewer resumes for phase 2 by SendMessage: fill `{{FIX_HEAD}}`, and send the message in consult-8.md § 1.
    - If the reviewer is over ~400K tokens or the resume fails, a fresh general-purpose, opus, xhigh starts from
      `review-phase1.md`.
- **FD-106** (SEC): review CHANGES REQUIRED at 03:58 (`review-handback.md`; the full text in `review.md`).
  - PM consult 7 puts into fix 1 (round 1 of 2):
    - P1, the exact provider-module pin;
    - M1: `PROVIDER_FACTORY`'s forms are pinned alone, so the shipped plant is caught without editing
      `gate.plants.json`, which FD-30 edits;
    - m2: registry members are read in every source, with a plant;
    - doc fixes for m1 (accepted) and a nit.
  - Main is merged into `task/fd-106` as `9f7292c` at 04:13, before fix 1, because FD-26 changed code the scan reads.
    `scan.test.ts` there: 10/10.
  - Fix 1 (a fresh general-purpose, opus, high; agent `a48096f7eb8f19f65`, 140K tokens) was done at 04:24
    (`fix1-handback.md`; the full text in `fix1-report.md`).
    - Commits `a18b961`, `5692e9d`, `0be017c` and `af20918`: `scan.test.ts`, plus one appended plant.
    - Each red failed on its own assertion. Its gate exited 0: server 1183 passed | 3 todo, web 146/146.
  - Re-review 1: general-purpose, opus, high (agent `a81851fbee4b27e78`, dispatched 04:25; `rereview1-brief.md`;
    FIX_HEAD `af20918`; hand-back → `rereview1.md`).
    - Main moved in docs only, so there is no merge.
    - On approval: merge, then a full gate (a SEC merge).
- PM consults 1–8: `.agents/PM/consult-{1..8}.md`. Each consult is a fresh PM.
  - Plan amendments: `c451757`, `fa505f6`, `7c2b133`, `5bc2919`, `5997e1e`, `48a1c50` and `a867712`.
  - Consult 8's amendments are still to be written.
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
  - 2026-11-11: FD-25 `a70ac70` (01:29), FD-98 `566bc91` (02:03), FD-101 `03b2a7d` (02:37, a fix while main was red),
    FD-107 `10e2008` (02:57), FD-26 `25ffd2c` (03:44) and FD-108 `8df70a5` (04:41).
  - Since FD-108's merge, its two eligibility tests no longer take the load exception.
  - Last full gate: 15, on `03b2a7d`, green at 02:40 (`.agents/full-gate-15.log`): server 1176 passed | 3 todo, web
    133/133, smoke 2/2, with no timeout. Before it, gate 14 (`566bc91`) was red, and gate 13 was green by the load
    rule.
  - Merges since gate 15: FD-107, FD-26 and FD-108. The next full gate runs after FD-106's merge (a SEC merge).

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
   each contract's file map against main first. In build: FD-106 re-review 1, FD-30's implement 2.
   Ready next, in order:
   - FD-106's merge, then a full gate.
   - At implement 2's hand-back: PM consult 9 (the FD-31, FD-32 and FD-34 briefs), and the review's phase 2.
   - Then FD-31, FD-32 and FD-34 after FD-30. Then the rest by their dependencies. FD-89 runs last.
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
| FD-106 | Gate scan: FD-98's re-review minors | review | 2026-11-11 02:59 | |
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
| FD-30 | Assistant engine: identify, scenarios, policies, completion check, guards, trace | active | 2026-11-11 02:43 | |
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
