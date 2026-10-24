---
status: active
phase: M1 · Parallel build
next: LD-3, LD-2, LD-1, LD-4 · dispatch
tests: server 128/128 · smoke 1/1 · web 13/13 (2026-10-24, full gate after LD-9)
hosting: dokploy:prima/lead-desk
live: https://prima.qualibot.pro
updated: 2026-10-24 17:58 +04
---

# Lead Desk — HANDOFF

Spec: `docs/spec.md` (verbatim). Plan + task contracts: `docs/plan.md`. Orchestrator: Opus 5.5, high effort.

## Current state
LD-0 merged on main: full gate green (typecheck, server 52/52, smoke 1/1, web 6/6, builds). Built server boots, serves the SPA, every API route answers 501.

## Tasks

| ID | Task | Status | Started | Finished |
|---|---|---|---|---|
| LD-0 | Foundation | done | 2026-10-24 17:30 | 2026-10-24 17:47 |
| LD-1 | WhatsApp sessions, QR API, business number | fix | 2026-10-24 17:42 | |
| LD-2 | Auth and sessions | fix | 2026-10-24 17:42 | |
| LD-3 | LLM, MCP, Bitrix clients, settings API | done | 2026-10-24 17:42 | 2026-10-24 17:54 |
| LD-4 | Web: login, leads list, lead detail | done | 2026-10-24 17:42 | 2026-10-24 17:48 |
| LD-5 | Web: agents, playbooks, settings, My WhatsApp, My leads | active | 2026-10-24 18:10 | |
| LD-6 | AI engine and playbooks API | done | 2026-10-24 17:55 | 2026-10-24 18:09 |
| LD-7 | Agents and leads API | todo | | |
| LD-8 | Portal webhooks | review | 2026-10-24 17:59 | |
| LD-9 | Handover | done | 2026-10-24 17:50 | 2026-10-24 17:57 |
| LD-13 | Reports | todo | | |
| LD-14 | Agent WhatsApp observer | todo | | |
| LD-10 | Wire-up and smoke test | todo | | |
| LD-12 | Final review | todo | | |
| LD-11 | Deploy, README | todo | | |

## In flight
Base for all: main @ 0012ffc. Each agent works in its own Agent-tool worktree on branch `ld-N`; progress and report at `.agents/LD-N/progress.md` and `.agents/LD-N/report.md` (main repo path).
- LD-2 · review: CHANGES REQUIRED (test gap only; 41 plants, 38 caught) → fix round 1 in flight on ld-2 (same implementer, worktree .claude/worktrees/agent-a0166861b36c61d21)
- LD-1 · review: CHANGES REQUIRED (2 vacuous guard tests; 43 plants, 39 caught) → fix round 1 in flight on ld-1 (same implementer; also adapter read-only test, media-only no AI turn, no polite request while AI can't reply, admin fromMe no AI turn)
- LD-5 · implementer (sonnet, medium) · branch ld-5 · base main after seed commit
- LD-8 · implementation done (2 commits on ld-8, 62 tests + 2 skipped parser suites) · REVIEW in flight: reviewer (opus), report → .agents/LD-8/review.md

## Needs you
- [ ] 2026-10-24 · `web/public/logo.png` and `web/public/crest.png` (the UI falls back to a "P" monogram until they exist)
- [ ] 2026-10-24 · Real Bayut and Property Finder webhook samples in `server/fixtures/{bayut,propertyfinder}/*.json` (until then the endpoints store the payload in `portal_inbox`, return 202 and log top-level keys)
- [ ] 2026-10-24 · Credentials for `.env`: ADMIN_*, WA_BUSINESS_NUMBER, SESSION_SECRET, OPENAI/DEEPINFRA keys, MCP_SERVERS, BITRIX_WEBHOOK_URL + BITRIX_QUALIFIED_STATUS_ID, BAYUT/PF webhook secrets
- [ ] 2026-10-24 · Captured Bitrix responses (crm.duplicate.findbycomm, crm.lead.add) to replace the minimal bodies the Bitrix tests use

## Follow-ups
- LD-6: the final no-tools call after 5 tool rounds carries tool history without `tools` — verify against OpenAI/DeepInfra in the smoke/manual test.
- LD-1 review minors: our message ids are 'LD'+20 hex (not Baileys' format — check on a real phone or use Baileys' generator); 'composing' sent without 'available' (typing may not show); isOnWhatsApp lookups bypass the send queue; leftover waiting_qr/linked rows of skipped owners count toward the 25 cap; link() starts a socket before 404 for a deleted agent.
- LD-2 review: anyone who knows an agent's number can void their PIN with 15 wrong attempts (~30 min); consider alerting the admin when a PIN is voided. issuePin sends to inactive agents; concurrent issuePin sends two PINs (last wins).
- LD-1 manual test with a real phone: QR rotation + 515 reopen, linked_number + mismatch, upsert normalisation (text, captions, media, LID→phone, append), own-send echo not pausing, onWhatsApp on unregistered number, typing visible, restoreAll after restart, unlink removes device, phone logout → Relink, agent session never sends.
- LD-1: offline 'append' messages replay into the AI without a staleness cut-off.
- LD-9: re-assigning a handed_over lead resends both messages (allowed); lead-send failures other than not_on_whatsapp are only logged.
- LD-3: Bitrix response shapes (findbycomm, lead.add) assumed — replace with captures; SOURCE_ID mapping needs the admin's Bitrix source list; MCP tool names are not checked against OpenAI's name pattern; no periodic MCP ping.
- LD-4: lead screens not yet exercised against the real API (check after LD-7 merges).

## Decisions
- 2026-10-24 · `portal_inbox` table beyond spec §3: holds portal payloads we cannot parse yet (a lead needs a phone).
- 2026-10-24 · After a handover the AI is paused "forever" (`ai_paused_until = 9999-12-31`); Resume AI clears it. One rule decides whether the AI may reply: status not personal/won/lost and not paused.
- 2026-10-24 · A number whose newest lead is `personal` keeps its messages on that lead and never reaches the AI (otherwise a new lead would be re-classified).
- 2026-10-24 · Bitrix Retry on a handed_over lead re-runs onQualified (LD-3 addition, kept: otherwise a failed handover update can never be retried).
- 2026-10-24 · Send new PIN deletes the agent's sessions (signs them out everywhere) so the admin can cut off a leaked PIN; deactivating an agent (LD-7) also deletes their sessions.
- 2026-10-24 · No sitemap/robots: the web rules' sitemap requirement targets marketing sites; this is a private signed-in app.
- 2026-10-24 · No router dependency: the web shell has a ~60-line history router (spec lists no router).

## Next steps
1. Dispatch LD-3, LD-2, LD-1, LD-4 (4 at once), recording each under In flight first.
2. On each finish: read `.agents/LD-N/report.md`, review LD-1/LD-2 (Opus reviewer), merge `ld-N` with the report in the body, quick gate.
3. After LD-3 merges dispatch LD-6; after LD-1 merges dispatch LD-14; then LD-7, LD-9, LD-8, LD-5, LD-13 as slots free.
