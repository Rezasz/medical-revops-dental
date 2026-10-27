---
status: active
phase: M2 · Deploy
next: LD-11 · phone test (link business WhatsApp, agent PIN, test lead)
tests: server 763/763 (+2 skipped parser suites) · web 104/104 · smoke 2/2 (2026-10-27, full gate before pushing LD-27)
hosting: dokploy:prima/lead-desk
live: https://prima.qualibot.pro
updated: 2026-10-27 19:48 +04
---

# Lead Desk — HANDOFF

Spec: `docs/spec.md` (verbatim). Plan + task contracts: `docs/plan.md`. Orchestrator: Opus 5.5, high effort.

## Current state
Merged on main: LD-0…LD-9 except LD-10's remaining parts, plus LD-13. Full gate after LD-7 green (server 493 + 2 skipped, web 30, smoke 1); a QR-test timing flake it exposed is fixed (waitFor). LD-13 merged after it (quick gate green, 1 merge since the full gate). Real services wired in main.ts.
Since then LD-10…LD-26 shipped and are live (see Tasks and In flight). Last code commit: 56dc71d `feat: demo leads about the real inventory, kept away from whatsapp, bitrix and reports` (pushed, deployed).

## Tasks

| ID | Task | Status | Started | Finished |
|---|---|---|---|---|
| LD-0 | Foundation | done | 2026-10-24 17:30 | 2026-10-24 17:47 |
| LD-1 | WhatsApp sessions, QR API, business number | done | 2026-10-24 17:42 | 2026-10-24 18:11 |
| LD-2 | Auth and sessions | done | 2026-10-24 17:42 | 2026-10-24 18:11 |
| LD-3 | LLM, MCP, Bitrix clients, settings API | done | 2026-10-24 17:42 | 2026-10-24 17:54 |
| LD-4 | Web: login, leads list, lead detail | done | 2026-10-24 17:42 | 2026-10-24 17:48 |
| LD-5 | Web: agents, playbooks, settings, My WhatsApp, My leads | done | 2026-10-24 18:10 | 2026-10-24 18:15 |
| LD-6 | AI engine and playbooks API | done | 2026-10-24 17:55 | 2026-10-24 18:09 |
| LD-7 | Agents and leads API | done | 2026-10-24 18:12 | 2026-10-24 18:24 |
| LD-8 | Portal webhooks | done | 2026-10-24 17:59 | 2026-10-24 18:14 |
| LD-9 | Handover | done | 2026-10-24 17:50 | 2026-10-24 17:57 |
| LD-13 | Reports | done | 2026-10-24 18:14 | 2026-10-24 18:27 |
| LD-14 | Agent WhatsApp observer | done | 2026-10-24 18:12 | 2026-10-24 18:40 |
| LD-15 | Web design pass to the training guide | done | 2026-10-24 18:24 | 2026-10-24 18:52 |
| LD-10 | Wire-up and smoke test | done | 2026-10-24 18:17 | 2026-10-24 18:55 |
| LD-12 | Final review | done | 2026-10-24 18:56 | 2026-10-24 19:10 |
| LD-11 | Deploy, README | active | 2026-10-24 18:58 | |
| LD-22 | Admin adds lead types (playbooks) | done | 2026-10-25 05:17 | 2026-10-25 05:35 |
| LD-23 | Inventory list with filters | done | 2026-10-25 16:05 | 2026-10-25 16:17 |
| LD-24 | Listing detail: photos, brochures, full facts | done | 2026-10-25 17:49 | 2026-10-25 18:13 |
| LD-25 | ADMIN_MOBILE takes any number (any format; unknown numbers kept as + and digits). LIVE 2026-10-25 20:46 (pushed da48878..e517a90; deploy 0vfnlQr7RgmsllxCkYMWU done in 33 s) | done | 2026-10-25 20:42 | 2026-10-25 20:44 |
| LD-26 | Demo leads about the real inventory (migration 004, guards, Settings card). LIVE 2026-10-25 21:22 (pushed e517a90..56dc71d; deploy OPG7tPn3ZxVfazwKEmtTS done in 34 s) | done | 2026-10-25 21:05 | 2026-10-25 21:20 |
| LD-27 | Playbook flow diagram (BPMN-style, read-only, from the draft). Pushed 2026-10-27 19:47 (c4fd457..20be3c1); waiting for the Dokploy deploy | done | 2026-10-27 19:08 | 2026-10-27 19:17 |
| LD-21 | App switches to a new version by itself | done | 2026-10-25 05:00 | 2026-10-25 05:06 |
| LD-19 | Push notifications + app-icon badge | done | 2026-10-25 03:26 | 2026-10-25 03:46 |
| LD-20 | Voice notes transcribed for the AI | done | 2026-10-25 03:46 | 2026-10-25 03:55 |
| LD-18 | AI reliability fixes (areas, save only what was said, round-cap reply) | done | 2026-10-25 02:29 | 2026-10-25 02:32 |
| LD-17 | Desktop layout for the admin | done | 2026-10-25 00:17 | 2026-10-25 00:36 |
| LD-16 | Admin playground (AI chat + MCP tool runner) | done | 2026-10-25 00:09 | 2026-10-25 00:16 |

## In flight
- LD-27 · pushed 2026-10-27 19:47 (c4fd457..20be3c1); this session has no Dokploy access, so the user starts the deploy. Live check: assets index-BPT832OK.js / index-CWjS-Xp0.css replace index-guhZ6wWZ.js / index-eBzpy0dS.css. Done 19:17. Playbooks → Editor | Flow: SVG drawn by flow.ts (pure layout, 11 unit tests) + FlowDiagram.tsx, no new dependency. Gate: web build OK, web 104/104. Plant (optional counted as required) failed 3 tests, reverted. Seen as PNG (react-dom/server → resvg in the scratchpad, fallback font): offplan 6 fields and 0 fields, no overlaps. Unverified: in a real browser at 428 px and desktop (no browser on this machine).
- LD-26 · LIVE 2026-10-25 21:22 (pushed e517a90..56dc71d; deploy OPG7tPn3ZxVfazwKEmtTS done in 34 s). Checked: /api/demo-leads 401 signed out; health 200; live assets = local build (index-guhZ6wWZ.js, index-eBzpy0dS.css); log clean (migration 004 applied, inventory MCP 6 tools, WhatsApp linked). Unchecked: Add 20 against the live inventory (needs a signed-in admin) — handed to the user.
- LD-25 · LIVE 2026-10-25 20:46. ADMIN_MOBILE accepts any number; the value itself is still the user's to set in Dokploy (Needs you).
- LD-24 · LIVE 2026-10-25 19:09 (pushed 6e9a240..da48878; deploy o2UefwlgYpWAcxxcVV_lJ done in 33 s). Checked: /api/inventory/<uuid> 401 signed out (404 before); /inventory/<uuid> deep link 200; live assets = local build (index-DHRUaONY.js, index-eBzpy0dS.css); log clean, inventory MCP 6 tools. Unchecked: a signed-in look at a real listing (photos from the inventory server) — handed to the user. Done 18:13. Listing detail /inventory/:id over get_listing: photos (signed, 1 h) + full-screen viewer, brochures, videos, details, payment plan, description (HTML → text), amenities, map, Call/WhatsApp agent; Back keeps the list. Gate: server 723 (+2 skipped), web 93, smoke 2. Plants 11/11 (leak plant first missed → 502 test now checks an internal address stays out). Local Chrome 17/17 at 428 px + desktop against a stand-in serving the captured fixtures (scratchpad mobile/ld24-flow.cjs, shots mobile/ld24/). Unverified: real production photos through the page (needs the deploy). Prod has no brochures yet: listing_links has no writer (filled by hand).
- LD-23 · LIVE 2026-10-25 16:20 (pushed 96d9e57..9dc49d0; deploy 5_BXPD492UOdumvrCDizw done in 33 s). Checked: /api/inventory and /api/inventory/options 401 signed out (404 before); /inventory deep link 200; live assets = local build (index-7NmkZD92.js, index-BIEnGkEu.css); log clean, inventory MCP 6 tools. Unchecked: a signed-in look at the live list against the real inventory server (I don't sign in on the live site) — handed to the user.
- LD-23 · done 2026-10-25 16:17, live 16:20. Inventory tab for admin and agents over the inventory MCP's search_listings + market_summary (no LLM). Gate: server 713 (+2 skipped), web 86, smoke 2. Plants 9/9 (one first missed → added price_max=-5 and area_max=1e3 cases). Local Chrome 11/11 at 428 px against a stand-in MCP serving the captured fixtures (scratchpad mobile/inventory-flow.cjs, shots mobile/ld23/). Live MCP_TOOLS must keep inventory__search_listings and inventory__market_summary (both in the 6-tool line).
- LD-21 + LD-22 · LIVE 2026-10-25 11:09 (pushed 43e63af..96d9e57; deploy nNayTnyKOX7zFA-Z8I4yT done in 32 s). Checked: migration 003 applied (server started, log clean, inventory MCP 6 tools); health 200; /api/categories and POST /api/playbooks 401 signed out (404 before); live assets = local build (index-D4mxXgxy.js, index-zYCjMuOG.css); live sw.js has skipWaiting + clientsClaim. 2026-10-25 14:45 the user confirmed on the live site: adding a type and testing it worked (and the phone relaunch for LD-21 done).
- LD-22 · done 2026-10-25 05:35, live 11:09. Migration 003 runs on deploy (rebuilds playbooks, drops the CHECK on leads.category; checked on a used test DB: 10 leads and 11 messages kept). Local Chrome flow 8/8: create, rename, agent chip, leads filter, Playground test chat, retire. The AI picking a new type is covered by an engine test with a fake model, not yet by the real model.
- LD-21 · done 2026-10-25 05:06, live 11:09. Root cause: generated sw.js ran skipWaiting only on a SKIP_WAITING message nobody sent, so new versions waited until every window closed. After deploying LD-21 the phone needs one last manual relaunch; later deploys apply on their own.
- LD-19 · done 2026-10-25 03:46, committed, not pushed. Verified locally end to end in Chrome: Turn on → real FCM subscription → Send a test → the service worker showed it. Not yet seen on an iPhone.
- LD-20 · done 2026-10-25 03:55, committed, not pushed. Local: Playground upload → server → OpenAI transcription endpoint reached (401 with the local placeholder key). Live check after deploy: Playground → Voice note with the DeepInfra key.
- LD-19 + LD-20 · LIVE 2026-10-25 04:25 (pushed 253e0c8..43e63af, deploy live in ~50 s). Checked: health 200; /push-sw.js served and imported by sw.js; /api/push/key, /api/badge, /api/playground/transcribe 401 signed out; /api/push/subscribe cross-site 403; live assets = local build (index-lO9uvoe-.js, index-DDf3dRXU.css); container log clean, inventory MCP 6 tools. Unchecked: live transcription with the DeepInfra key (Chrome extension not connected) and an iPhone notification — both handed to the user.
- LD-18 · LIVE 2026-10-25 02:35 (deploy dmYiW_wKTQp-S0RudOlKt at 253e0c8, done in 31 s). Live Test chat on Gemini Flash-Lite: two areas → two searches (Dubai Marina, JVC), 3.3 s; Persian lead → no invented payment method, it asked cash or mortgage instead, 3.5 s.
- 2026-10-25 01:49 · Production LLM: deepinfra / google/gemini-3.1-flash-lite (user's choice after the benchmark; live test chat 4.2 s, searched, saved area/bedrooms/name/budget). OpenAI has no credits, so openai models fail the settings check.
- LD-16 + LD-17 · LIVE 2026-10-25 02:04 (pushed 3fc1958..760e395, Dokploy deploy live ~40 s later): health 200; /playground and /leads/1 200; playground API signed out 401, cross-site 403; live CSS index-DeIswPSb.css = local build; log: inventory connected, 6 tools. Unchecked: a signed-in look at the desktop layout on the live site (Chrome didn't respond).
- LD-11 · orchestrator · LIVE at https://prima.qualibot.pro since 20:34 (deploys b9KPEFwZ0NF8y-w_UWLjH, dTaw219Cva670SWJmwra5 at 23766b1): health 200, SPA/manifest/deep link 200, http→https 301, Let's Encrypt to 2027-01-22, /api unauth 401, MCP inventory connected with 6 tools. Remaining for LD-11: the user's phone test (README → Manual test). repo Rezasz/prima-lead-desk (private) pushed at c561d65. Dokploy project `prima` (xtgm-CF9kmIRcoRTzok2O), compose `lead-desk` (ZX7Dart8J2EvaWZ8LtpfG, appName prima-lead-desk-jvqtbk), github provider Yg1aMXRdIPOy-CNbpgdVs, branch main, ./docker-compose.prod.yml, autoDeploy off (2026-10-27 21:04: the user chose to turn it on); loadServices(fetch) → [lead-desk]. Environment prefilled with non-secret values and blank secrets; waiting for the user to fill it. NEVER call compose-saveEnvironment again: reads come back redacted, so a save would wipe the user's secrets.
Each agent works in its own Agent-tool worktree on branch `ld-N`; progress and report at `.agents/LD-N/progress.md` and `.agents/LD-N/report.md` (main repo path).

## Needs you
- [ ] 2026-10-27 · Deploy LD-27: (answered 21:04: turn on Auto Deploy) enable Auto Deploy on lead-desk and click Deploy once for 20be3c1; then Playbooks → Flow on the phone and a laptop.
- [ ] 2026-10-25 · LD-26 is live: signed in, Settings → Leads → Demo leads → Add 20, then look through Leads (not checked live: I don't sign in there).
- [x] 2026-10-25 · (answered 21:02: live, marked demo → LD-26) 20 mock leads asking about real inventory: where? Live inserts sync to Bitrix, send the AI opening over WhatsApp and can never be deleted (lead_events append-only). (Recommended: a demo flag in live — no Bitrix, no WhatsApp, no push, out of Reports, removable; else a local demo copy.)
- [x] 2026-10-25 · (answered 20:27: 00971523669087 → +971523669087, valid UAE mobile) New ADMIN_MOBILE number.
- [ ] 2026-10-25 · In Dokploy → prima → lead-desk → Environment, set `ADMIN_MOBILE=+971523669087` (since LD-25 any format works, e.g. 00971523669087) and save (saving the env through MCP would wipe the secrets); then tell me and I redeploy and check the boot. LD-25 is live.
- [ ] 2026-10-25 · Signed in on https://prima.qualibot.pro/inventory, tap a listing: do the photos load and swipe, and do details, payment plan and agent buttons look right? (Not checked live: I don't sign in there.)
- [x] 2026-10-25 · (answered 17:49: "the inventory tab was ok"; next, listing detail with images and brochures → LD-24) Signed in on https://prima.qualibot.pro/inventory: does the list show the real listings (about 106), and does the Community dropdown list communities with counts? (Not checked live: I don't sign in there.)
- [ ] 2026-10-25 · On the iPhone Home Screen app: Settings → Notifications → Turn on → Send a test; Playground → Voice note → Record. (Confirms push on iOS and Whisper on DeepInfra live.)
- [x] 2026-10-25 · (answered 2026-10-25 01:48: switch to google/gemini-3.1-flash-lite) Live AI model after the DeepInfra benchmark (recommended: google/gemini-3.1-flash-lite; budget runner-up google/gemma-4-31B-it-turbo).
- [ ] 2026-10-25 · OpenAI has no credits: top up OpenAI, or stay on DeepInfra (recommended: stay on DeepInfra; choose between Qwen3-235B and DeepSeek-V4-Flash after a speed test)
- [x] 2026-10-24 · (fixed 20:37, redeploy dTaw219Cva670SWJmwra5 → log `tools:6`) Production MCP shows 7 tools (start_crawl visible to the AI): check the MCP_TOOLS line in Dokploy → Environment, then redeploy (recommended: paste the 6-tool line from chat)
- [x] 2026-10-24 · (answered: allowlist + agents) The unified inventory MCP exposes start_crawl (a write tool, opens a crawl run) and list_agents (agent contact details) to the lead-facing AI. Options: a token without the crawl scope, or an optional per-server `tools` allowlist in MCP_SERVERS (recommended: allowlist search_listings, get_listing, listing_history, market_summary, list_agencies)
- [x] 2026-10-24 · Create the private repo and push (the auto-mode permission check blocked it for the orchestrator): `gh repo create Rezasz/prima-lead-desk --private --source . --remote origin --push` (recommended: run it as `! …` in the session)
- [x] 2026-10-24 · `web/public/logo.png` and `web/public/crest.png` — taken from the training guide PDF (2026-10-24)
- [ ] 2026-10-24 · A high-resolution crest (≥ 512 px, ideally transparent PNG or SVG): the PWA icons are upscaled from the guide's 136 px crest and look soft
- [ ] 2026-10-24 · Real Bayut and Property Finder webhook samples in `server/fixtures/{bayut,propertyfinder}/*.json` (until then the endpoints store the payload in `portal_inbox`, return 202 and log top-level keys)
- [ ] 2026-10-24 · Credentials for `.env`: ADMIN_*, WA_BUSINESS_NUMBER, SESSION_SECRET, OPENAI/DEEPINFRA keys, MCP_SERVERS, BITRIX_WEBHOOK_URL + BITRIX_QUALIFIED_STATUS_ID, BAYUT/PF webhook secrets
- [ ] 2026-10-24 · Captured Bitrix responses (crm.duplicate.findbycomm, crm.lead.add) to replace the minimal bodies the Bitrix tests use

## Follow-ups
- LD-17: lead cards are clickable <section>s with no keyboard focus (from LD-4); a mouse is fine, but Tab can't reach them on desktop. On screens ≥ 1400 px the lead's Details/Actions cards could move into a third column. The leads split starts at 1100 px, the sidebar at 1024 px; between those, Leads is the single-column list.
- LD-16: the Test chat shows the provider's raw error; on a wrong OpenAI key that includes OpenAI's masked key fragment (first/last characters), admin-only. Consider mapping 401 to "the API key was refused".
- LD-12 review (APPROVE, plants 41/41): agents can move their own won/lost lead back to contacted/viewing (product question); ADMIN_MOBILE messaging the business number becomes a lead (add it to the ignore list); an agent can link a phone that isn't theirs (only warned) — consider not observing while numbers mismatch; loadOldestWaiting agent filter has no observable effect. Fixed now: cross-site POST guard, AI error logs name-only, compose NODE_ENV.
- LD-15: gold buttons use dark text (white on gold is 3.1:1); --muted/--teal/--orange darkened slightly for AA; login opens on the Admin tab (the guide shows Agent first — one-line change if wanted); LeadCard is shared from features/leads into my-leads.
- LD-14 review: contacted events from offline 'append' messages are stamped at processing time (handover→contacted grows by an outage); let changeLeadStatus take an event time later. insertMessage sets leads.updated_at from msg.timestamp, so a late old message moves it backwards — don't sort by updated_at. Lead chats on an agent phone under an unmapped LID are dropped (not stored).
- LD-7: lead list capped at 500 rows (no pagination); unlink throwing after deactivation commit → 500 (admin retries unlink); duplicate-WhatsApp pre-check redundant with the UNIQUE catch. Admin may use the status route (actor admin).
- LD-13: leaderboard stacks overlapping raw counts (per spec wording); admin AgentCard has no leads link (no agent filter in LeadListQuery); funnel is non-monotonic when a stage is skipped; phone-width layout of reports unchecked.
- LD-8 review minors: non-JSON (form-encoded) portal bodies get 415 before auth, so a form-encoded first delivery is lost (spec §5 says JSON only — revisit when real samples arrive); a send_failed retry could duplicate the opening if the real sender reports send_failed after WhatsApp accepted it (check in LD-10); webhook secrets have no minimum length (env.ts, hardening pass: min 24) and the routes have no rate limit.
- LD-6: the final no-tools call after 5 tool rounds carries tool history without `tools` — verify against OpenAI/DeepInfra in the smoke/manual test.
- LD-1 review minors: our message ids are 'LD'+20 hex (not Baileys' format — check on a real phone or use Baileys' generator); 'composing' sent without 'available' (typing may not show); isOnWhatsApp lookups bypass the send queue; leftover waiting_qr/linked rows of skipped owners count toward the 25 cap; link() starts a socket before 404 for a deleted agent.
- LD-2 review: anyone who knows an agent's number can void their PIN with 15 wrong attempts (~30 min); consider alerting the admin when a PIN is voided. issuePin sends to inactive agents; concurrent issuePin sends two PINs (last wins).
- LD-1 manual test with a real phone: QR rotation + 515 reopen, linked_number + mismatch, upsert normalisation (text, captions, media, LID→phone, append), own-send echo not pausing, onWhatsApp on unregistered number, typing visible, restoreAll after restart, unlink removes device, phone logout → Relink, agent session never sends.
- LD-1: offline 'append' messages replay into the AI without a staleness cut-off.
- LD-9: re-assigning a handed_over lead resends both messages (allowed); lead-send failures other than not_on_whatsapp are only logged.
- LD-3: Bitrix response shapes (findbycomm, lead.add) assumed — replace with captures; SOURCE_ID mapping needs the admin's Bitrix source list; MCP tool names are not checked against OpenAI's name pattern; no periodic MCP ping.
- LD-4/LD-5: web screens not yet exercised in a browser against the real API (check in LD-10 smoke / LD-12). LD-5: .detail-grid/.chip CSS duplicated per feature; MyWhatsApp does not retry a failed first load.

## Decisions
- 2026-10-24 · iPhone 12 Pro Max fit (user report 20:44): form fields at 16px (iOS zoomed into the 15px fields and stayed zoomed), lead composer flush with the tab bar (an 8px strip let the conversation show through), text-size-adjust 100%. Audited 11 screens at 428×926 in Chrome: all 428px wide, content rendered, no field under 16px, gap 0px (was 8px). Deployed 20:52 (3fc1958, new CSS live). Safe-area insets can't be emulated in Chrome: the user confirms on the phone.
- 2026-10-24 · 20:35 env block validated from the clipboard (server parseEnv OK, 18 values, names only printed). Its MCP_TOOLS had start_crawl; the user chose to remove it, done in the clipboard. Saving via the API was blocked by the permission check (reading the Dokploy key), and the MCP save would copy secrets into the transcript, so the user pastes into Dokploy → Environment.
- 2026-10-24 · User asked (20:18): AI answers only in the real-estate domain, and at most 20 AI replies per lead. Domain is a prompt rule (off-topic → one-line refusal, no handover; role kept against "rules changed" claims). The cap is code: at 20 AI messages (opening included) the next lead message gets no model call; AI paused forever, attention `ai_reply_limit`, one admin alert.
- 2026-10-24 · AI tools: allowlist search_listings, get_listing, listing_history, market_summary, list_agencies and list_agents; never start_crawl (user's answer, 20:01).
- 2026-10-24 · MCP: one unified server `inventory` (https://inventory-mcp.176-9-17-10.sslip.io/mcp, Bearer token held by the user) replaces the three. Tested 19:58: no token → 401; token → initialize 200, 7 tools; agency Prima 10842 with 106 active listings (offplan 55, sale 23, rent 28); the app's own MCP client (server/dist) connected and returned a 3,852-char search (cap 8,000). The user pastes the MCP_SERVERS line into Dokploy from the clipboard.
- 2026-10-24 · `portal_inbox` table beyond spec §3: holds portal payloads we cannot parse yet (a lead needs a phone).
- 2026-10-24 · After a handover the AI is paused "forever" (`ai_paused_until = 9999-12-31`); Resume AI clears it. One rule decides whether the AI may reply: status not personal/won/lost and not paused.
- 2026-10-24 · A number whose newest lead is `personal` keeps its messages on that lead and never reaches the AI (otherwise a new lead would be re-classified).
- 2026-10-24 · Bitrix Retry on a handed_over lead re-runs onQualified (LD-3 addition, kept: otherwise a failed handover update can never be retried).
- 2026-10-24 · Send new PIN deletes the agent's sessions (signs them out everywhere) so the admin can cut off a leaked PIN; deactivating an agent (LD-7) also deletes their sessions.
- 2026-10-24 · No sitemap/robots: the web rules' sitemap requirement targets marketing sites; this is a private signed-in app.
- 2026-10-24 · Visual design follows the client's training guide (graphics only; spec stays authoritative): `docs/design.md`. LD-15 design pass added.
- 2026-10-24 · User said "go ahead" (18:38) to the plan to push and deploy when ready; the live app still needs the .env credentials.
- 2026-10-24 · BITRIX_QUALIFIED_STATUS_ID=PROCESSED ("Qualified, waiting for agent", ID read back from the portal by the user). Never CONVERTED: it means the lead became a deal, which Lead Desk does not create. Portal statuses: NEW New enquiry · IN_PROCESS AI qualifying · PROCESSED Qualified, waiting for agent · CONVERTED Sent to agent (success) · JUNK Not a lead · NO_REPLY No reply. The code sets only NEW (Bitrix default on add) and PROCESSED (on qualified).
- 2026-10-24 · No router dependency: the web shell has a ~60-line history router (spec lists no router).
- 2026-10-25 · Qwen3-235B-A22B-Instruct-2507 tested live through the Test chat (real inventory MCP, saved playbooks): refuses off-topic and injection; replies in EN/AR/RU/FA; slow: 15–60 s per turn, 33–34 s even alone, one 60 s timeout under 6 parallel chats; mistakes: put two areas in one community filter (Dubai Marina, JVC → 0 results), invented cash_or_mortgage=cash in Persian, saved no fields in Russian.
- 2026-10-25 · DeepInfra benchmark, 11 models, same 7 test-chat turns each, sequential, real playbooks + inventory MCP (one run each; latency varies with DeepInfra load: Qwen3-235B med 33 s in the first run, 9.5 s in the second). Best: gemini-3.1-flash-lite (med 2.8 s, max 5.6 s, fields saved correctly in EN/AR/RU/FA, nothing invented, qualified only when complete, refused off-topic + injection). Runner-up: gemma-4-31B-it-turbo (med 3.4 s, max 13.6 s, clean, but saved no fields for RU/FA). Qwen3-235B: med 9.5 s, ok, saved no FA fields. Out: Qwen3-Next-80B (invented listings without searching), Llama-3.3-70B (raw function syntax sent as text, invented listings, timeout), Mistral-Small-3.2 (English reply to Russian, saves nothing), DeepSeek-V4-Flash/-0731 (10 searches per turn, sends its own notes to the lead at the round cap: 'Let me present these to the lead'), DeepSeek-V3.2 (garbled RU/FA replies), Kimi-K2.6 (good but med 34 s, max 55 s, 8x price). Nemotron-3-Super: not tested, DeepInfra answered 429 model busy.

## Next steps

1. The user sets ADMIN_MOBILE in Dokploy and says so; I redeploy and check the boot. The user tries Settings → Leads → Demo leads → Add 20 signed in; an error → compose-readLogs for `inventory call failed`.
2. The user opens a listing signed in on the live site (Needs you). Photos not loading → the inventory server's PUBLIC_BASE_URL must be reachable from phones; "could not answer" → compose-readLogs for `inventory call failed`.
3. The user runs the iPhone checks (Needs you: notifications test, voice note).
4. LD-11 · phone test: link the business WhatsApp, agent PIN, a test lead (README → Manual test). Then mark LD-11 done.
5. Possible follow-ups, only on request: a way to add brochures (the inventory has no writer for listing_links); a copy-link button to send a listing to a lead.
