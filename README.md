# Medical RevOps (dental)

To show Demo 1 (the AI front desk's three moments and the Playground) on your own computer, follow `docs/demo-1.md`.
To show Demo 2 (Play the night, then the morning's three items, workflows, ⌘K, Pause all outreach and demo time), follow `docs/demo-2.md`.

An AI front desk and practice-operations app for dental practices, being rebuilt from Lead Desk (Prima, real estate).
The first install is Atlantic Dental (Phoenix), on fictional patients, with Dentrix and every other external system
mocked by a second process (`server/src/mocks/`). FD-92 retired Lead Desk's leads core: leads, playbooks, its AI
engine, handover, reports and the playground. FD-88 rewrites this README for the finished app; until then the deploy
sections still describe Lead Desk's.

It is one Node service (Fastify) with one SQLite file and a React PWA.

- Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`.
- Plan and task contracts: `docs/superpowers/plans/2026-11-10-medical-revops-dental.md`.
- Current status: `HANDOFF.md`.
- Lead Desk's own documents (`docs/spec.md`, `docs/plan.md`, `docs/design.md`, `docs/playbook-gpt.md`) describe the
  retired real-estate app.

## Layout
- `server/` is Fastify, better-sqlite3 and Baileys 7.0.0-rc14 (pinned exactly). Migrations live in
  `server/migrations/`.
- `web/` is React 19, Vite and the PWA plugin. Shared API types come from `server/src/contracts.ts` through the
  `@contracts` alias.
- The staff app wears the Medical RevOps brand kit: colour tokens for light and dark in `web/src/styles.css`, the MR
  mark, and Manrope, Plus Jakarta Sans and IBM Plex Mono served from `web/public/fonts/` with their OFL licences.
  `web/src/brand.test.ts` holds every text colour to 4.5:1 on every ground. Patient-facing pages keep the practice's
  own look.
- `tests/` holds the smoke flow over the real services. It uses fakes only behind our own interfaces.

## Develop
Requires Node 22 and pnpm 10.

```sh
pnpm install
cp .env.example .env            # fill every value (table below)
pnpm -r build
pnpm -r test                    # server, web and smoke suites
node --env-file=.env server/dist/main.js   # serves the API and web/dist on PORT
```

To check that the tests hold on another date, run a suite with the clock moved, for example
`CLOCK_SHIFT_TO=2027-12-19T10:00:00.000Z NODE_OPTIONS=--import=file://$PWD/server/test/clock-shift.mjs pnpm --filter server exec vitest run`.
A test that passes today and fails there depends on the real date (`server/test/clock-shift.mjs`).
On a loaded machine, add `--testTimeout=120000` to the probe's command. The probe slows date-heavy tests about 1.6
times, so a timeout there is not a date dependence; only a failed assertion is. The flag is for probe runs only, never
for a gate.

For web work, run `pnpm --filter web dev`. It proxies `/api` and `/webhooks` to `localhost:3000`.

## Environment
Every variable is required unless marked optional. The server refuses to start and names each missing variable,
without printing any values. `.env` is never committed, and `.env.example` ships blank.

| Variable | Meaning |
|---|---|
| `NODE_ENV` | `production` on the server: secure cookies, trust one proxy hop |
| `PORT` | HTTP port (the container listens on 3000) |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | The owner's break-glass sign-in (the "Owner sign-in" link on the sign-in page). It is compared as SHA-256 digests with `timingSafeEqual` |
| `WA_BUSINESS_NUMBER` | The dedicated business WhatsApp in E.164, linked under Settings → My WhatsApp |
| `SESSION_SECRET` | At least 32 random characters (`openssl rand -base64 48`); it signs session cookies |
| `SETTINGS_KEY` | Required: base64 of exactly 32 random bytes (`openssl rand -base64 32`); it seals integration secrets (AES-256-GCM). Losing or changing it makes every stored secret unreadable |
| `PUBLIC_URL` | `https://prima.qualibot.pro`, used in PIN and handover messages |
| `SITE_HOST` | Optional (blank: `site.` followed by `PUBLIC_URL`'s host): the public website's host name only, with no scheme or port: lowercase letters, digits, dots and hyphens, in labels of 1 to 63 characters that start and end with a letter or digit, and at most 253 characters in all. It must differ from `PUBLIC_URL`'s host. Only this host serves the website, and every other host serves the app (FD-67) |
| `DATA_DIR` | Holds `lead-desk.sqlite` and the WhatsApp auth folders (`/data` in Docker) |
| `OPENAI_API_KEY`, `DEEPINFRA_API_KEY` | Optional, first boot only: each key set is sealed into the integrations store once; the store is read from then on |
| `LLM_PROVIDER`, `LLM_MODEL` | Optional, first boot only: seed the model of every text task (`openai` or `deepinfra`); each task's model is chosen in the store afterwards |
| `CONNECTOR_HOST_ALLOWLIST` | Optional (blank: none): comma-separated `host:port` that a connector may reach although it is internal, such as a connector on the private network. Every other connector host must resolve to public addresses only |
| `SEED_CONNECTORS` | Optional, default `none` (also when blank). `mocks` creates a connector for each mock at boot, once per role, and lets the app reach `MOCKS_URL`'s host:port |
| `MOCKS_URL`, `MOCK_DENTRIX_TOKEN` | Required when `SEED_CONNECTORS=mocks`: where the app reaches the mocks process (e.g. `http://127.0.0.1:4100`; not `localhost`, which macOS resolves to `::1` first while the mocks listen on IPv4), and the mock Dentrix server's bearer token, the same value the mocks process uses, which seeds the Dentrix (mock) connector |
| `MOCKS_ADMIN_TOKEN` | Optional, at least 32 characters whenever set (blank means unset): the same value as the mocks process's own `MOCKS_ADMIN_TOKEN`. Play the night needs it |
| `MOCK_SMS_API_KEY`, `MOCK_SMS_WEBHOOK_SECRET`, `MOCK_EMAIL_API_KEY`, `MOCK_EMAIL_WEBHOOK_SECRET` | Required when `SEED_CONNECTORS=mocks` (blank means unset), each at least 32 characters whenever set: the mock SMS and email providers' API keys and webhook secrets, the same values the mocks process uses. They seed the two mock channels |
| `MOCK_VOICE_API_KEY`, `MOCK_VOICE_WEBHOOK_SECRET` | Required by the mocks process, each at least 32 characters: the mock voice provider's API key and webhook secret. Without them the mocks refuse to start, naming the variable |
| `MOCK_ELIGIBILITY_TOKEN`, `MOCK_PAYER_PORTAL_TOKEN`, `MOCK_REFERRAL_NETWORK_TOKEN` | Optional, read by both processes: the mocks serve the eligibility, payer portal and referral network tools with them, and with `SEED_CONNECTORS=mocks` the app seeds a connector for each role whose token is set. A blank token seeds no connector for its role, and the app then says it isn't connected |
| `MOCK_REVIEWS_TOKEN`, `MOCK_REVIEWS_WEBHOOK_SECRET` | Required by the mocks process, each at least 32 characters: the mock review platforms' bearer token and the secret that signs their webhooks. With `SEED_CONNECTORS=mocks` the app seeds its Review platforms (mock) connector with both (FD-70) |
| `MOCK_VISIBILITY_TOKEN` | Required by the mocks process, at least 32 characters: the mock search-visibility provider's bearer token. With `SEED_CONNECTORS=mocks` the app seeds its Search visibility (mock) connector with it (FD-74) |
| `MOCK_SOCIAL_TOKEN`, `MOCK_SOCIAL_WEBHOOK_SECRET` | Required by the mocks process, each at least 32 characters: the mock social networks' bearer token and the secret that signs their webhooks. With `SEED_CONNECTORS=mocks` the app seeds its Social accounts (mock) connector with both (FD-77) |
| `MOCK_ADS_TOKEN`, `MOCK_ADS_WEBHOOK_SECRET` | Required by the mocks process, each at least 32 characters: the mock ad platforms' bearer token and the secret that signs their ad-lead webhooks. With `SEED_CONNECTORS=mocks` the app seeds its Paid ads (mock) connector with both (FD-73) |
| `DATA_MODE` | Optional, default and only value `fictional`: the app holds fictional patients only. Leave it unset or `fictional`; a blank or any other value stops the server |
| `CRM_SYNC_INTERVAL_MS` | Optional, default 300000 (five minutes, also when blank), at least 60000: how often the CRM reads Dentrix's change log |
| `AI_PAUSE_HOURS` | Optional, default 12: how long the AI stays quiet after an admin message |
| `INSTALL_PROFILE` | Optional, default `none`: `atlantic` adds Atlantic Dental's four staff on the install's first boot only (a member whose email or number is already taken is skipped and logged as `seed_skipped` by index and staff id; no PINs or passwords); `none` adds nothing |
| `DEMO_HISTORY` | Optional, `on` or `off`, default `on` (also when blank). Read by `demo/history/boot.ts` (first-boot start) and `demo/history/run.ts` (the availability that the route and the CLI share): `on` writes 91 days of past activity on fictional patients, flagged as demo, once, at the first boot after the CRM's first full sync on a fictional `atlantic` install; `off` never does, and the route and the CLI then refuse with `disabled` |
| `DEMO_HISTORY_SEED` | Optional, a whole number from 0 to 4294967295, default 20261110 (also when blank). Read by the first-boot start and the route (`demo/history/boot.ts`, `routes/demo.ts`); the CLI takes `--seed` instead and falls back to it. The same seed and mirror give the same history. A history that was stopped and is started again keeps the seed and window it began with |
| `WEB_DIST` | Optional: the folder with the built web app (Docker sets `/app/web/dist`) |

If boot stops at migration 008 with `UNIQUE constraint failed: index 'agents_email_unique'`, two staff emails differ only in case (the database is left at 007): find them with `SELECT lower(email), count(*) FROM agents GROUP BY 1 HAVING count(*) > 1`, change one of each pair, and restart.

## Deploy (Dokploy)
The `Dockerfile` builds both packages and runs `node server/dist/main.js` as the `node` user. Keep one volume
mounted at `/data`. `docker-compose.yml` is the same setup for a plain Docker host.

1. In Dokploy, project `prima` has a Compose service from `Rezasz/prima-lead-desk` (branch `main`) with compose path
   `./docker-compose.prod.yml`. It builds the Dockerfile, joins `dokploy-network`, and is routed by Traefik labels
   (HTTPS, with an HTTP→HTTPS redirect). It publishes no host ports.
2. Under Environment, set every variable from the table plus `PUBLIC_HOST=prima.qualibot.pro`. The compose file
   fixes `NODE_ENV=production`, `PORT=3000` and `DATA_DIR=/data`.
3. The named volume `prima-lead-desk-data` holds `/data`. Losing it means relinking WhatsApp and losing every
   lead.
4. Point the portals' webhooks at `https://prima.qualibot.pro/webhooks/bayut` and `/webhooks/propertyfinder`, each
   with its secret.

## Staff sign-in
- An admin issues a temporary password from Team (the lock button on a member's card). It is shown once, and issuing
  it signs the member out everywhere. An admin cannot issue one to themselves.
- The first sign-in must set a new password before anything else works, PIN sign-ins included: at least 12
  characters and at most 72 bytes, not the temporary one, and not containing the part of the email before the @
  when that part is 4 characters or longer.
- 5 wrong passwords lock the account for 15 minutes. 3 lockouts within 24 hours void the password until an admin
  issues a new one.
- There is no email reset: an admin issues a new temporary password.

## Linking WhatsApp
- **Business number (admin):** sign in as an admin (email and password), or with Owner sign-in, then go to Settings → My WhatsApp → Link WhatsApp. On the
  business phone, open WhatsApp → Settings → Linked devices → Link a device, and scan the QR. The page warns if
  the scanned number is not `WA_BUSINESS_NUMBER`. Agents' PINs can only be sent once this link is up.
- **Staff (optional):** each staff member signs in with email and password, or with "Sign in with WhatsApp PIN",
  then links their own WhatsApp the same way. A staff link never sends, and nothing it sees is stored or logged.
- **Into conversations.** A WhatsApp message to the business number lands in Conversations beside text and email,
  through the same handlers. The business number, staff phones and ignored numbers are never recorded. A WhatsApp
  STOP is recorded but is not an opt-out: opt-outs are SMS and email only.
- **Fictional mode drops at the door.** In the demo, a number off the demo allowlist is dropped before anything is
  stored, downloaded or transcribed. Only a count by practice day, channel and reason is kept; admins see the last 14
  days at `GET /api/gate/drops`.
- **The assistant trigger.** A new inbound message starts one assistant turn per conversation, after a 6-second pause
  so a burst of messages is read together. On shutdown WhatsApp stops taking messages before the handlers drain.

## Text and email (mock channels)
The app sends and receives patient texts and emails through one enabled SMS and one enabled email provider in the
integrations store; each has an API key and a webhook secret, sealed with `SETTINGS_KEY`. `SEED_CONNECTORS=mocks`
creates the two mock providers at boot. A change through the integrations API applies at once.
- **Sending** reaches the provider only through the connectors' safe fetch (no redirects, answers up to 2 MB, 10 s).
  A reply email threads on the patient's last message: its subject is "Re: " and their subject, cleaned of line
  breaks and control characters and at most 200 characters, and only well-formed Message-IDs go into `In-Reply-To`
  and `References`.
- **Webhooks** `POST /webhooks/sms/mock` and `POST /webhooks/email/mock` take no session. Each event must be signed
  with the provider's webhook secret over the raw body, within 5 minutes, and an event id is acted on once. An
  inbound message opens or joins the patient's conversation; one sent to another number or address, or from the
  practice's own, is dropped. Delivery statuses only move forward, and a status for a message not stored yet is
  answered 409 for 30 seconds, so the provider retries. Each path takes 600 requests a minute per IP and bodies up
  to 256 KB.
- **Inbound handlers** run in order, one message at a time per conversation. Each gets 120 seconds; on shutdown the
  app waits at most 10 seconds for them, then stops them.

## Send gate
Every message to a patient goes through one gate, `server/src/gate/`: a staff reply, the assistant, a workflow or an
offer. The gate decides, reserves, sends through the channel's provider and records the outcome. Nothing else calls a
provider's `send`, and a scan test enforces this.

It runs these checks in order, and the first that fails blocks the message:
1. The message must be for a patient conversation with a valid address, on a channel that has a provider.
2. In fictional-data mode, WhatsApp goes only to numbers on the demo allowlist, replies included.
3. A message counts as a reply only when the patient wrote within 24 hours and after the last message sent. Anything
   else is proactive.
4. An address opted out on that channel gets no proactive message. It gets a reply only to a message it wrote after
   opting out; the opt-out confirmation is the one exception.
5. "Pause all outreach" blocks proactive messages.
6. Proactive messages wait for the send window: Monday to Friday 08:00–19:00 and Saturday 09:00–13:00, practice time,
   never on Sundays or holidays.
7. The assistant sends at most 20 messages in a conversation since it opened or last had a staff message.
8. Each patient gets at most 1 proactive message per practice day and 3 in 7 days, across workflows and channels.
9. Each workflow sends at most its daily batch cap, 50 by default.

All checks and the reservation run in one transaction, so two sends cannot take the same last slot.

**Opt-outs.** A text or email opts that channel and address out when either of these is an opt-out word:
- its first paragraph;
- for an email, its subject without `Re:`/`Fwd:`.

The opt-out words are STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPTOUT, OPT-OUT and BAJA. They count with
any amount of punctuation, symbols or invisible characters around them. A combining mark or variation selector inside
the word (`STOP̶`) makes it a different word.

An opt-out then does three things:
- it writes the opt-out to Dentrix for the whole household, retried every 10 minutes while Dentrix is down;
- it sends one confirmation, which also gives the office's number for changing a visit;
- START, UNSTOP, YES or ALTA later opts the address back in.

**Admin routes.** All four kinds of change are audited, and the phone never goes in the audit:
- `GET /api/gate` shows the pause state, the batch caps and the allowlist;
- `POST /api/gate/outreach/pause` and `/resume`;
- `POST /api/gate/demo-allowlist`;
- `DELETE /api/gate/demo-allowlist/:phone`.

**After a restart.** A send whose process stopped before the provider answered stays `reserved`. When the server
starts, before any background job runs, every such send is marked failed with reason `unavailable`, and its message
reads failed. The day's cap stays taken, and a repeat of its key still sends nothing.

Logs, `send_log` and audit rows carry ids, reasons and counts only.

## Inbox (API)
The server side of the inbox; the screens come next. Every route needs a signed-in staff member, except that the
break-glass owner may read the list and open a thread. Every write answers the owner 403 and changes nothing, and
the send gate refuses any send authored as the owner.
- `GET /api/inbox` lists patient conversations and operations items in three views: `all` (the default), `mine` and
  `unassigned`. It shows open items unless a status is given, and filters by status, kind, team and label. Urgent
  comes first, then the soonest promise, then the latest activity. Pages hold 1–100 items (50 by default) and follow a
  cursor that stays stable while new messages arrive. Each page carries the open count per view.
- `q` matches the patient's name, accents and case ignored, or with 4 or more digits the phone's digits. It never
  searches message text.
- `GET /api/inbox/:id` is one thread: messages, notes, drafts, call turns and events, oldest first, paged back with
  `before`. Opening a thread is audited at most once per staff member and conversation every 10 minutes. A staff
  member's list reads are never audited; the owner's are, at most once every 10 minutes.
- The actions are `POST /api/inbox/:id/…`: `reply`, `notes`, `drafts/:messageId/approve` and `/discard`, `assign`,
  `team`, `labels`, `priority`, `status`, `assistant` (on, off, or paused for 1–10080 minutes) and `patient`.
- A reply and an approved draft go through the send gate as the staff member, with the request's `client_ref` as the
  key. A blocked reply answers 200 with the gate's decision and sends nothing. A note never reaches a patient.
- A draft is settled once (409 `draft_settled`) and reads sent only when its own send went out. Approving with a
  `client_ref` the gate has already seen is a 400 and leaves the draft pending. After a blocked or failed approval,
  approve again with a new key.
- Resolving waits until no draft awaits approval (409 `pending_draft`).
- Linking a patient is audited with both patient ids and the identity it sets. A link is verified only on an SMS or
  WhatsApp number on file for that patient alone. A number several patients share, a number not on file, voice,
  email, web chat, social and forms link the patient unverified, so the assistant does not act for them on the
  link alone.

## Assistant actions
Everything the assistant can do to a conversation, a patient record or a visit is one catalog of actions in
`server/src/actions/`. Each action says whether it reads or writes and which channel and identity tier it needs. It
validates its input and can run dry. The model never passes a patient id: every action works on the conversation's
own patient.
- **Any conversation:** add a note or a label, set the priority, hand off to a team, check an insurance carrier, and
  find times.
- **A phone thread** (SMS, WhatsApp, voice): register a new patient from an unknown number, at most once per number per
  practice day, and verify identity.
- **Email, web chat, social and forms:** text the number on file. The answer is the same whether or not the number is
  on file.
- **A verified patient:** the patient overview; booking, moving, cancelling and confirming visits; and the waitlist. A
  records request also needs the last name and date of birth confirmed in the last 30 minutes.

**Identity.**
- On a phone channel, a number on file for one patient links that patient as verified.
- A number a household shares stays unverified until a name and the date of birth match exactly one member. The pick
  lasts while the patient keeps writing within 30 minutes of each message, and never past the practice day.
- Other channels are never linked automatically.
- Three wrong answers in a practice day lock the number on its SMS, WhatsApp and voice threads until the next day. A
  failed answer never says which field was wrong.

**Booking.**
- `find_slots` offers at most three times. Each is a signed slot id, valid for 30 minutes and bound to the conversation
  and the visit type.
- Booking checks the signature, re-reads Dentrix against the scheduling rules, and writes once per slot, so a retry
  never books twice.
- A booking or a confirm is reported only when Dentrix then reads the visit scheduled or confirmed.

**What the model sees.**
- The overview gives the first name, upcoming visits, the last visit, recall, open treatment as descriptions, the
  insurance carrier and plan, preferences, and whether there is a balance or a medical alert.
- It never gives amounts, notes, alert details, the date of birth, the address, phone, email or member id.
- A trace keeps the argument keys from the action's schema, and their values only when they parse. It masks dates of
  birth and phones, and counts other keys without naming them.
- Logs carry ids and error classes only.

**Dry run.** Every check runs, including fresh reads from Dentrix. No write, send, event or conversation change happens.

## Manual test (real phones)
1. Link the business number. Create a staff member and check the PIN arrives on WhatsApp. Sign in as them. Issue
   them a temporary password from Team, sign in with it, and set a new one.

Lead Desk's lead-flow checks went with its leads core (FD-92); the assistant's come with FD-30 and FD-36. Lead
Desk's LD-1 follow-ups list more phone checks: QR rotation, logout and Relink, restoring after a restart, and the
typing indicator.
## Desktop
The same app at the same address works on a laptop. Open https://prima.qualibot.pro in Chrome, Edge or Safari.
Under 1024 px it is the phone layout, unchanged. From 1024 px a navy sidebar replaces the bottom tabs.
## Connector tools (admin, API)
`GET /api/integrations/tools` lists the read tools of each enabled connector, with each tool's description and
parameters; write tools are never offered or callable. `POST /api/integrations/tools/call` runs one
(`{ name, arguments }`): at most 30 calls a minute, 30 seconds each. A bad body is answered 400 with the field names
only, never a value sent. Each call is audited as `connector.call` with the role and tool only, never the arguments
or the result. FD-83 gives these routes their screen; the old Playground went with FD-92.
## Schedule (admin)
Settings → Schedule (`/settings/schedule`) holds the rules the assistant and the front desk offer appointment times by.
- **Appointment types:** each type's name, length (15 to 240 minutes), provider, the blocks it may use, whether it is
  offered for online booking, its notice (up to 30 days) and a note, edited in place with one Save. A production type
  keeps the major production blocks for its own work. A save is audited as a settings change, by its key only.
- **Offers:** at most 3, and one provider's offers on one day at least 60 minutes apart. For a visit other than an
  emergency they follow the patient's stated preferences, then time outside the production blocks (for a type that
  is not a production type), then the earliest. Emergencies are offered today, then on the next open day, with the
  held reserve first on each day. Other types use a held reserve only after its release time.
- **Week template:** one row per provider, blocks shaded by kind (Major production, Restorative, Emergency reserve,
  Hygiene, Lunch), held reserves with their release time. It is kept in Dentrix; this page only shows it.
- Chair time and the template come from Dentrix through the `pms` connector. Without one, the template and the slot
  search (`POST /api/scheduling/slots`, any signed-in user) answer 503 `no_pms`.

## Patient records sync (admin)
The CRM keeps a local copy of Dentrix's patients, their visits (history and upcoming), treatment plans, balances and
providers, filled through the `pms` connector. Nothing is edited locally: an edit goes to Dentrix and comes back with
the next sync. Visit notes, patient notes, documents and the waitlist are not copied.
- **When it runs.** The first run after a `pms` connector exists is a full sync. After that, a full sync runs nightly at
  02:00 practice time (the demo clock applies); if another run holds the lock then, it is tried again each minute until
  it runs, once a night. An incremental sync reads Dentrix's change log every `CRM_SYNC_INTERVAL_MS`. One patient can
  also be refreshed on their own, at most once a minute.
  A patient's refresh also re-reads, 100 at a time, each scheduled or confirmed visit that Dentrix's overview left
  out, so a visit cancelled in Dentrix reads as cancelled within seconds. An answer that names another patient's visit
  or a visit not asked for writes nothing, and neither does a refresh stopped part way.
- **Safety.** One run at a time: a run that finds another waits up to 10 seconds, then answers `busy`. A full sync
  writes in one transaction and removes the rows Dentrix no longer lists, so readers never see half a sync and a failed
  full writes nothing. An incremental commits page by page, each after its fetches succeed; a failure leaves the cursor
  where it was, and the next run retries. Limits: 1,000 pages of each listing in a full sync, 10,000 pages of changes in
  an incremental, 15 minutes a run. Logs carry run kinds, counts, ids and error classes only.
- **Status and "sync now".** `GET /api/crm/sync` shows the last run, its counts and error class, and whether a `pms`
  connector is set. `POST /api/crm/sync` with `{ "kind": "full" }` or `{ "kind": "incremental" }` starts a run and
  answers 202, or 409 `sync_running` while one runs; each request is audited with its kind. Both are admin-only.
  Closing the app aborts a running sync: a full writes nothing, and an incremental keeps only the pages it finished.

## Patients
The patients API serves the CRM's copy of Dentrix to every signed-in user: staff, staff admins and the owner.
- **List.** `GET /api/patients` takes three parameters:
  - `q`: every word must match a name, email or phone; accents and case are ignored, and a phone matches in any format;
  - `filter`: `all`, `recall_due`, `overdue_90`, `balance_30`, `balance_60`, `balance_90`, `open_treatment`, `new`,
    `ahcccs_va` or `dormant`;
  - a cursor.

  Each row carries its labels, and `counts` gives each filter's total for the same search. A patient is dormant when
  active, with no completed visit in over 540 days and nothing booked. The last visit is the later of Dentrix's
  `last_visit` and the CRM's newest completed visit. A patient never seen is new, never dormant.
  The mock practice has 30 lapsed patients (last seen 541–1,000 days ago, nothing booked), and they are exactly the
  Dormant filter.
- **Record.** `GET /api/patients/:id` returns the record, with `/visits`, `/plans` and `/conversations` beside it.
  - Opening a record refreshes it from Dentrix, at most once a minute, and waits up to 2 seconds.
  - `fresh: false` means the copy shown is over 5 minutes old and the refresh did not finish in time.
- **Edits go to Dentrix.**
  - `PATCH /api/patients/:id` changes phone, email and contact preferences in Dentrix, then refreshes the copy. Names and
    date of birth change in Dentrix only (`dentrix_only`). A phone or email can be changed here but not cleared.
  - `POST /api/patients` creates a patient in Dentrix, or returns the one with the same name and date of birth. Send an
    `Idempotency-Key` header to make a retry safe.
- **The screen.** Workspace → Patients shows the list with a search box and each filter's count; a row opens the
  record panel, a sheet on a phone. The panel shows the record, visits, treatment plans and conversations. Edit
  changes phone, email and contact preferences; Add creates a patient, or opens the one Dentrix already has. When
  Dentrix changed the patient while the form was open, the form takes Dentrix's copy and keeps the fields you edited.
- **The patient page.** "Open full record" in the panel opens `/patients/:id`: the header card (born, insurance,
  contact preferences, a "Medical alert" tag with no details, Edit) beside upcoming visits, visit history (20 at a time),
  treatment plans with the open total, balance aging and conversations. Each section loads and fails on its own, with
  Retry, so one failure never blanks the page. Opening it reads the record once, which refreshes and audits it.
- **Audit.** Every record section viewed, every list (by filter, never the search text), every update (field names
  only) and every create is audited. An owner's view is audited as break-glass. Logs and errors carry ids and codes
  only.

## Notifications and the icon badge

Settings → This device → **Notifications on this device** → Turn on, then **Send a test**. Each phone or computer
is turned on separately and belongs to whoever is signed in on it (signing out stops it).
- iPhone: only for the app added to the Home Screen (Share → Add to Home Screen), iOS 16.4 or later.
- Today a device gets the test push; FD-51 adds report pushes to staff.
- The icon badge counts the signed-in member's open inbox items, Mine plus Unassigned (the owner sees Unassigned).
  It updates every 30 s while the app is open and with every notification.
- The push keys (VAPID) are generated on first use and kept in the database; no environment variable. The server
  only sends to Apple, Google, Mozilla and Microsoft push services, and logs only their host name.

## Voice notes

A patient's voice note on the business number is downloaded, turned into text with Whisper on the AI provider in use
(DeepInfra `openai/whisper-large-v3-turbo`, OpenAI `whisper-1`; same API key), and stored as
`[voice note] <transcript>`.
- Up to 3 minutes / 5 MB. Longer ones, failures and empty transcripts keep `[voice note]` and the patient is asked
  to type. A personal contact's voice notes are never downloaded; staff phones never are.
- Transcripts are never logged.

## Known gaps
- See `HANDOFF.md` → Needs you and Follow-ups.
