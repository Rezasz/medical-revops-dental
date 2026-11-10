---
status: active
phase: FD · M1 Practice system and channels → M2 Patients
next: full gate 13 and PM consult 1 on the coding server; then the PM's table (FD-98 fix 1, FD-25 fix 1, FD-101)
tests: main · server 1163 passed + 1 load timeout that passed alone | 3 todo · web 109/109 · smoke 2/2 (2026-11-10 23:43, quick gate at 0322cdd)
updated: 2026-11-11 00:42 +04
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
2026-11-10 07:00 — the user delegated decisions to an Opus xhigh consultant agent; the run is autonomous and
multi-agent. 06:58 the user asked for a progress article (graphs of work done and remaining, time estimates): it is
published at https://claude.ai/artifact/2CWwpzXf7LdZhBaTHt4bzW (Next steps 6). Design and plan are committed. Spec-phase reports: `.agents/FD-spec/` (consultant.md, builder-check.md,
reuse-map.md).

**Paused 23:45 on the Mac. Resumed 2026-11-11 00:42 on the coding server** (`/home/coder/projects/medical-revops-dental`).
- The Mac copy stays as it was; /movetomac brings work back.
- `.agents/` and `brand-kit/` arrived by hand. This clone has only `origin`, no `prima` remote; left as is.
- Briefs written before 00:42 name Mac paths; the PM's charter maps them.
- A project manager now decides each dispatch (Decisions, 00:37; charter `.agents/PM/charter.md`).

In flight (dispatched 01:03). Each task works in `.claude/worktrees/fd-<n>` on `task/fd-<n>`; its briefs and logs
are in `.agents/FD-<n>/`. Each stage writes `<stage>-progress.md` and `<stage>-report.md`, and its hand-back is saved
to `<stage>-handback.md`; the implement stage drops the prefix.
- **FD-98 re-review 1** (SEC): general-purpose, opus, high; agent `a37a868766b3d529d`, dispatched 01:18.
  - Fix 1 (general-purpose, opus, high) handed back clean at 01:18 (`fix1-handback.md`; full text in
    `fix1-report.md`).
    - HEAD `f6141c5`: 3 commits, only `scan.test.ts` and `gate.plants.json`, 3 new plants.
    - Gate exit 0: server 1162 passed | 3 todo, web 109/109, smoke 2/2.
  - Base `0a8370f`, fix base `ca2d31b`. Brief `rereview1-brief.md`; hand-back → `rereview1-handback.md`.
  - On approval: squash-merge, then a full gate (SEC). One fix round is left (fix 2).
- **FD-101 review** (SEC): general-purpose, opus, high; agent `ab8480645444ad84a`, dispatched 01:24. Its plant run takes ~30 min.
  - The implementer (general-purpose, opus, high; 196K tokens, 20 min) handed back at 01:23. The harness refused its
    report file, so the orchestrator saved the report as `report.md`.
    - HEAD `8e18870`: 3 commits, 6 files, 3 plants.
    - Gate exit 0: server 1172 passed | 3 todo, web 109/109, smoke 2/2.
    - The 4 split cases take 5.8–6.4 s each alone, against the 7.5 s bound.
    - It reshaped the carried FD-99 N1 test: as briefed, the test passed with the defect present. The review brief now
      says so.
  - Base `5a9cae9`. Brief `review-brief.md`; hand-back → `review-handback.md`.
  - On approval: squash-merge, then a full gate (SEC).
- **FD-26 implement** (std): implementer, model opus, high, by PM consult 2's call; agent `a00c1b76098f12022`, dispatched 01:44.
  - Worktree `fd-26` on `task/fd-26`, from `a70ac70`.
  - Brief `brief.md`. It takes FD-25's P15 and P8b.
  - Return it as text; the orchestrator saves `report.md`.
  - On a clean hand-back: review (reviewer, opus, high; `review-brief.md`, with `{{HEAD}}`).
- **PM consult 2** is done (`.agents/PM/consult-2.md`; 323K tokens, so the next consult is a fresh PM).
  - Rulings 1–11 cover the timing-assertion class and its load exception: a timing failure counts as load only when
    neither the test nor the measured source is in the diff, and the file passes alone. The orchestrator's gates use
    it too.
  - FD-30's first commit fixes the bounds.
  - FD-30's brief, review brief and re-extracted `contract.md` are ready. It is dispatched once FD-98 and FD-101 merge
    and the full gate after them is green:
    - run `git diff --stat 26f00ef <BASE_SHA>`, which should list only FD-98's and FD-101's files;
    - fill `{{BASE_SHA}}`, `{{MERGED_UP_TO}}`, and `{{PRE92_SHA}}` = `67c66e1`;
    - general-purpose, opus, xhigh, for implement and review.
- PM consult 1's decisions are in `.agents/PM/consult-1.md`: rulings 1–11. Its plan amendments are in `c451757`.
  Gate 13 is under Merged.
- **Every full suite takes the lock** `flock -w 2700 .agents/gate.lock` and runs one package at a time (PM ruling 10).
  The orchestrator's quick and full gates do too.

Next:
1. **As each agent returns**, save its hand-back.
   - A clean one goes straight to the next stage above. Fill in `{{FIX_BASE}}`, `{{FIX_HEAD}}` and `{{HEAD}}`.
   - Anything else goes to a fresh PM: the charter, `state.md`, `decisions.md` and the last consult file.
2. **Consult a fresh PM on:**
   - an agent's question;
   - a red gate;
   - a queue with fewer than 3 ready dispatches;
   - a milestone gate;
   - every 4 merges.

The Mac-session history of FD-25 and FD-98 is archived ("Moved 2026-11-11 01:03"); the findings are in each
`review.md`.
- Merged (merge notes: `docs/handoff-archive.md`, the merge commits and `.agents/FD-N/merge-gate.log`): FD-8, FD-1,
  FD-2, FD-4, FD-3, FD-7, FD-9, FD-91, FD-13 (`1227e0d`), FD-27 (`585437d`), FD-10 (`487c1dc`), FD-53 (`4e98d4e`), FD-17 (`009fe87`), FD-5 (`b8f14f6`), FD-11 (`816bf8d`), FD-6 (`b2d8763`), FD-14 (`5751261`), FD-90 (`2e8db19`), FD-23 (`2765ada`), FD-12 (`5220d85`), FD-28 (`d040e57`, then `33db86c` for its re-review's minor 1), FD-15 (`3c96983`), FD-18 (`aa26735`, then `1033d4b` for its re-review 2's minor 1), FD-19 (`04e8725`), FD-16 (`57cfd9e`), FD-95 (`b226aa6`), FD-20 (`238bd2e`, then `472c47e` for its re-review's minor B), FD-22
  (`288adf2`), FD-21 (`f760be9`), FD-96 (`a15c708`; its quick gate's 12 load timeouts passed on re-run), FD-97 (`10faa5e`), FD-24 (`d0f972d`), FD-29 (`9dfa57c`), FD-100
  (`3aa28a1`), FD-92 (`9e75deb`; quick gate server 1158 passed | 3 todo, web 109/109, smoke 2/2), then the growth
  nav section (`111724c`), FD-99 (`0322cdd`; quick gate web 109/109, smoke 2/2, server 1163 passed | 3 todo with one
  15 s timeout in the untouched `mocks/eligibility/module.test.ts`, which passed 7/7 alone).
  - FD-25 (`a70ac70`, 2026-11-11 01:29). Its quick gate under the lock: web 133/133, smoke 2/2.
  - Last full gate: 13, on `370b312` (after FD-99), green by the load rule at 00:46 (`.agents/full-gate-13.log`).
    Gates 11 and 12 are in `.agents/full-gate-1{1,2}.log`.
  - Merges since gate 13: FD-25.

Next steps:
1. As each agent returns: save its hand-back to the path above, then dispatch the next stage in the same worktree
   (std review `reviewer`; SEC review general-purpose opus high with plants). Fix rounds and re-reviews go to fresh
   agents; std tasks get 1 fix round, SEC tasks 2.
2. On approval: `git merge --squash` into main, one commit with the report in the body and `Task: FD-N` last; remove
   the worktree and branch; quick gate `pnpm -r typecheck && pnpm -r test` → `.agents/FD-N/merge-gate.log`.
3. Full gate in `.claude/worktrees/gate`, under the gate lock, after every SEC merge and every 3–4 merges (last: see
   Merged above).
4. Dispatch as dependencies merge, at most 3 build-running agents. Re-read each contract's file map against main
   first (FD-22 checked 17:34: the contract's `gate/send.ts` is `gate/gate.ts`; `auth/pins.ts` and `handover/index.ts`
   already call `sendToNumber`, settled in its brief). In build: none (paused; see Resume here). FD-25 and FD-98 wait for fix 1. Ready next, in order:
   - FD-101 (SEC, contract `6fda769`), ready now (FD-99 is in). Brief drafted 22:36 in `.agents/FD-101/brief.md` (fill
     `BASE_SHA`, `MERGED_UP_TO`; `contract.md` extracted; FD-99's N1 carried in 23:45): general-purpose opus high with its
     own worktree.
   - FD-30 (SEC, Demo 1 path) after FD-101 and FD-98 merge (FD-29, FD-92 and FD-100 are in). Brief drafted 21:3x in `.agents/FD-30/brief.md`, with
     `notes.md` (its three note entries). At dispatch: re-extract `contract.md` from the plan (it carries E1–E3, FD-24's
     approval race, `identify` before a draft's actions, and the shared-number staff link: `9ab486a`, `e830065`); fill `BASE_SHA`, `MERGED_UP_TO`, `PRE92_SHA` (the parent
     of FD-92's merge) and `CONTEXT_AT_DISPATCH` (its file map re-checked against main, as FD-92's brief did).
   - FD-26 after FD-25 merges (FD-100 is in). Brief drafted 23:17 in `.agents/FD-26/brief.md`,
     contract re-extracted 23:17 (with the access amendments). At dispatch fill `BASE_SHA`, `MERGED_UP_TO`,
     `FD25_CARRIED` (FD-25's review leftovers) and `CONTEXT_AT_DISPATCH`. It shares no file with FD-101.
   - FD-98 (fix 1 next) runs ahead of FD-30 (Decisions, 23:15). It shares `wa/inbound.ts` and
     `plants/gate.plants.json` with FD-30: never at once.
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

Environment on the coding server (checked 2026-11-11 00:42):
- Permissions are `defaultMode: auto`, with an hour's bash timeout.
- A fresh worktree installs offline in about 4 s, and better-sqlite3 loads.
- `/home/coder/projects` and `/home/coder` are separate volumes. Keep worktrees on the projects volume, where the pnpm
  store is.
- Full gates run in the detached `.claude/worktrees/gate`: `git -C <it> checkout --detach <commit>`, then install,
  build and test under the gate lock.
- The suite runs at about a third of the Mac's speed.
- This clone has no `.claude/worktrees/agent-*` folders. The Mac copy's Oct 24 folders point at Prima's repository.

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
| FD-98 | Gate scan: provider modules reach only the registry; FD-22 re-review minors | review | 2026-11-10 23:15 | |
| FD-99 | refreshPatient re-reads the visits the overview left out | done | 2026-11-10 22:19 | 2026-11-10 23:43 |
| FD-101 | The mirror stores each phone number in one form | active | 2026-11-11 01:03 | |
| FD-22 | WhatsApp into conversations; the assistant trigger; fictional-mode inbound drop | done | 2026-11-10 17:34 | 2026-11-10 18:31 |
| FD-23 | Reply-time promises in business minutes; teams and labels API | done | 2026-11-10 12:38 | 2026-11-10 13:19 |
| FD-24 | Inbox API | done | 2026-11-10 20:24 | 2026-11-10 21:26 |
| FD-100 | Inbox access rules: staff link tiers, break-glass read only | done | 2026-11-10 21:42 | 2026-11-10 22:30 |
| FD-25 | Inbox web: list and thread | done | 2026-11-10 23:13 | 2026-11-11 01:29 |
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

## Follow-ups
- FD-25 re-review 1 minors (2026-11-11 01:22). Both are wiring lines that no unit test pins:
  - P15: `web/src/features/inbox/Thread.tsx:51` calls `mergeEarlier` for "Load earlier";
  - P8b: `Composer.tsx:57` calls `refs.failed(err)`.

  FD-26 takes them (PM consult 2, ruling 5), through `withEarlier` and `sendOnce`.
- 2026-11-11 · Two follow-ups from PM consult 2:
  - FD-26 copies the WhatsApp-available rule from the channel registry's `whatsappReady`. Unify it in a public
    registry method, updating FD-98's export tripwire on purpose (FD-83 or FD-89).
  - The kind-B timing bounds are not yet measured on this server. The next task that edits one of those files
    measures its bound, if it fails.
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
- Moved to `docs/handoff-archive.md`, newest first ("Moved <time>"):
  - 2026-11-11 00:46: the Mac session's pause note and resume steps (done; step 4 now runs through the PM).
  - 2026-11-11 00:42: the two answered Needs-you items and the 23:48 move to GitHub and the coding server (done).
  - 23:58: the 21:34 FD-25 access consultant's calls (in the plan, `852c16e`; its owner-writes-patients follow-up
    is open for FD-89).
  - 23:16: the 22:08 FD-100 review calls, the 22:19 FD-30 amendment, the 22:34 FD-92 and FD-100 calls, and
    M7b's 22:47 and M7a's 22:58 answers (all in the plan: `9ab486a`, `e830065`, `6fda769`, `acaab2e`).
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
- 2026-11-10 23:15 · FD-98 before FD-30 (orchestrator's call). FD-98 waited for FD-30 only because they must never run at once
  (shared `wa/inbound.ts`, `plants/gate.plants.json`) and FD-92 then held its other files. FD-92 has merged and FD-30
  now waits behind FD-99 and FD-101, so FD-98 takes the free build slot; FD-30 starts once FD-98 has merged.
- 2026-11-11 00:37 · A project manager agent (the user's call, 00:36: "have an opus xhigh agent as the project manager
  and it can decide the effort level of all the other agents and keep the project on track and move toward goals").
  - An Opus xhigh PM decides what runs next, each agent's model and effort, and the rulings on findings and questions.
    It keeps the build on track against the spec's goals, and writes the briefs it orders.
  - This session carries out its decisions: a subagent can't wait on agents it starts.
  - Floors it can't lower: SEC work on opus at high or above, with up to 2 fix rounds; every task reviewed; gates never
    relaxed; at most 3 build-running agents.
  - Charter `.agents/PM/charter.md`. Its state and decision log are in `.agents/PM/`. The plan's Orchestration section
    says so (amended 00:42).
