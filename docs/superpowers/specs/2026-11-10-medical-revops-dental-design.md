# Medical RevOps for dental practices — design

**Code:** FD · **Date:** 2026-11-10 · **Status:** approved with changes by the consultant (06:04), standing in for
the user, who delegated decisions at 05:40 and is asleep. The binding changes are folded into the sections below and
summarised in §11 · **First install:** Atlantic Dental, one practice per install.

This document says what we build and why, what is decided, and what is left to the builder. Decisions are marked
**(user)**, **(my call)** or **(consultant)**. The implementation plan
(`docs/superpowers/plans/2026-11-10-medical-revops-dental.md`) is derived from it.

## 0. Inputs

| Input | What it gives us |
|---|---|
| `~/Downloads/Atlantic Dental AI Automation Roadmap (1).pdf` | The problem: Benita routes everything (20+ calls, 10+ texts, 10+ emails a day); 200 overdue hygiene patients; treatment follow-up every 3 months; 75% acceptance; 35% of AR over 30 days; manual eligibility, AHCCCS and VA authorizations, referrals; a hand-made morning huddle; Dr. Ashtiani wants fewer cleanings on his side. Principles: Dentrix is the single source of truth; humans handle exceptions, relationships, clinical decisions, cost and financing; the assistant never impersonates Benita. Its vendor stack (Retell, Twilio, NexHealth, Doctible, Make, Zapier) is **not** used **(user)**. |
| `~/Downloads/Dental-Practice-workflow-patterns.pdf` | The four patterns every workflow is built from: **1 Outreach cadence** (select patients → send next message → check exit → stop / wait and repeat / staff queue), **2 Inbound triage** (identify patient and intent → apply intent policy auto/draft/human → answer or act / draft for approval / route to staff → record the outcome), **3 Exception queue** (gather → completeness check → clear / ready for review / incomplete → track until closed), **4 Daily report** (schedule → query read-only → rank and summarize → deliver; no patient contact). Diagram language: light box = set per workflow, dark box = shared automated step, amber box = a person. |
| `~/Downloads/QualiBot for Dental Practices — Setup Guide (1).pdf` | Our earlier demo on a third-party inbox: one inbox for all channels, the assistant ("Brain") with name/job, documents, response guidelines, guardrails, scenarios written in plain English with `@actions`, 11 practice-system actions via an MCP connector, teams, labels, automations, reply-time promises (SLA), macros, website and SMS campaigns, live reports. |
| `~/Downloads/design_handoff_medical_revops 2/` | **The client's minimum (user):** 25 desktop screens (light and dark), tablet 834 px and phone 390 px layouts, native-mobile frames. Deliver its functionality and software features; the menu structure may differ; go further on workflow design, agent/AI playground setups and workflow diagrams. Screens: Today, Inbox, Calls, Contacts, Campaigns (SMS, Live chat, Paid ads, SEO·GEO·AEO·AIO), Content (Library, Calendar, Automations, Connected accounts), Website (Pages & editor, Booking & forms), Reputation (Reviews, Review requests, Platforms), Reports, AI (Scenarios, Knowledge, Guardrails, Playground), Setup, Help center, the ⌘K AI assistant panel; mobile: Today, Inbox, thread, record sheet, AI Assistant tab, Calls, call sheet, More, Reviews, Approve content, Campaigns, Contacts, Settings. |
| This repository (Lead Desk, Prima) | A working WhatsApp-first AI lead desk: Fastify + one SQLite file + Baileys; React 19 PWA with a desktop layout; an AI engine with tool rounds, a reply cap, prompt-injection wrapping, a final no-tools call; staff sign-in (admin + PIN over WhatsApp); push and an icon badge; voice-note transcription; reports; a playground; demo data; an SVG flow-diagram renderer (`web/src/features/playbooks/flow.ts`, `FlowDiagram.tsx`). Baseline at fork: build OK; server 777 passed + 2 skipped, web 104, smoke 2 (2026-11-10 05:45). |

## 1. Intent and why

Atlantic Dental's problem is workflow orchestration, not a lack of software. Benita is receptionist, scheduler,
treatment coordinator, referral coordinator, insurance coordinator, records clerk, billing assistant and customer
service at once. We build one operations product in which the assistant does the routine work across every channel
and every patient-lifecycle step, Dentrix stays the system of record, and people only see what needs a decision:
"3 items need you" instead of "work through lunch".

We build it on Lead Desk because the hard plumbing exists and is tested. We build it ourselves (no Retell, Chatwoot,
GoHighLevel or Zapier) so the practice gets one product, not another stack of apps, and so every external system sits
behind an interface we own. At this step every external system is a **mock we build**, so the whole product can be
shown and tested end to end on fictional patients; real connectors plug into the same interfaces later.

**Success at this step:** an install for Atlantic Dental, on fictional patients, where every screen of the design
handoff works against the mocks; every path of the four patterns runs end to end; staff see and act on what needs
them; each workflow has a live diagram; the playground can prove a setup before it goes live; and the KPIs the
roadmap asks for are measured.

## 2. People

- **Benita** — office manager and front desk lead; admin. Starts the day on Today; owns billing and financing
  conversations; signs off authorizations, referrals, content and review replies.
- **Front Office, Billing and Clinical teams** — staff accounts (Dr. Ashtiani, Erika Sales RDH, others) grouped in
  teams; they get handoffs and exceptions for their team with a reply-time promise running.
- **Patients** — fictional at this step; they reach the practice by WhatsApp, SMS, email, website chat, the website's
  booking and forms, social DMs and comments, ad lead forms, and calls (simulated).

## 3. Goals

- **G1 · One inbox, every channel (pattern 2).** WhatsApp (real), SMS, email, website chat, simulated calls, social
  DMs and comments, website and ad lead forms land in one inbox. The assistant identifies the patient and the intent,
  applies the intent's policy (auto, draft for approval, human only), answers or acts in Dentrix, or routes to a team
  with a reply-time promise, and records the outcome.
- **G2 · Scheduling that follows the practice's ideal schedule.** Appointment type → provider, duration and allowed
  blocks (major production, restorative, emergency reserve, hygiene, new patient); an emergency and same-day engine;
  a ranked waitlist; cancellation fill by text.
- **G3 · Mini CRM.** Every patient and their visit history, synced from Dentrix (the mock), with what only we know on
  top: conversations, calls, workflow runs, tasks, notes, reasons treatment wasn't scheduled.
- **G4 · Workflows built on the four patterns, with diagrams.** Recall, treatment follow-up, balance reminders,
  reactivation, review requests, no-show and speed-to-lead follow-ups (pattern 1); eligibility, AHCCCS and VA
  authorization, referrals, records requests, content approval, review-reply approval, assistant proposals
  (pattern 3); the 07:00 morning huddle, nightly treatment list and AR aging, weekly executive summary (pattern 4).
  Each workflow has a page with its live diagram, settings, runs and results.
- **G5 · Growth modules from the design handoff.** Campaigns (SMS, website chat, paid ads with speed-to-lead and
  attribution, SEO·GEO·AEO·AIO visibility), Content (AI-drafted library, calendar, automations, connected accounts),
  Website (hosted practice site with a section editor, online booking, lead-capture forms, chat bubble), Reputation
  (one review feed with AI-drafted replies, review requests, platforms).
- **G6 · Calls.** A voice-agent channel through a mock voice provider and a call simulator: the same scenarios and
  guardrails as chat, call log, summary, transcript, actions used, outcomes, handoffs.
- **G7 · An assistant you can set up, test and trust.** Assistant setup (name, job, tone, languages, channels,
  models), scenarios with `@actions`, knowledge, guardrails that are enforced in code as well as in the prompt, a
  playground with a step-by-step trace, saved test cases and suites, model comparison; and a staff-facing ⌘K
  assistant that answers and proposes actions that only run after a person says OK.
- **G8 · Integrations in Settings.** Many API settings and many MCP connectors (one per integration), configured in
  the app, secrets encrypted, each connector checked against the actions its role needs.
- **G9 · Today, Reports, Setup and Help.** Today as the command centre ("N items need you", exceptions, huddle, what
  the assistant did, the engines); live reports and the roadmap KPIs; a five-step setup checklist computed from real
  configuration; a searchable help centre.

## 4. Non-goals at this step

- Real external connectors: real Dentrix (Henry Schein One API or a partner), Twilio, an email provider, Google Ads,
  Meta, TikTok, YouTube, review sites, SEO and AI-answer trackers. We build their **interfaces and mocks**.
- Real telephony and audio: no phone numbers, no recordings, no speech-to-text of calls. Calls are simulated as text
  turns (the simulator may use the browser's own speech features).
- Image and video generation: content items carry text, scripts and a placeholder visual.
- Perio charting and clinical voice notes (Dentrix native per the roadmap); appointment confirmations and reminders
  stay with Doctible (the huddle still shows unconfirmed visits).
- Payments and financing; the assistant never discusses either.
- Multi-practice tenancy (one install per practice) **(user)**; a drag-and-drop workflow canvas (see §6.5).
- Real patients. This step runs on fictional patients only: bookings would otherwise land in a calendar that does not
  exist **(user)**.

## 5. Anti-goals (failure even if it works)

- The assistant quotes a price, estimate, balance amount, discount, financing term or what insurance will pay;
  diagnoses, says a treatment is necessary, or handles a prescription; claims to be Benita or a person.
- A booking that breaks the practice's scheduling rules (a cleaning in the doctor's production block, an emergency
  slot given to routine work before its release time).
- Any message to a patient who opted out on that channel, outside the send window, or over the per-patient cap.
- An authorization, referral, records release, public review reply or social post that goes out without a person's
  approval (unless an admin turned on auto-publish for that account).
- A public review reply that confirms someone is a patient or mentions treatment or billing.
- Patient data in logs, error messages or the browser console; secrets readable back through the API.
- A second source of truth: patient demographics edited in our app without the change going to Dentrix.
- The ⌘K assistant changing anything without an explicit OK.

## 6. Design

### 6.1 Processes and packages

- **`server/`** (Fastify, existing): the staff API, webhooks, the hosted practice website and its public endpoints
  (booking, forms, chat widget), the built web app, and one in-process scheduler for background work (sync,
  workflows, reports, SLA timers, offers). No new framework; SQLite stays the store.
- **`web/`** (React 19 PWA, existing): the staff app, desktop and mobile.
- **Mocks** (`server/src/mocks/`, a second entry point of the server package started as its own process,
  `node dist/mocks/main.js`) **(my call, revised 06:05: the server package already has every dependency the mocks
  need and the shared contract modules, so a separate workspace package would only add cross-package build
  plumbing)**: one Node process that plays the outside world. It serves several MCP servers (Streamable HTTP, built
  with `@modelcontextprotocol/sdk`, already a dependency), each on its own path with its own bearer token, plus mock
  provider APIs for SMS, email and voice, the **Patient simulator** page and the **Dentrix (mock) appointment book**.
  Its own SQLite file, seeded deterministically. It pushes events to the app through signed webhooks, exactly as a real
  provider would, so the app holds no demo-only branches for channels or practice systems. App code never imports from
  `server/src/mocks/` (a test enforces it); the mocks import only the shared contract modules.
- **`tests/`** (existing smoke package): boots `mocks` and `server` and runs end-to-end flows with the scripted LLM.
- **Deploy:** two services (app, mocks) from one repository; the app keeps the `/data` volume. Deploying is out of
  tonight's scope: nothing is pushed (the git remote is still Prima's) **(user)**.

### 6.2 Integrations, connectors and API settings (G8)

- **Settings → Integrations** lists every integration by category:
  - **AI models:** providers (OpenAI, DeepInfra; existing clients) with keys, and a model per task: patient chat,
    classification, drafting (narratives, review replies, content), ⌘K assistant, transcription.
  - **Channels:** WhatsApp (link by QR as today), SMS provider, email provider, voice provider, website chat
    (built in).
  - **Practice systems (MCP):** practice management (Dentrix), eligibility, payer portals (AHCCCS, VA), referral
    network.
  - **Growth platforms (MCP):** ads, social accounts, review sites, search and AI visibility.
- Each integration row: provider, non-secret config, secrets (write-only, shown masked, replace or clear), enabled,
  status with the last test time and error class, and **Test**. MCP connectors also have URL, auth header, **Sync
  tools** (lists the server's tools) and per-tool allow toggles.
- **Roles and contract check:** each connector has a role; each role has a contract in code (the actions the app
  needs, their input and output schemas). Test reports "11 of 11 actions available" or names what is missing. The app
  finds a connector by role (one active connector per role).
- **Secrets** are encrypted at rest (AES-256-GCM) with a key from the environment (`SETTINGS_KEY`), never returned by
  the API, never logged. Env keeps only boot values (session secret, settings key, admin sign-in, public URL, data
  directory, port); `MCP_SERVERS`, `MCP_TOOLS`, Bitrix and portal variables are removed. LLM keys may seed the
  settings on first boot from env.
- **Timing (consultant):** the connector registry, role contracts and contract check are built early, in code, with
  connectors seeded from env at boot; the full Integrations screen (Sync tools, per-tool toggles, editing) comes after
  Demo 1. WhatsApp shows a "No BAA — not for real patients" badge there.
- **Outbound safety:** connector URLs are admin-entered: http(s) only, timeouts, response size caps, and internal or
  link-local addresses refused except hosts listed in an env allowlist (the mocks' host).

#### Mock systems (the `mocks` package)

| Mock | Kind | What it provides (tools or API) |
|---|---|---|
| Dentrix | MCP, role `pms` | find_patient, get_patient, get_patient_overview, list_patients (paged, updated_since), list_appointments, list_treatment_plans, list_balances, list_providers, list_operatories, get_availability, book_appointment, reschedule_appointment, cancel_appointment, add_to_waitlist, list_waitlist, remove_from_waitlist, register_new_patient, update_patient (demographics), check_insurance_participation, create_records_request, add_patient_note, set_contact_preference, list_documents, get_document, list_incomplete_notes, list_changes(since) |
| Eligibility | MCP, role `eligibility` | check_eligibility (status, subscriber on file, frequencies used/available, benefits, errors), list_supported_payers |
| Payer portals | MCP, role `payer_portal` | get_authorization_requirements (AHCCCS, VA), submit_authorization, get_authorization_status, get_va_authorization, submit_va_treatment_record |
| Referral network | MCP, role `referral_network` | search_specialists (specialty, insurance, urgency), send_referral, get_referral_status |
| Ads | MCP, role `ads` | list_campaigns with spend/leads per day (Google Ads Search, Performance Max, Local Services; Meta lead forms, and a platform-side "custom audience" campaign that the app never feeds; TikTok; YouTube), set_campaign_status, list_leads; new leads pushed by webhook. No tool accepts patient lists. |
| Social | MCP, role `social` | list_accounts (Instagram, Facebook, Google Business Profile, YouTube, TikTok, LinkedIn, X, Pinterest, Nextdoor), connect/disconnect, publish_post, schedule_post, list_comments, list_messages, reply; new comments and DMs pushed by webhook |
| Reviews | MCP, role `reviews` | list_platforms (Google, Facebook, Yelp, Zocdoc, Healthgrades, RateMDs, Vitals, Trustpilot, Nextdoor), connect/disconnect, list_reviews, post_reply; new reviews pushed by webhook |
| Visibility | MCP, role `visibility` | get_scores (avg Google position, share of AI answers, answers owned, AI Overview citations, trends), list_tracked_queries (Google rank; cited in AI Overview, ChatGPT, Perplexity), add_tracked_query |
| SMS | provider API | send; inbound and status by signed webhook |
| Email | provider API | send (subject, threading); inbound by signed webhook |
| Voice | provider API | call sessions: inbound and outbound calls as turn-by-turn text, hang-up, voicemail; events by signed webhook |
| Patient simulator | web page (token-protected) | play a patient: pick a fictional patient or a new number or email, send SMS or email, place a call (type or speak), submit an ad lead, post a review, write a social comment or DM; see what the practice sent back; map a real phone number to a fictional patient ("play Lena Park from my WhatsApp") |
| Dentrix appointment book | web page in the simulator | day view per provider with blocks shaded (major production, restorative, emergency reserve, hygiene), held slots with their release time, bookings tagged "by assistant", incomplete notes with "sign" — the only place the demo shows what Dentrix holds; the app never becomes a second appointment book |
| Play the night | script in the mocks | replays a night of patient traffic through the real webhooks and engine at speed: recall replies, running late, a cancellation filled from the waitlist, a crown-cost question, an emergency, an ad lead, an emailed records request — so Today opens with real counts |

The tool names above are the contract direction; exact argument and result shapes are the builder's, written once in a
shared contract module that both the app's ports and the mocks import.

### 6.3 Channels (G1)

- One provider interface for every channel: send (to, content, options) → provider message id; inbound normalised to
  one shape (channel, from, to, text, subject, media, provider id, received at). Phone numbers in E.164 (existing
  phone library), emails lower-cased.
- **WhatsApp:** the existing Baileys business session (real), keeping voice-note transcription, the send queue,
  typing, and "a staff message from the phone pauses the assistant". The agent-phone observer is removed.
- **SMS, email, voice:** mock providers (§6.2). Inbound webhooks verify an HMAC signature over timestamp and body with
  constant-time compare, reject stale timestamps, and dedupe on the provider message id.
- **Website chat:** our own widget (a small script served by the app) on the hosted website and embeddable elsewhere;
  anonymous visitors are identified in the conversation (name, phone or email, then the usual patient lookup).
- **Social DMs and comments, ad and website lead forms:** arrive from their connectors or our public form endpoints
  and open conversations; a lead gets the assistant's first text within 60 seconds (speed-to-lead).
- **Opt-out:** STOP/UNSUBSCRIBE and START on SMS and email, recorded per patient and channel and written to Dentrix
  (set_contact_preference). Workflows never send to an opted-out channel; replies to a patient's own new message are
  allowed.
- **One send gate** for every outbound message (assistant replies, staff replies, workflows, offers, ⌘K proposals):
  opt-outs; the **"Pause all outreach" kill switch** (admin, on Today and in Settings) that stops every proactive send;
  the send window for proactive messages (Mon–Fri 08:00–19:00, Sat 09:00–13:00, America/Phoenix; never Sundays or
  practice holidays); per-patient caps for proactive messages across all workflows (1 a day, 3 a week, the higher
  priority wins: waitlist offer > treatment > recall > balance > reactivation); each outreach workflow's daily batch
  cap (default 50); the per-conversation assistant reply cap (20, existing); in fictional-data mode, no WhatsApp send
  to a number missing from the demo allowlist; and logging of ids only. Replies to a patient's own new message are
  not proactive. **(consultant, security-critical, with a committed planted-defect test.)**

### 6.4 Data (overview; names are the builder's)

- **People and access:** staff (from agents), teams and membership, sessions (existing), audit log (append-only:
  patient record views, exports, settings and secret changes, approvals).
- **CRM (synced from Dentrix):** patients (demographics, preferred channel and language, insurance summary, recall
  due, medical-alert flag only), appointments (past 24 months, future 6 months, with procedures and status),
  treatment plans and items (priority class A/B/C), balance snapshots (aging 0–30/31–60/61–90/90+), documents
  (references only), opt-outs, channel identities, sync state.
- **Our own records on top:** conversations, messages (message, private note, draft, call turn), conversation events
  (append-only), labels, SLA timers, calls, workflow runs and their events, tasks (exception and approval queue),
  report runs, treatment reasons, notes.
- **Assistant:** profile, scenarios, guardrails, response guidelines, knowledge documents and chunks, per-turn traces
  (scenario, guardrails fired, actions with redacted args, policy, latency, tokens), test cases, suite runs.
- **Growth:** website pages and sections, booking settings, forms and submissions, live-chat triggers, page and
  booking analytics; content items and schedule; synced ads campaigns and leads, social accounts, reviews and replies,
  tracked queries and scores.
- **One queue (consultant):** conversations have a kind — `patient` (a thread with a patient or contact on one
  channel) or `operations` (a pattern-3 exception or approval, or a pattern-4 delivery such as the morning huddle).
  Both live in the inbox with the same labels, team, assignee, priority, reply-time promise and events; an operations
  item carries its checklist or report and one-click actions. Today's Exceptions card is a filtered view of it.
- **Schema strategy (my call, revised 06:05):** migrations stay additive — new numbered files for the new domain,
  each task owning the file numbers the plan assigns it; the real-estate tables are dropped by a migration once the
  code that uses them is gone. No squash is needed (nothing is deployed). Append-only tables keep their database
  triggers (as `lead_events` does today).
- **One clock (consultant):** every time read in server code goes through one clock service, so the scheduler,
  cadences, reply-time promises, waitlist offers, the 72-hour eligibility check, block release and the huddle can be
  tested and demonstrated. In fictional-data mode an admin can set "demo time": jump to 07:00 or advance N days.

### 6.5 Workflows: four patterns, one engine, live diagrams (G4)

- **Model.** A workflow is an instance of one of the four patterns plus its settings — the light "set per workflow"
  boxes in the patterns PDF. The shared steps (dark boxes) and person steps (amber boxes) are code. Each pattern has
  one engine; every workflow of that pattern is configuration.
  - **Pattern 1 · Outreach cadence:** audience (a rule over the CRM: recall overdue by N days, unscheduled treatment
    by priority, balance aging bucket, completed visit in the last N hours, no-show, dormant 18+ months, lead not
    booked), anchor date, steps (day offset, channel or "preferred", template with `{{first_name}}` and practice
    fields, or "assistant conversation" with a scenario), exit conditions (booked, paid, replied, opted out, treatment
    scheduled, review left), what happens when the sequence is exhausted (task for a team), caps and send window.
  - **Pattern 2 · Inbound triage:** channels, intent policies (per scenario: auto, draft, human), routing (team per
    intent), reply-time promise, after-hours behaviour.
  - **Pattern 3 · Exception queue:** trigger (time before the visit, an event, or manual), what to gather (connector
    calls), the checklist (items with how each is evaluated), what "clear" records, who reviews and what approval
    submits, how pending items are tracked and followed up.
  - **Pattern 4 · Daily report:** schedule, the report kind (a read-only query in code), ranking and flags, delivery
    (Today card, push, email to staff) and audience. It has no way to contact a patient.
- **Seeded workflows (all editable; every one ON except Review requests and No-show follow-up, which are OFF and
  carry a banner that Doctible already covers them) (consultant):**
  - Pattern 1 — **Recall** per roadmap §6: −30 days SMS or email; due date SMS; +14 SMS; +30 assistant conversation;
    +45 assistant outbound call (the voice mock; SMS until Calls lands); +60 second call or text; +90 reactivation;
    exhausted → Front Office. **Treatment follow-up** (day 2 check-in, 7 schedule invitation, 14 objection question,
    30 reminder, 60 reactivation; priority A first; captures the reason not scheduled from the fixed list in §6.6).
    **Balance reminders** (day 1 email, 7 SMS, 14 email, 21 SMS, 30 Billing task, 45 escalation; never an amount).
    **Reactivation** (dormant 18+ months). **Review requests** (2 hours after checkout, once per patient per 6 months;
    every patient gets the same public review link, with optional platform rotation, and an "Offer private feedback"
    link offered to everyone — never chosen by rating; no review gating). **No-show follow-up**. **Speed-to-lead
    follow-up**.
  - Pattern 2 — Texts and chat, Email, Calls, Social DMs and comments, Lead forms.
  - Pattern 3 — Eligibility (72 hours before each visit), Prior authorization AHCCCS, VA authorization (two stage),
    Referral, Records request, **Unsigned clinical notes** (nightly `list_incomplete_notes` → an item for the provider,
    Clinical → "Mark signed in Dentrix", closed when Dentrix no longer lists the note), Content approval, Review-reply
    approval, Assistant proposals. Routing: eligibility, AHCCCS, VA → Billing; referrals, records → Front Office;
    unsigned notes → Clinical; content and review approvals → Front Office (Benita).
  - Pattern 4 — Morning huddle (07:00 practice time, Mon–Fri, Front Office; contents in §6.11), Treatment list
    (nightly, by priority), AR aging (nightly, Billing), Weekly executive summary (Monday 07:30, admin; a Today card
    and push, no email).
- **Turning on outreach (consultant):** turning on or editing a pattern-1 workflow is admin-only and first shows the
  audience count and the first batch; each has a daily batch cap (default 50).
- **Workflows page:** grouped by pattern; each card shows status, the last 7 days' results and what is waiting on a
  person. A workflow page shows:
  - **the live diagram** — the pattern's diagram with this workflow's own settings written into the light boxes, the
    shared steps in dark, the person steps in amber, and live counts on each box (for example "Send next message · 41
    due today", "Staff queue · 3"); clicking a box opens its settings;
  - settings as structured forms (steps list with add, remove and reorder; condition pickers), with the diagram
    redrawn as you edit (as the Flow view does today);
  - runs (who is in it, which step, next action, exit reason), with pause, resume and stop; and results.
- **Lifecycle map (after Demo 1):** one diagram of the patient journey (confirmation → pre-visit → appointment →
  post-visit → treatment → recall → reactivation → review → AR) showing which workflows cover each stage, with live
  counts.
- **Diagrams** reuse the existing pure-SVG layout approach (`flow.ts` + `FlowDiagram.tsx`): no diagram library
  **(my call)**. Editing is by structured forms, not a drag-and-drop canvas **(my call; consultant may override)**.
- **Scheduler:** one in-process tick (about every 30 s) over persisted due times read from the clock service;
  idempotent and restart-safe; a run is claimed before it acts so a restart never sends twice; no new dependency.

### 6.6 The assistant (G7)

- **Setup:** name ("Atlantic's virtual assistant" style), practice name, one-line job, tone (response guidelines
  list: short, warm, plain; at most three options using the slot labels verbatim; confirm the booked time in one
  sentence; one question at a time), the human contact's name (Benita — "say Benita any time"), greeting that says it
  is a virtual assistant, languages it answers in (others hand off), channels, after-hours behaviour, voice-agent
  coverage (after hours, overflow, always), and a model per task. A setup score lists what is missing.
- **Seeds (consultant):** name "Atlantic Dental virtual assistant"; job "Scheduling, rescheduling, recall, treatment
  follow-up, records requests and practice questions for Atlantic Dental."; the greetings, word for word, in §11;
  English and Spanish answered automatically, Farsi handed off to Benita until a Farsi test suite passes (a language
  can be switched on only when the code guardrails cover it and its suite passes); voice coverage after hours plus
  overflow; every text task on DeepInfra `google/gemini-3.1-flash-lite` and transcription on `whisper-large-v3-turbo`,
  each overridable per task.
- **Scenarios:** title, when it applies, how to handle (numbered plain-English steps with `@action` mentions typed
  from a picker), actions used (derived), channels, policy (auto / draft / human), team, on or off, runs this week,
  "Test in Playground". Seeded: Running late; Cancellation → fill the gap; New patient intake; Recall reply; "Call me if
  earlier opens"; Records or x-rays request; Post-op check-in; Treatment follow-up; Reschedule; Emergency or broken
  tooth; Insurance question; Hours, location and FAQ; Balance reply; Referral question; and human-only Cost and
  financing, Clinical question, Prescription, Complaint. Each scenario's seeded policy and team are in §11.
  Changing a scenario's policy or a guardrail toggle is admin-only.
- **Treatment reasons (consultant):** a fixed list, each with its next action, feeding the acceptance funnel: cost →
  Billing task for Benita; fear or anxiety → education message plus a Clinical task; timing → keep scheduling;
  insurance → benefits check plus Billing; needs spouse or family → follow up on the date the patient gives; wants to
  wait → reminder on a set date; second opinion → Front Office relationship task; no response → the cadence
  continues.
- **Action catalog** (what `@` offers): built-in actions (private note, label, priority, knowledge lookup, hand off
  to a team, record treatment reason, offer waitlist slot) and practice-system actions wrapped by the app
  (find_patient, get_patient_overview, get_availability, book, reschedule, cancel, add_to_waitlist,
  register_new_patient, check_insurance_participation, create_records_request), plus allowlisted tools of other
  connectors. Each action declares read or write, supports dry-run, and redacts what the model must not see (balance
  amounts, clinical note text, medical-alert details).
- **Scheduling actions enforce the rules:** the model never books a raw slot. get_availability returns at most three
  rule-compliant options with signed slot ids; book and reschedule re-validate the slot against the rules and Dentrix
  before writing.
- **Guardrails** are cards, each with the rule (into the prompt), a deterministic detector in code, the action (hand
  off to a team, priority, a fixed message), always-on or toggle, and counts this week: Money; Insurance (in-network
  yes or no only); Clinical; Emergencies (breathing, swallowing, heavy bleeding, facial swelling with fever → the
  911 message, Clinical urgent, assistant paused); A person on request ("Benita", "a human" → hand off at once);
  Prescriptions; Complaints; Privacy in public (review replies and social comments never confirm someone is a
  patient); Off-topic. Code checks run on the way in (red flags, money, person-request) and on the way out (amounts,
  diagnoses, "I am Benita"); a blocked reply is not sent and the conversation is routed with a safe holding message.
  The code detectors carry English and Spanish word lists ("¿cuánto cuesta?" trips the money rule), and the
  classifier's language-independent flags are a second check **(consultant)**.
- **Knowledge:** documents with source (our website pages, pasted text, uploaded text or markdown; PDF text pasted
  for now), status (synced, processing, out of date) and last read; keyword-ranked retrieval over chunks; answers cite
  the document in the trace. Fetching arbitrary URLs is not offered at this step **(my call)**.
- **Turn flow:** normalise → find or open the conversation → identify the patient (by phone or email automatically;
  last name and date of birth when ambiguous or for records) → code guardrails in → scenario matched → policy: auto
  (answer or act with actions), draft (the reply waits for staff approval; the patient gets an acknowledgement), human
  (hand off with a private-note summary and a holding message) → code guardrails out → send through the gate →
  record the outcome in Dentrix (note or booking) and in our events and trace. The reply cap, final no-tools call and
  data wrapping of the existing engine stay. The open 2026-11-01 issue (the model not calling the completing tool once
  everything is known) is designed out: completion is checked in code after each round, and the builder adds a
  regression test for it.
- **Playground:** "you are the patient" on a chosen channel (SMS, WhatsApp, email, website chat, call) as a chosen
  fictional patient or a new number; suggested openers ("I'm running 20 minutes late", "How much is a crown?", "My
  face is swelling", "Do you take Cigna?", "Can I talk to a person?"); Start over; and a **step-by-step trace**
  (identified as …, scenario matched and why, guardrails fired, actions with arguments and results, policy, reply,
  latency, tokens). Nothing is booked or sent: write actions run dry. **Test cases:** save any playground
  conversation with expectations (scenario, guardrail fired, actions called or not, no amount in replies, handoff
  team); run a suite against the current setup; compare two models side by side (after Demo 1); keep the history of
  suite runs.
  A scenario opens the playground with its own openers.
- **The ⌘K assistant (staff):** "Ask AI or search" on desktop, the Assistant tab on mobile. It answers from our data
  (summarize today, who is waiting, what's in the huddle, find a patient) and searches patients, conversations,
  scenarios, workflows and help. Anything that changes something becomes a **proposal card** ("Needs your OK · SMS ·
  Text 4 waitlist patients", with the recipients and the message) that runs through the send gate only after a staff
  member taps Send; proposals live in pattern 3 so they are tracked and audited.

### 6.7 Scheduling (G2)

- **Rules in Settings → Schedule:** appointment types (key, label, duration, default provider or provider role,
  allowed blocks, self-bookable online or not, notes). The weekly template of blocks per provider (Dr. Ashtiani from
  the roadmap: 8–10 major production, 10–11 restorative, 11–12 emergency reserve, 1–3 major production, 3–4
  emergency/reserve; hygiene through Erika) lives in Dentrix, as Dentrix's own block scheduling does, and is read with
  the PMS tool `list_schedule_blocks`; Settings shows it read-only. Each emergency block carries `hold_until`, the
  local time after which an unused block is released to any type (seeded 13:00, per the design's "held slots,
  released at 1 pm"). Providers and operatories come from Dentrix. (My call, 06:32: one source of truth for the
  schedule, the one a real practice already keeps.)
- **Slots:** Dentrix availability → filtered by type, provider, block, duration, opening hours and the patient's
  preferences → ranked (earliest, preference match, keep production blocks for production types) → at most three.
- **Emergency and same-day:** the emergency scenario asks only approved, non-diagnostic screening questions, uses
  reserve blocks first, then any same-day doctor time; none left → waitlist with emergency priority and a Front Office
  handoff ("We want to get you seen as quickly as possible…").
- **Waitlist** (kept in Dentrix): ranked by emergency need → availability match → procedure type → provider
  requirement → insurance readiness.
- **Cancellation fill:** a cancellation (ours or seen by sync) finds matching waitlist patients, texts the top
  candidates an offer ("An earlier time opened: Tue 2:00 with Erika. Reply YES to take it."), books the first YES after
  re-validating, tells the others it is taken, and expires offers after a set time.
- **Open chair time** (Today tile) and **fill the open time** (huddle) come from the same slot logic.

### 6.8 Patients and contacts (G3)

- **Sync:** a full sync on first connect, incremental every few minutes (list_changes since), and a refresh of one
  patient when their conversation opens or a staff member opens the record.
- **List:** search by name, phone or email; filter chips (All, Recall due, 90+ days overdue, Balance ar-30/60/90, Open
  treatment, New patients, AHCCCS/VA, Dormant); labels derived from Dentrix state (recall-due, recall-30, recall-90,
  ar-30/60/90, treatment-open, eligibility-exception, prior-auth-ahcccs, prior-auth-va, new-patient) plus our own.
  Columns: name and phone with labels, next visit, recall status.
- **Record panel** (desktop side panel; mobile sheet): patient id, insurance, phone, email, date of birth, last
  contact; Message, Call, Edit; practice record (next visit, recall, insurance, labels, open treatment, balance bucket,
  assignee); Assign to me, Resolve when opened from a conversation.
- **Patient page:** visit history (date, provider, procedures, status), upcoming appointments, treatment plans with
  priority and the reason not scheduled, balance aging (amounts visible to staff only), conversations and calls on
  every channel, workflow runs, tasks, notes (written to Dentrix), activity.
- **Edits** (demographics, contact preferences) go to Dentrix through the connector and come back by sync; nothing is
  edited only locally. **Add contact** registers a new patient in Dentrix or adds a non-patient contact.
- Viewing a record writes an audit entry.

### 6.9 Growth modules (G5)

- **Campaigns · SMS:** the pattern-1 workflows shown as campaign cards (audience label, schedule, message preview with
  the first name filled in, sent / replied / booked, on-off) — the same objects as on the Workflows page.
- **Campaigns · Live chat:** website chat triggers per page (message, page, delay, sent by the assistant, any time or
  office hours only, on-off) with chats started and booked this month.
- **Campaigns · Paid ads** (ads mock): KPI tiles (cost per booked patient, spend this month, leads, booked patients);
  platform filter; campaign table (platform, type, budget, spend, leads, booked, per patient, on-off). Booked patients
  are matched to Dentrix appointments (attribution, by our own click id or UTM). Every ad lead gets the assistant's
  text within 60 seconds. The app never uploads patient lists to an ad platform (no custom-audience sync from the
  CRM) **(consultant)**.
- **Campaigns · SEO·GEO·AEO·AIO** (visibility mock): four score tiles with trends; tracked patient questions (Google
  rank; cited in AI Overview, ChatGPT, Perplexity); the content queue (content items tagged SEO/GEO/AEO/AIO with
  status).
- **Content:** a library of AI-drafted items (social post, video script, blog article, ad creative, email/newsletter)
  with type filters, source ("from a 5★ Google review", "from Emergencies — what counts"), channels and status
  (drafting, in review, approved, scheduled, published, needs consent) and actions (approve, request changes,
  schedule, view, request consent); a week calendar; automations (review → social post, blog → social series, weekly
  oral-health tip, holiday and closure notices, before-and-after reels on signed consent in Dentrix, repurpose top ads)
  that only ever create drafts; connected accounts (social mock) with auto-publish and "route comments and DMs to the
  inbox" per account. **Generate content** drafts with the LLM under the guardrails (no prices, no clinical promises,
  patient photos only with consent). Approval runs in pattern 3.
- **Website:** we host the practice site **(my call)**: pages (Home, New patients, Emergency, Invisalign, Insurance,
  Meet the team, Contact) built from sections (hero, services, insurance, reviews quote, booking band, FAQ, team,
  contact); an editor with section fields, **AI rewrite** (under the guardrails), search and AI listing fields (title
  and description with length counters), desktop and mobile preview, draft and publish; visitors and conversion per
  page from our own page-view and booking counts. **Booking & forms:** which appointment types patients may book online
  (durations; emergency visits held and released at the set time; types that need a treatment plan first are off),
  an embed script, lead-capture forms (route to a team; each submission opens a conversation and gets a text within a
  minute) and latest submissions. **The public site never shows patient data (consultant):** online booking holds
  the chosen slot for 10 minutes and confirms it with a text to the number given ("reply YES"); changes to existing
  visits happen in the text or chat conversation. No third-party pixels or trackers on the hosted site; attribution
  uses our own click id or UTM parameters captured with the booking or form. The chat bubble on every page is the
  website-chat channel.
- **Reputation:** one feed of reviews from every connected platform (reviews mock) with filters (all, needs reply,
  1–3★, replied); an AI-drafted reply on each (regenerate, post to the platform); low ratings flag the office manager
  and offer "Follow up privately" (opens a task or conversation); "what patients mention" topics with trends; reply
  rules (never confirm someone is a patient, mention treatment or discuss billing in public). Review requests are the
  pattern-1 workflow — the same public link for everyone, private feedback offered to everyone, never routed by rating
  (no review gating), OFF by default because Doctible already sends them **(consultant)**; platforms connect and
  disconnect through the connector. KPI tiles: average rating, reviews on all platforms, new this month, replied in
  24 h.

### 6.10 Calls (G6)

- The voice provider mock carries call sessions as text turns; each caller turn goes through the same triage as a
  text (scenarios, guardrails, actions), and the agent's turn goes back to the simulator (which may speak it with the
  browser's speech synthesis). After hours, overflow or always, per the assistant setup; the default is after hours
  plus overflow **(consultant)**. Play on a call speaks its transcript with the browser's speech synthesis; the
  duration comes from the turn timing. The recall cadence's +45 and +60 steps place outbound calls through the same
  provider.
- A call record: direction (inbound, outbound, after hours), caller and matched patient, duration, outcome
  (rescheduled, booked, new patient booked, handed off, urgent handoff, voicemail, missed), summary, transcript,
  actions used, handled by (voice agent or a team member). Staff calls without telephony are logged by hand (after
  Demo 1).
- **Calls page:** tiles (answered by the voice agent, calls today, visits booked by phone, missed calls), filters
  (all, voice agent, staff, handed off), the list, and a detail panel with the summary, transcript, actions used, Call
  back (a proposal or a task) and View contact.

### 6.11 Today, Reports, Setup, Help (G9)

- **Today:** date and office opening time; "Good morning, Benita" with what happened overnight; tiles (resolved by the
  assistant since closing, visits booked by text and chat with how many came from recall, waiting on a person with
  promises at risk, open chair time today with slots and waitlist matches); **Needs a person** (handoffs with their
  reply-time countdown); **Exceptions** (a filtered view of the inbox's operations items, with one-click actions: Mark
  verified, Mark submitted, Mark signed); **Morning huddle** (read-only card); **Booked by your assistant** (today's
  bookings with channel and workflow); **Your engines** (GTM Foundation, Growth & Scale, AI Automation; each engine
  Live, Setting up or Available, derived from configuration); "Pause all outreach" (admin); Test the assistant; Open
  inbox. **Today v1** (Demo 1) has Needs a person, Booked by your assistant and open chair time; the rest arrives with
  the workflows. On phones, quick actions: Text the waitlist, Approve content, Reply to reviews, Ask the assistant.
- **Morning huddle contents (consultant, roadmap §17):** patients today; unconfirmed visits; insurance unverified;
  high-value cases (priority A); patients with balances (count only); medical alerts (count, flagged in the app);
  open doctor capacity; hygiene openings; emergency block held or released; waitlist matches; unscheduled-treatment
  opportunities; prior authorizations outstanding; referrals outstanding; yesterday's incomplete notes; the "Fill the
  open time" call-first list.
- **Demo time (consultant):** in fictional-data mode, admin controls to jump to 07:00 or advance N days (§6.4).
- **Reports:** live operations (open, unattended, unassigned, pending; traffic by hour split office hours and after
  hours; who is online; handled by assistant and each team with conversations, first reply, promise kept and
  satisfaction from an optional one-question survey after resolution, after Demo 1) and the roadmap KPIs (containment, transfer
  rate, response time, new-patient and emergency conversion, recall population and conversion, unscheduled treatment
  and conversion, the treatment acceptance funnel with reasons, AR over 30/60/90, eligibility automation rate,
  prior-auth turnaround, cancellation fill rate, no-show and cancellation rate, doctor production hours vs hygiene
  hours, open chair time, cost per booked patient, rating and reply time). Date ranges; demo data is labelled.
- **Setup:** the five steps (connect channels; teach your assistant; build scenarios; route and track; reach out),
  each item computed from real configuration (e.g. "Connect Dentrix · 11 actions available"), progress (16/20) in the
  sidebar with the next item, and links to the screens. We add a sixth: "Prove it" (a passing test suite).
- **Help centre:** searchable how-to articles per setup step (seeded markdown, written from our own setup guide's
  text), "the recipe" (six moves), Contact support, Chat as a patient (opens the simulator).
- **Settings:** practice profile (name, address, phone, time zone — Arizona, no daylight saving — opening hours and
  after-hours message), staff and roles, teams, labels, reply-time promises (first, next and resolution targets in
  business minutes; the clock pauses when closed), macros (ordered actions: note, label add/remove, assign, canned
  reply, resolve), routing rules (if this happens, do that: event, conditions, actions — the money safety net is one),
  schedule rules (§6.7), integrations (§6.2), appearance (light, dark, system), notifications, demo data.

### 6.12 Security and privacy (security-critical work)

- **Sign-in and roles:** keep the existing admin sign-in and staff number + PIN; add roles: admin (everything) and
  staff (no Settings, Integrations, audit or demo reset; no turning on or editing outreach workflows, scenario
  policies, guardrail toggles or auto-publish). Every new route declares its role; public routes (website, booking,
  forms, chat, webhooks) are rate-limited and validated.
- **Secrets** encrypted at rest and write-only (§6.2). **Webhooks** signed (§6.3).
- **Outbound:** the single send gate (§6.3) with the kill switch, batch caps and the demo WhatsApp allowlist;
  approvals for authorizations, referrals, records releases, public replies, posts and ⌘K proposals.
- **Patient data:** never in logs or error bodies (existing rule: ids and names of error classes only); the model
  sees the minimum (§6.6); the audit log is append-only in the database; the hosted site never shows patient data;
  review and social replies pass the privacy guard; no patient list ever goes to an ad platform; no third-party
  trackers on the hosted site.
- **Before real patients (a checklist, not built now):** BAA-covered LLM provider and hosting, encrypted volume and
  backups, real provider adapters with BAAs, a decision on WhatsApp (Meta signs no BAA), idle sign-out, access
  reviews.
- Security-critical tasks get the stronger review and committed planted-defect tests (pipeline rules).

### 6.13 Look, layout and navigation

- **Visual language from the handoff (my call):** light and dark themes (system default, switch in Settings and in
  the sidebar), the blue-to-teal gradient for the primary tile and primary buttons, small mono uppercase eyebrow
  labels, white cards with soft borders, red countdown chips for promises at risk, amber private notes, status dots.
  Built on the existing web shell and UI kit with CSS variables; no CSS framework.
- **Our navigation (the user allowed a different menu):** **Today · Inbox · Calls · Patients · Workflows** (new, with
  diagrams) · **Growth** (Campaigns, Content, Website, Reputation) · **Reports** · **Assistant** (Setup, Scenarios,
  Knowledge, Guardrails, Playground and tests) · **Practice** (Setup checklist, Settings) · **Help**; "Ask AI or
  search ⌘K" at the top; setup progress and the signed-in person at the bottom.
- **Responsive:** desktop sidebar from 1024 px (three-pane inbox, side panels); tablet 834 px; phone 390 px with a
  bottom bar (Today, Inbox, Assistant in the centre, Calls, More) and sheets for the record and call details, as in
  the native-mobile frames. Scenario editing, website editing, ads and setup are desktop-first; phones get review,
  approve and act.

### 6.14 Demo data (fictional)

- **Mock Dentrix:** Atlantic Dental with its providers (Dr. Ashtiani and Erika Sales RDH; no fictional dentist — his
  schedule is the story), operatories, about 400 fictional patients with fictional numbers (the 555-01xx range across Phoenix
  area codes) and `@example.com` emails; 200 overdue for recall; about 45 unscheduled treatment plans across priorities
  A/B/C; balances with 35% over 30 days; an insurance mix including AHCCCS and VA; three weeks of appointments either
  side of today following the block template with gaps, unconfirmed visits and cancellations; a waitlist; documents;
  incomplete notes; a referral directory; payer requirements. Deterministic, so tests can rely on it.
- **Growth mocks:** seven ad campaigns across platforms, nine social accounts (four connected), about 800 reviews with
  recent ones needing replies, tracked questions and scores, a handful of content items.
- **Reset demo** (admin): reseed the mocks, clear our activity, resync. Every screen that counts demo data says so.
- **Staff and teams (consultant):** real names for staff only, and only in the Atlantic install seed — Benita
  (office manager, admin; Front Office lead and Billing), Dr. Ashtiani (owner and dentist, admin; Clinical), Erika
  Sales RDH (staff; Clinical; the hygiene provider) — plus Jordan Lee, a fictional front-desk staff member in Front
  Office, so routing between two people is visible. Teams: Front Office, Billing, Clinical. Staff phone numbers are
  fictional. Tests and fixtures use fictional names only. Practice website address, phone and email are settings
  seeded with fictional values (the app's own URL, a 555-01xx number, an `@example.com` address).

### 6.15 What leaves Lead Desk

Removed: Bayut and Property Finder webhooks and `portal_inbox`; Bitrix24; the inventory pages and routes; the
agent-phone WhatsApp observer; real-estate prompts, lead types, statuses (viewing, won, lost) and `listing_ref`;
real-estate demo data. The Prima documents (`docs/spec.md`, `plan.md`, `design.md`, `playbook-gpt.md`, the Prima
HANDOFF) move under `docs/archive/prima/`. The playbook Flow view's renderer is kept and generalised for workflow
diagrams.

## 7. Milestones and order

The user's order stands (inbox, scheduling and CRM; then recall → treatment follow-up → balances → huddle →
eligibility → prior auth → referrals); the consultant inserted steps into it without reordering it (06:04).

| Milestone | Delivers |
|---|---|
| **M0 Foundation** | Cleanup of real-estate code; contracts split into per-area modules behind the existing barrel; the clock service; staff with roles and password sign-in; theme (light/dark) and the new navigation shell; the mocks process skeleton with its test harness. |
| **M1 Practice system and channels (trimmed for Demo 1)** | Mock Dentrix with the data generator and its MCP tools; connector registry with role contracts and the contract check, in code (seeded from env); encrypted secrets store; mock SMS and email providers; the patient simulator with phone mapping and the Dentrix appointment book; channel abstraction with signed webhooks; the send gate with the kill switch, caps and the demo WhatsApp allowlist. |
| **M2 Patients** | Dentrix sync; Patients list, filters and record panel; a thin patient page; audit log. |
| **M3a Inbox, assistant and scheduling → DEMO 1** | Conversation core (patient and operations kinds) replacing leads; WhatsApp as a channel provider; inbox (three panes, notes, draft approval, handoff with promise); teams, labels, reply-time promises; code guardrails (English and Spanish); action catalog with dry-run and redaction; the engine (identify, scenarios, policies, completion check); scheduling (rules, slots, signed booking, emergency reserve, waitlist, cancellation fill); seeded scenarios, guardrails, teams and promises; the playground with its trace; Today v1. |
| **M3b Assistant editors** | Scenario, guardrail, knowledge and assistant-setup editors; teams, labels, macros, routing and promise settings; test cases and suites. |
| **M4 Workflows → DEMO 2** | Workflow engine and scheduler with the live-diagram pages; Recall with "Play the night"; Treatment follow-up with reasons; Balances; Huddle; Eligibility; AHCCCS and VA; Referrals; Records, unsigned notes and approvals (with the eligibility, payer and referral mocks); full Today; ⌘K with proposals. |
| **M6 Calls** | Voice provider mock and call simulator, voice triage, Calls page and mobile call sheet; recall's call steps switch from SMS to calls. |
| **M5 Growth** | Website (hosted site, editor, booking with a 10-minute hold, forms, chat bubble, live-chat triggers) → Reputation (feed with drafted replies, requests, platforms) → Campaigns (SMS view, live chat, paid ads with speed-to-lead and attribution, visibility) → Content (library, calendar, automations, connected accounts, comments and DMs to the inbox). |
| **M7 Finish** | Reports and KPIs, setup checklist, help centre, the full Integrations screen, items deferred past Demo 1, mobile polish (bottom bar, sheets, More), dark-mode audit, README, HANDOFF and ARCHITECTURE, demo reset, the final whole-branch security review. |

Every milestone ends green (build, type checks, all suites) and usable on its own.

## 8. Left to the builder

Table and column names and the migration split; module and component layout; endpoint paths; exact tool argument and
result shapes (in one shared contract module); prompt wording within §6.6; the retrieval scoring; the scheduler's
internals; KPI formulas in detail; exact seed numbers within §6.14; CSS details within §6.13; which LLM model is
the default per task (the existing benchmark favoured `gemini-3.1-flash-lite` on DeepInfra for chat).

## 9. Decisions so far

- **(user)** One practice per install, Atlantic first. Patients and visits come from Dentrix (mock); the CRM is a
  synced copy. Channels WhatsApp (real), SMS and email (mocked, played from a simulator) in one inbox. Build all four
  patterns in the order above. Fictional patients only. Mock Dentrix and every other external system behind
  interfaces; many API settings and many MCP connectors. The design handoff is the minimum; the menu may differ; go
  further on workflow design, the AI playground and workflow diagrams. Run autonomously, multi-agent, with an Opus
  consultant deciding in the user's place. Never push.
- **(my call)** Bookings and notes written back to Dentrix; mocks as a separate process from the server package; one
  send gate; secrets encrypted with an env key; additive migrations; workflows as pattern + settings with live SVG
  diagrams and form editing; deterministic guardrail checks in code around the model; scheduling actions that enforce
  the rules with signed slots; knowledge without URL fetching; a hosted practice website; the handoff's visual
  language; our own navigation with a Workflows section.
- **(consultant)** Everything in §11.

## 10. Questions for the consultant

All answered at 06:04; the answers are in §11 and folded into the sections above. The builder check's follow-up
questions (06:08) are listed at the end of §11 with their answers.

## 11. Consultant decisions (binding, 06:04)

- **Calls** are in, through the mock voice provider and call simulator; no telephony, no recordings. **Website chat**
  is in. **Brand:** product "Medical RevOps", practice "Atlantic Dental", the handoff's visual language.
- **Staff names:** real names (Dr. Ashtiani, Erika Sales RDH, Benita) only in the Atlantic install seed; Jordan Lee is
  fictional; tests and fixtures use fictional names (§6.14).
- **Languages:** English and Spanish automatic; Farsi hands off to Benita until a Farsi test suite passes.
- **Admin-only:** Settings, Integrations, audit, demo reset, demo time, turning on or editing outreach workflows,
  scenario policies, guardrail toggles, auto-publish, "Pause all outreach".
- **Workflow editing:** structured forms with the live diagram and "click a box to edit it"; no canvas.
- **WhatsApp** stays for the demo with a "No BAA — not for real patients" badge; under the fictional-data send guard.
- **Binding changes:** no review gating (§6.5, §6.9); recall per roadmap §6 with call steps (§6.5); operations items
  in the inbox (§6.4); unsigned-notes exception (§6.5); one clock and demo time (§6.4, §6.11); kill switch, audience
  preview, batch caps and the WhatsApp demo allowlist (§6.3, §6.5); no patient data on the public site, booking held
  10 minutes and confirmed by "reply YES" (§6.9); no patient lists to ad platforms and no third-party trackers (§6.9);
  code guardrails in English and Spanish (§6.6); the mock Dentrix appointment book (§6.2).
- **Greetings (word for word):**
  - Voice: "Hi, you've reached Atlantic Dental. I'm Atlantic's virtual assistant. I can help you schedule,
    reschedule, answer common questions, or connect you with Benita. You can say 'Benita' at any time and I'll get you
    to her."
  - Text: "Hi, this is Atlantic Dental's virtual assistant. I can book or move a visit and answer questions. Reply
    BENITA any time to reach Benita." The first proactive SMS to a patient adds "Reply STOP to opt out."
  - Chat bubble: "Hi! I'm Atlantic Dental's virtual assistant — I can book your visit in under a minute or answer a
    question."
  - After hours: "We're closed right now, but I can still book or move your visit. Benita will follow up on anything
    else when we open."
- **Scenario policies:**

| Policy | Scenarios (team) |
|---|---|
| Auto | Running late; Cancellation → fill the gap; New patient intake; Recall reply; "Call me if earlier opens"; Reschedule; Hours, location and FAQ; Insurance question (in-network yes or no only; anything else → Billing, human); Referral question (status and information); Treatment follow-up (scheduling; a cost reason → Billing); Emergency or broken tooth (screening, then the reserve block; red flags trigger the guardrail) |
| Draft | Records or x-rays request (Front Office, after last name and date of birth); Post-op check-in (Clinical, drafted from the after-care document); any low-confidence intent (Front Office) |
| Human | Balance reply (Billing, roadmap §16 wording); Cost and financing (Billing); Clinical question (Clinical); Prescription (Clinical); Complaint (Front Office, high priority, to Benita) |

- **Reply-time promises** (business minutes; the clock pauses while closed): patient handoff — first reply 15, next
  reply 30, resolved within 1 business day; draft awaiting approval 15; urgent clinical 5 with a push to Clinical and
  Benita; non-urgent clinical 30; complaint 15; exceptions 1 business day or visit time − 24 h if sooner; content and
  review-reply approvals 1 business day (review replies target 24 h).
- **Outreach limits:** send window Mon–Fri 08:00–19:00, Sat 09:00–13:00, America/Phoenix, never Sundays or practice
  holidays; per patient at most 1 proactive message a day and 3 a week across all workflows; priority waitlist offer
  > treatment > recall > balance > reactivation; daily batch cap per workflow 50.
- **Models:** every text task DeepInfra `google/gemini-3.1-flash-lite`, overridable per task; transcription
  `whisper-large-v3-turbo`; tests use the scripted model; a BAA-covered provider is on the real-patient checklist.
- **Deferred past Demo 1:** side-by-side model comparison, the lifecycle map, the satisfaction survey, the
  weekly-summary email, hand-logged staff calls, the full MCP Integrations screen.
- **Demo moments:** Demo 1 — on a phone, "I need a cleaning" → only Erika's times → booked into the hygiene column of
  the Dentrix book; "I broke a tooth" → non-diagnostic screening → Dr. Ashtiani's 11:00 emergency reserve; "How much
  will the crown cost?" → "I can't give prices by text — Benita will call you" → on Benita's Today under Needs a
  person with a 15-minute clock. Demo 2 — after "Play the night", Today opens "Good morning, Benita — 3 items need
  you" (a crown financing question, a VA authorization, an unsigned note).

### 11.1 Builder-check answers (consultant, 06:12)

- **Creating workflows:** admins can create new pattern-1 cadences (blank, or a copy of a seeded one) and live-chat
  triggers; a cadence's audience is picked from a fixed list of conditions written in code (recall overdue N days,
  unscheduled treatment of a priority, balance aging bucket, dormant N months, lead not booked, visit completed N hours
  ago) — no free condition language. Paid ads "Create campaign" creates the campaign on the ads mock. Patterns 2–4 are
  the seeded set, editable and switchable; checklist items and report kinds are defined in code.
- **Demo history:** a history generator writes about four weeks of consistent history into our own tables
  (conversations, calls, workflow runs, page views, promise outcomes), tied to mock Dentrix appointments. Every row it
  writes carries a demo flag; Reports and Today label it; Reset demo removes it. It is the first task of M7. Without an
  LLM key, "Play the night" is disabled with a clear message; it is never faked with the scripted model.
- **Identity:** a conversation is verified only when the message comes by SMS or WhatsApp from a number on file, or on
  a call whose caller ID is on file and whose caller gives last name and date of birth. Email, website chat, social DMs
  and lead forms are unverified: the assistant answers general questions and books new visits (held 10 minutes,
  confirmed by "reply YES" to the number given). For an existing patient's visits, records or balance it replies, the
  same way whether or not the number is on file, "If that number is in our records, we've just texted it — reply
  there.", sends that text at most once per number per day through the send gate, and the conversation continues on
  SMS. When several patients share one number, the assistant asks first name and date of birth before acting. Records
  requests also need last name and date of birth and go out as a staff draft. No code-entry UI anywhere.
- **Staff callbacks:** callback hours per team in Settings (15-minute slots). The money and cost handoff offers two
  open times; the patient's pick creates a "callback" operations item for that team due at that time (its reply-time
  promise is the due time), shows on Today, and writes a Dentrix patient note ("Billing callback 2:15"); the outcome is
  recorded in Dentrix. Outside callback hours it offers the next business day's slots; with none free, the holding
  message and the 15-minute promise.
- **Sign-in:** one staff table with roles admin and staff; Benita and Dr. Ashtiani are admins with staff rows. Staff
  sign in with email and password: an admin issues a temporary password, seen once; a new password (at least 12
  characters) is required at first sign-in; sign-in is rate-limited with lockout; no email reset (an admin re-issues). Accepted disclosure (FD-90 review): a
  locked account answers 423 `locked` and a voided one 423 `password_void`, unlike a wrong password's 401, so five
  tries tell a guesser that an email belongs to staff. Staff emails are not secret, PIN sign-in answers 423 the same
  way, and telling a locked member "wrong password" would push them on into a void.
  WhatsApp PIN sign-in stays for staff with real numbers. The env admin stays as a break-glass owner with no staff row:
  every use is audited and it never appears in assignment lists.
- **WhatsApp in fictional-data mode:** inbound from a number off the demo allowlist is dropped — never stored, never
  answered, only counted (the counter stores no number or content). Baileys links a dedicated demo number, never
  Atlantic's real line. The simulator binds an allowlisted number to a fictional patient; allowlisting Dr. Ashtiani's
  phone is a written demo-prep step.
- **Completion check:** a scenario may list required facts and a completing action. After each round, code reads the
  saved facts; when they are complete and the action has not run, it forces at most one tools-only round naming that
  action. If the model still does not call it, the conversation becomes a staff draft instead of looping. Code never
  performs a write by itself. The regression test uses a scripted model that skips the call and is run red first.
