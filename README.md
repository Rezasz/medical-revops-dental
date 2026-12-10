# Medical RevOps (dental)

**Proprietary and confidential. © 2026 Aban Smart System LLC. All rights reserved.** This code and its design are the
exclusive property of Aban Smart System LLC; no use is permitted without its prior written permission. See
[Copyright and ownership](#copyright-and-ownership).

An AI front desk and practice-operations app for dental practices. It answers patients' texts, emails, chat and calls,
books and confirms visits, runs recall and other workflows on a schedule, and puts what needs a person on one Today
screen. The first install is **Atlantic Dental** (Phoenix), on **fictional patients only**. Dentrix and every other
outside system (SMS, email, voice, reviews, social, ads, eligibility, payers, referrals) is played by a second process,
the mocks, so the whole product runs on one machine with nothing but a language model key.

- Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`.
- Plan and task contracts: `docs/superpowers/plans/2026-11-10-medical-revops-dental.md`.
- State, open decisions and follow-ups: `HANDOFF.md`. How the parts fit: `docs/ARCHITECTURE.md`.
- The retired real-estate app this was rebuilt from is archived in `docs/archive/prima/`.

It is one Fastify service (the API, the staff app and the hosted website) with one SQLite file, a React staff app, and
the mocks as a second process from the same build. `server/` holds the services and `server/migrations/` the schema,
`web/` the React app (shared API types come from `server/src/contracts.ts` through the `@contracts` alias), and
`tests/` the end-to-end flows over the real services.

## Hard rules
- **Never push to Prima's repository, and never change the git remotes** (the remote `prima` has its push URL
  disabled): its `main` deploys another product's live app. `origin` is this product's own private repository. Push to
  `origin` and deploy only when the owner says so.
- **Fictional patients only.** No real patient data in the database, fixtures, logs or prompts. Real staff names appear
  only in the Atlantic install seed; tests use invented names.
- **Every outbound patient message goes through the send gate** (`server/src/gate/`). Nothing else calls a channel
  provider's `send`, and a scan test enforces it.
- **Logs, error bodies and the browser console carry ids and error-class names only.** Never patient details or message
  text.
- `server/src/mocks/` is a second process. App code never imports from it.

## Develop
You need Node 22.18 or later (the image runs 24.22.0) and pnpm 10.

```sh
pnpm install --frozen-lockfile --offline   # --offline only where the pnpm store is already filled; elsewhere drop it
pnpm -r build
```

Neither process loads `.env` by itself, so each is started with `--env-file`. Make `.env` from the example without its
`NODE_ENV=` line (a blank `NODE_ENV=` stops the app), then set the lines below it. Every other blank line stays blank:
the table in "Environment" says what each one does.

```sh
grep -v '^NODE_ENV=$' .env.example > .env && chmod 600 .env
```

```sh
# set these in .env (generate each secret with: openssl rand -hex 32)
ADMIN_USERNAME=owner
ADMIN_PASSWORD=<openssl rand -hex 16>
WA_BUSINESS_NUMBER=+16025550190
SESSION_SECRET=<openssl rand -hex 32>
SETTINGS_KEY=<openssl rand -base64 32>
PUBLIC_URL=http://localhost:3000
DATA_DIR=data
SEED_CONNECTORS=mocks
MOCKS_URL=http://localhost:4100
SIMULATOR_URL=http://localhost:4100/sim
MOCKS_DATA_DIR=data/mocks
MOCKS_APP_WEBHOOK_BASE=http://localhost:3000/webhooks
MOCKS_ADMIN_TOKEN=<openssl rand -hex 32>
MOCKS_SIMULATOR_TOKEN=<openssl rand -hex 32>
# and, each <openssl rand -hex 32>: MOCK_DENTRIX_TOKEN, MOCK_ELIGIBILITY_TOKEN, MOCK_PAYER_PORTAL_TOKEN,
# MOCK_REFERRAL_NETWORK_TOKEN, MOCK_REVIEWS_TOKEN, MOCK_REVIEWS_WEBHOOK_SECRET, MOCK_SOCIAL_TOKEN,
# MOCK_SOCIAL_WEBHOOK_SECRET, MOCK_VISIBILITY_TOKEN, MOCK_ADS_TOKEN, MOCK_ADS_WEBHOOK_SECRET, MOCK_SMS_API_KEY,
# MOCK_SMS_WEBHOOK_SECRET, MOCK_EMAIL_API_KEY, MOCK_EMAIL_WEBHOOK_SECRET, MOCK_VOICE_API_KEY, MOCK_VOICE_WEBHOOK_SECRET
```

Then start the two processes, each in its own terminal, from the repository root:

```sh
node --env-file=.env server/dist/mocks/main.js   # the mocks, on MOCKS_PORT (default 4100)
node --env-file=.env server/dist/main.js         # the API and web/dist, on PORT (default 3000)
```

- Open `http://localhost:3000` and use **Owner sign-in** with `ADMIN_USERNAME` and `ADMIN_PASSWORD`. A fresh install has
  the Atlantic staff (`INSTALL_PROFILE=atlantic`) with no passwords: an admin issues each a temporary one from Team.
- The patient simulator, where you play a patient, is at `http://localhost:4100/sim`. It is the mocks' page, so it
  needs the mocks running.
- A port taken on your machine (`ss -ltn` lists them on Linux, `lsof -nP -iTCP -sTCP:LISTEN` on macOS): set `PORT` and
  `MOCKS_PORT` in `.env`, and change `PUBLIC_URL`, `MOCKS_URL`, `SIMULATOR_URL` and `MOCKS_APP_WEBHOOK_BASE` to match.
- For web work, run `pnpm --filter web dev`; it proxies `/api` and `/webhooks` to `localhost:3000`, so the app must be
  running.
- `pnpm --filter server dev` watches the server source but loads no env file, so give it the env yourself.
- The visual sweep (`tests/visual/`) is run by hand, never by the gate, against a running app (give it the demo
  history first, for screens with content). It opens every screen in light and dark at 1440, 834 and 390 px, saves a
  PNG of each and measures sideways scroll, text contrast, tap targets and truncation:
  `SHOTS_ADMIN_EMAIL=… SHOTS_STAFF_EMAIL=… SHOTS_PASSWORD=… pnpm --filter tests shots --base http://localhost:3000 --out /abs/dir`.
  The two emails are invented staff with that password (never the owner); `CHROME_PATH` names a Chrome or Chromium
  if it is not in a default place, and `--list` prints the screens. It prints only paths, counts and ratios.
- The gate, before any change is called done: `pnpm -r typecheck && pnpm -r build && pnpm -r test`.
- One server test file: `pnpm --filter server exec vitest run <path>`; one web file: `pnpm --filter web exec vitest run <path>`.
- To check that the tests hold on another date, run a suite with the clock moved, for example
  `CLOCK_SHIFT_TO=2027-12-19T10:00:00.000Z NODE_OPTIONS=--import=file://$PWD/server/test/clock-shift.mjs pnpm --filter server exec vitest run`.
  A test that passes today and fails there depends on the real date (`server/test/clock-shift.mjs`). On a loaded
  machine, add `--testTimeout=120000` to that probe's command only: the probe slows date-heavy tests about 1.6 times,
  so a timeout there is not a date dependence, and only a failed assertion is. The flag never goes in a gate.

## Environment
The server refuses to start and names each missing or invalid variable, never a value. `.env` is never committed, and
`.env.example` ships blank apart from `DATA_MODE` and `INSTALL_PROFILE`. A blank optional line means unset. "Compose"
means `docker-compose.prod.yml` reads the key itself. "Both" means the app and the mocks read the same value. Secrets
of 32 or more characters: `openssl rand -hex 32`. A test (`server/src/deploy.test.ts`) keeps this table, `.env.example`
and the schemas in step.

| Variable | Read by | Required | Demo value | What it does |
|---|---|---|---|---|
| `PUBLIC_HOST` | compose | production only | `app.example.com` | The staff app's host name, no scheme. Compose fails without it |
| `CERT_RESOLVER` | compose | optional | blank (`letsencrypt`) | Traefik's certificate resolver for both hosts |
| `MOCKS_TUNNEL_PORT` | compose | optional | blank (14100) | The host loopback port the mocks are published on, for an SSH tunnel. Check it is free first |
| `NODE_ENV` | app | yes, in production | `production` | Secure cookies and one trusted proxy hop. Compose pins it. Never blank: delete the line instead |
| `PORT` | app | optional | blank (3000) | HTTP port. Compose pins 3000 |
| `HOST` | app | optional | blank (0.0.0.0) | The address to listen on. Compose pins 0.0.0.0 |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | app | yes | `owner`, a long random password | The owner's break-glass sign-in (the "Owner sign-in" link). The owner is never a staff member |
| `WA_BUSINESS_NUMBER` | app | yes | `+16025550190` | E.164, the dedicated business WhatsApp number that Settings links |
| `SESSION_SECRET` | app | yes | `openssl rand -hex 32` | At least 32 characters. Signs session cookies |
| `SETTINGS_KEY` | app | yes | `openssl rand -base64 32` | Base64 of exactly 32 bytes. Seals the secrets kept in Integrations. Changing or losing it makes them unreadable |
| `PUBLIC_URL` | app | yes | `http://localhost:3000` | The staff app's URL. On the server compose pins it to `https://<PUBLIC_HOST>` |
| `SITE_HOST` | app, compose | production only (compose requires it) | `site.app.example.com` | The hosted website's host name only (no scheme or port). Blank means `site.` plus `PUBLIC_URL`'s host. It must differ from it |
| `DATA_DIR` | app | yes | `data` (`/data` in Docker) | Holds `lead-desk.sqlite`, `wa-auth/` and the push keys |
| `WEB_DIST` | app | optional | blank (`../web/dist`) | The built web files. Docker sets `/app/web/dist` |
| `OPENAI_API_KEY`, `DEEPINFRA_API_KEY` | app | optional, first boot only | your own key, never committed | Each key set is sealed into Settings › Integrations once. Afterwards the store is read and these never are |
| `LLM_PROVIDER`, `LLM_MODEL` | app | optional, first boot only | `deepinfra`, `google/gemini-3.1-flash-lite` | Seed each text task's model (`openai` or `deepinfra`). Afterwards choose them in Integrations |
| `CONNECTOR_HOST_ALLOWLIST` | app | optional | blank | Comma-separated `host:port` a connector may reach although it is internal. Every other connector host must resolve to public addresses only |
| `SEED_CONNECTORS` | app | optional | `mocks` | `none` (default) or `mocks`. `mocks` creates a connector for each mock at boot, once per role, and lets the app reach `MOCKS_URL`'s host and port |
| `MOCKS_URL` | app | with `SEED_CONNECTORS=mocks` | `http://localhost:4100` (`http://mocks:4100` in compose) | Where the app reaches the mocks |
| `SIMULATOR_URL` | app | optional | `http://localhost:4100/sim` (production: the tunnel, `http://127.0.0.1:14100/sim`) | An address your browser can reach, for the Help page's "Chat as a patient". Served only in fictional mode. Blank leaves the button off |
| `SUPPORT_EMAIL` | app | optional | `support@example.com` | Where the Help page's "Contact support" writes. Blank disables the button |
| `DATA_MODE` | app | optional | `fictional` | The only value this build supports; the app holds fictional patients only. Blank means `fictional` |
| `AI_PAUSE_HOURS` | app | optional | blank (12) | How long the assistant stays quiet after staff step into a thread |
| `CRM_SYNC_INTERVAL_MS` | app | optional | blank (300000) | How often the CRM reads Dentrix's change log; at least 60000 |
| `INSTALL_PROFILE` | app | optional | `atlantic` | `atlantic` adds Atlantic Dental's staff (no passwords) at every boot, idempotently; `none` (default) adds nothing |
| `DEMO_HISTORY` | app | optional | `on` | `on` (default) writes 91 days of past activity on fictional patients, once, after the CRM's first full sync on an `atlantic` install; `off` never does |
| `DEMO_HISTORY_SEED` | app | optional | `20261110` | A whole number from 0 to 4294967295. The same seed gives the same history |
| `MOCKS_PORT` | mocks | optional | blank (4100) | The mocks' port. Compose pins 4100 |
| `MOCKS_HOST` | mocks | optional | blank (0.0.0.0) | An IP address to listen on, never a name. Compose pins 0.0.0.0 |
| `MOCKS_DATA_DIR` | mocks | yes | `data/mocks` (`/mocks-data` in Docker) | Holds `mocks.sqlite`, which is disposable |
| `MOCKS_ADMIN_TOKEN` | both | yes | `openssl rand -hex 32` | At least 32 characters. The same value for both: Play the night uses it to move the mocks' clock |
| `MOCKS_SEED` | mocks | optional | blank (20261110) | An integer that seeds the mocks' practice |
| `MOCKS_TIME_ZONE` | mocks | optional | blank (`America/Phoenix`) | An IANA time zone |
| `MOCKS_PUBLIC_URL` | mocks | optional | blank (`http://localhost:<MOCKS_PORT>`); `http://127.0.0.1:4100` (production: `http://127.0.0.1:14100`) | Where a person reaches the mocks' pages. Compose pins it |
| `MOCKS_APP_WEBHOOK_BASE` | mocks | optional | `http://localhost:3000/webhooks` (`http://app:3000/webhooks` in compose) | Where the mocks post signed inbound messages and delivery statuses. Blank sends none |
| `MOCKS_SIMULATOR_TOKEN` | mocks | yes | `openssl rand -hex 32` | The patient simulator's and appointment book's API token. Their pages need none |
| `MOCK_DENTRIX_TOKEN` | both | yes | `openssl rand -hex 32` | The mock Dentrix server's bearer token. The app reads it with `SEED_CONNECTORS=mocks` |
| `MOCK_SMS_API_KEY`, `MOCK_SMS_WEBHOOK_SECRET`, `MOCK_EMAIL_API_KEY`, `MOCK_EMAIL_WEBHOOK_SECRET` | both | yes | `openssl rand -hex 32` each | The mock SMS and email providers' keys and webhook secrets. Required by the app with `SEED_CONNECTORS=mocks` |
| `MOCK_VOICE_API_KEY`, `MOCK_VOICE_WEBHOOK_SECRET` | both | yes | `openssl rand -hex 32` each | The mock voice provider's key and webhook secret. The mocks refuse to start without them |
| `MOCK_ELIGIBILITY_TOKEN`, `MOCK_PAYER_PORTAL_TOKEN`, `MOCK_REFERRAL_NETWORK_TOKEN` | both | yes | `openssl rand -hex 32` each | Bearer tokens of the mock eligibility clearinghouse, payer portals and referral network. A token blank in the app seeds no connector for its role |
| `MOCK_REVIEWS_TOKEN`, `MOCK_REVIEWS_WEBHOOK_SECRET` | both | yes | `openssl rand -hex 32` each | The mock review platforms' bearer token and the secret that signs their webhooks |
| `MOCK_VISIBILITY_TOKEN` | both | yes | `openssl rand -hex 32` | The mock search-visibility provider's bearer token |
| `MOCK_SOCIAL_TOKEN`, `MOCK_SOCIAL_WEBHOOK_SECRET` | both | yes | `openssl rand -hex 32` each | The mock social networks' bearer token and webhook secret |
| `MOCK_ADS_TOKEN`, `MOCK_ADS_WEBHOOK_SECRET` | both | yes | `openssl rand -hex 32` each | The mock ad platforms' bearer token and the secret that signs their ad-lead webhooks |

If boot stops at migration 008 with `UNIQUE constraint failed: index 'agents_email_unique'`, two staff emails differ only
in case (the database is left at 007): find them with
`SELECT lower(email), count(*) FROM agents GROUP BY 1 HAVING count(*) > 1`, change one of each pair, and restart.

## Demos
- `docs/demo-1.md`: the AI front desk's three moments ("I need a cleaning", "I broke a tooth", "How much will the crown
  cost?") and the Playground.
- `docs/demo-2.md`: Play the night, the morning's three items, workflows, the command bar, Pause all outreach and demo
  time.
- **Demo history.** With `DEMO_HISTORY=on`, the first boot after the CRM's first full sync on an `atlantic` install in
  fictional mode writes 91 days of past activity, so the reports and Today have something to show. To make it again
  with the app stopped, run `node --env-file=.env server/dist/demo/history/cli.js` after a build (`--days` and `--seed` are
  optional).
- **Reset demo.** Settings › Demo data › Reset demo reseeds the mocks, clears the app's activity, resyncs from Dentrix
  and brings demo time back to real time. Only staff admins in fictional mode see it, it waits for a typed `RESET`, and
  the app shows a maintenance screen while it runs. It will not start while Play the night or a history run is going.
  It is audited, and by default it then writes the history again.

## Features
The staff app's sections, each with its help article in the app (`/help/<slug>`).
- **Look.** The Aegean palette in light and dark: a navy sidebar, Aegean blue for every action, sky highlights and a
  whitewash-stone page. One red marks what needs a person (waiting counts, overdue reply clocks, new hand-offs,
  urgent); errors keep their own red. The tokens are in `web/src/styles.css`, held to WCAG AA by `web/src/brand.test.ts`.
- **Inbox.** One list for texts, email, web chat, social, forms and calls, with views Mine, Unassigned and All,
  assignment, teams, labels, notes and macros. Staff reply through the send gate, and the assistant's drafts can wait
  for approval. See [the inbox, day to day](/help/inbox-day-to-day), [labels and macros](/help/labels-and-macros),
  [teams and handoffs](/help/teams-and-handoffs), [reply-time promises](/help/reply-time-promises) and
  [auto, draft or a person](/help/auto-draft-human).
- **Assistant.** It answers as the practice, with a name and greetings you write, from your documents and the
  practice's details. It acts only through one catalog of actions: it books, moves and confirms visits against
  Dentrix's schedule, checks insurance and hands off to a team. It never sees a date of birth, an amount or an alert's
  detail. It books or moves a visit only to a time the patient read in its latest reply, so it offers times first and
  books on the patient's pick. A reply that says a visit was booked, moved or cancelled when nothing was is blocked,
  judged against the patient's real visits. A thread keeps its scenario for follow-ups (a name and date of birth, "1st
  one") until the work completes, a person writes, or 24 hours pass. A first text in Spanish gets the Spanish greeting.
  Scenarios, guardrails, the Playground and test suites are how you shape and prove it. See
  [name and greetings](/help/name-and-greetings), [teach it from your documents](/help/practice-documents),
  [the rules it never breaks](/help/guardrails), [write a scenario](/help/write-a-scenario),
  [the Playground](/help/playground) and [test suites](/help/test-suites).
- **Workflows.** Work that runs itself: recall and the other cadences reach patients first, on a schedule, inside the
  send window and the daily caps. See [Recall and the other workflows](/help/recall).
- **Exceptions.** What needs a person, as cards on Today, each with a ready action form (a callback, an approval, a
  confirmation) and a diagram of how it arose. "Good morning, 3 items need you" is this list.
- **Calls.** A voice agent answers the phone with the same scenarios and guardrails, with a call list and transcripts,
  call-backs, hand-logged staff calls and coverage hours. See [answer the phone](/help/phone-line) and
  [callback hours](/help/callback-hours).
- **Website.** A hosted public site on its own host name, with a chat bubble and online booking, edited from the
  staff app. See [put chat on your website](/help/website-chat) and [website bubbles](/help/website-bubbles).
- **Reputation.** Review platforms, mentions and follow-ups, and a review link with no gating. See
  [your review link](/help/review-link).
- **Content.** Social posts and other content for the practice: items wait in an approval list (approve, or send back with
  a note), then go on a calendar.
- **Campaigns and ads.** Paid ad campaigns with their spend and cost per lead, ad-lead webhooks into the inbox, and
  live-chat triggers on the website.
- **Reports.** Live operations, the practice's key figures, and the morning huddle prepared before the day starts. See
  [read your reports](/help/reports).
- **Setup.** A checklist for admins (channels, teaching the assistant, scenarios, routing, outreach, proof), the
  schedule's rules, practice details and hours, and the in-app help centre. Its 42 articles are markdown files in
  `web/src/features/help/articles/`, in nine groups: Start here, the checklist's six steps, Run the day and Look things up.
  Text only, with no screenshots; a link names a route the reader can open. See [practice details and hours](/help/practice-details).
- **Integrations.** Channels and practice systems in one place, sealed with `SETTINGS_KEY`: each connector's status,
  its tools and its keys, and the models for each text task. See [connect Dentrix](/help/connect-dentrix) and
  [connect texts and email](/help/texts-and-email).
- **Phones and the installed app.** The staff app is a PWA that works on a phone and a laptop (a sidebar from 1024 px).
  Notifications are turned on per device under Settings › This device, and the icon badge counts the member's open
  inbox items. The service worker, installing the app and push need an HTTPS host on a real domain.

## Security
- **Secrets are sealed** with `SETTINGS_KEY` (AES-256-GCM). Changing or losing it makes every stored secret unreadable:
  set them again in Settings › Integrations. The owner's password is compared as SHA-256 digests.
- **One trusted proxy hop** (`server/src/app.ts`): in production the app trusts exactly one proxy, and publishes no
  host port, so Traefik is the only way in.
- **One app process per database file.** Never scale `app` past one: SQLite has one writer.
- **The mocks refuse to boot** without each module's token and secret of 32 or more characters. The table above lists
  them. The mocks' container never holds the app's secrets (`SETTINGS_KEY`, `SESSION_SECRET`, `ADMIN_PASSWORD`), and
  its one published port is on loopback.
- **WhatsApp has no BAA.** In fictional mode the send gate lets WhatsApp reach only numbers on the demo allowlist.
  Before a real practice's data, WhatsApp needs a business associate agreement the product does not have.
- **Real texts are on the demo allowlist too.** In fictional mode, while a real SMS provider (Twilio or Infobip) holds the SMS
  channel, the send gate texts only numbers on the demo allowlist, and a text from any other number is dropped and
  counted, never recorded or answered. Twilio's webhooks are authenticated by `X-Twilio-Signature` alone (403
  otherwise). Infobip's are authenticated by the integration's webhook secret alone, as a Basic password or as the body's
  HMAC-SHA256 in `X-Hub-Signature` (403 otherwise). With the mock SMS channel nothing changes.
- **Sign-in.** An admin issues a temporary password from Team (shown once, signing the member out everywhere). The
  first sign-in sets a new one of at least 12 characters. Five wrong passwords lock the account for 15 minutes, and
  three lockouts in 24 hours void the password until an admin issues a new one. There is no email reset.

## Deploy
The app and the mocks run from one image (`Dockerfile`, Node 24.22.0) as two Docker Compose services.
`docker-compose.prod.yml` adds Traefik routing and is what a Dokploy compose project runs; `docker-compose.yml` is the
same two services for a plain Docker host, on `127.0.0.1:3000` and `127.0.0.1:4100`.

1. Create a Dokploy compose project from this repository, branch `main`, with compose path `./docker-compose.prod.yml`.
   Leave auto-deploy off: each push and deploy waits for the owner's go.
2. Point DNS A records at the server for `PUBLIC_HOST` (the staff app) and `SITE_HOST` (the hosted website, normally
   `site.<the app's domain>`). The website is a second DNS name on the same app service, never a path on the app host.
3. Under Environment, paste `.env.example` and fill it. `PUBLIC_HOST`, `SITE_HOST` and every mocks secret are required:
   compose refuses to start without them, naming the key. Compose pins `NODE_ENV`, `PORT`, `DATA_DIR` and the mocks'
   wiring, and `PUBLIC_URL` to `https://<PUBLIC_HOST>`. Set `SIMULATOR_URL` to the tunnel's address
   (`http://127.0.0.1:14100/sim`).
4. Deploy. The app is healthy when `/api/health` answers, and the mocks when `/health` does. The app boots without the
   mocks, and its connectors retry.
5. Reach the simulator, the appointment book and the pay pages through an SSH tunnel to the mocks, which publish only
   on the host's loopback: `ssh -L 14100:127.0.0.1:14100 <host alias>`, then open `http://127.0.0.1:14100/sim`. On a
   shared host check first that `MOCKS_TUNNEL_PORT` (14100) is free.

The volume `medical-revops-data` holds `/data` (`lead-desk.sqlite`, `wa-auth/`, the push keys): the database file keeps
its first name so that an existing data folder is still found. Losing it means relinking WhatsApp and losing every
conversation. `medical-revops-mocks` holds `mocks.sqlite`, which is disposable. The deployment as it stands, its
hosts and its open items are in `HANDOFF.md`.

Two settings in front of the app matter once real patients use it:
- **The proxy's access log must not keep query strings.** The patient search sends a name or phone digits in `?q=`. The
  app's own logger already strips them, so only a proxy that logs the whole URL would store them.
- **A CDN in front of the site host keeps `/widget` cached for 60 seconds or less.** The widget page is served with
  `max-age=60`, and its frame-ancestors come from settings, so a longer cache would show an old list of allowed sites.

A real voice provider or ads platform is one `PROVIDERS` line plus an adapter.

**Real texts through Twilio (FD-154).** For a live demo where people text the practice from their own US phones:
1. In Settings › Integrations › Channels, turn off **Mock SMS** (one channel holds SMS at a time), then add
   **Twilio SMS**: Account SID (`AC…`), From number (the Twilio number, E.164, such as `+16025550100`), and optionally a
   Messaging Service SID (`MG…`, which then sends in place of the From number). Set its **Auth Token** in the row's
   secret field: it is sealed and never shown again. **Test** reads the account (`GET /Accounts/{Sid}.json`) and sends
   nothing. Then turn the row on. Turning it off and Mock SMS back on returns to the mock.
2. On the Twilio number, under Messaging, set "A message comes in" to `https://<PUBLIC_HOST>/webhooks/twilio/sms`
   (HTTP POST). Each sent text asks Twilio to post its status to `https://<PUBLIC_HOST>/webhooks/twilio/sms/status`, so
   nothing is set for that. The signature is checked over `PUBLIC_URL` and the path, so the URL on the number must
   start with `PUBLIC_URL` exactly.
3. Put each demo phone on the demo allowlist: **Settings › Demo phone numbers** (admins, demo installs), one number per
   line with an optional label after it; US numbers need no +1. In fictional mode no other number is texted, and texts
   from other numbers are dropped. A Reset demo keeps the list, so clear it after a demo.
- US carriers filter texts from a long code that is not **10DLC-registered**, or a toll-free number that is not
  **toll-free-verified**: such a text shows in the thread as "Not delivered", and the log line `webhook handled` carries
  `twilio_code: 30034` (or 30032 for toll-free).
- A Twilio **trial account** texts only numbers verified in its console, and puts "Sent from your Twilio trial account"
  before every text. The connector's Test says "(Trial)" when the account is one.

**Real texts through Infobip (FD-155), Twilio's fallback.** One SMS channel holds SMS at a time, so switching is turning
one row off and the other on, in Settings › Integrations › Channels. Mock SMS, Twilio SMS and Infobip SMS each keep their
settings while off.
1. Generate a **webhook secret** of at least 16 characters, such as `openssl rand -hex 24`. A shorter one authenticates
   nothing. It goes into both the app and Infobip's portal.
2. In Settings › Integrations › Channels, turn off **Mock SMS** and **Twilio SMS**, then add **Infobip SMS**:
   - **Base URL**: `https://api.infobip.com`, or the account's own `https://<id>.api.infobip.com` shown on the portal's
     API page. Nothing else is accepted, and https only.
   - **From number**: the Infobip number in E.164, such as `+12036330100`.
   - **API key**: the portal's API key, sealed and never shown again. It needs the SMS scopes. **Test** reads one line of
     the SMS logs (`GET /sms/3/logs?limit=1`) and sends nothing. "Key lacks SMS permission" means a 403 there.
   - **Webhook secret**: the secret from step 1.

   Then turn the row on.
3. In Infobip's portal, **Developer Tools › Subscriptions Management**:
   - Under **Security settings** (authentication settings), create one, either:
     - **Basic** (recommended for a first run): any username, password = the webhook secret. It is unambiguous, and the
       secret travels only over TLS; or
     - **HMAC**: algorithm `HMAC_SHA_256`, secret key = the webhook secret, and keep the signature header at its
       default, `X-Hub-Signature` (the app reads only that one). Infobip does not document the signature's encoding, so
       HMAC stays unverified until a real request is captured; the app accepts hex and base64.
   - Under **Notification profiles**, create two with that security setting: `medrev-inbound`, with the webhook URL
     `https://<PUBLIC_HOST>/webhooks/infobip/sms`, and `medrev-status`, with `https://<PUBLIC_HOST>/webhooks/infobip/sms/status`.
     `medrev-status` must stay a **standalone** profile: link it to no subscription. Each text the app sends names its
     URL as the `notifyUrl`, and Infobip matches that only against standalone profiles; a report that matches none
     arrives unauthenticated and is refused (403), and every text stays "Sent". The URL must match exactly.
   - Under **Subscriptions**, create one for channel **SMS**, event **Inbound message**, profile `medrev-inbound`,
     format the default (`MO_JSON_2`). Create no subscription for delivery reports.
4. In **Numbers**, open the number, then **SMS › Inbound configuration › Apply subscription**, and pick the Inbound
   message subscription.
5. Put each demo phone on the demo allowlist, as for Twilio.
6. After the first demo text to an allowlisted phone, the logs show `outcome: delivery_moved` for `type: sms.status`, and no
   `webhook refused` follows it. If one does, `invalid_signature` means, by route (the request line with the same
   `reqId` names it):
   - `/webhooks/infobip/sms` refused: the inbound profile's security setting is wrong. Switch it to Basic.
   - `/webhooks/infobip/sms/status` refused: `medrev-status` is missing, linked to a subscription, or its URL differs
     from `PUBLIC_URL` + `/webhooks/infobip/sms/status`.
- An Infobip **free trial** texts only the number verified at sign-up. A text to any other number is refused
  (`REJECTED_DESTINATION_NOT_REGISTERED`). It shows in the thread as "Not delivered", and the log line `channel send
  failed` carries `infobip_error: REJECTED_DESTINATION_NOT_REGISTERED`. A delivery report that fails (UNDELIVERABLE,
  REJECTED or EXPIRED) shows the same way, and its log line carries Infobip's numeric `infobip_error`.
- US numbers are 10DLC here too: an unregistered campaign's texts are filtered by carriers.
- To switch back to Twilio, turn Infobip SMS off and Twilio SMS on. Infobip's webhooks then answer 404.

Dentrix itself is reached through a connector (an MCP server): the mock is the stand-in until a real one is set
up in Integrations.

### Windows machine (demo install)
`scripts/windows/install-medrev.ps1` sets up a plain Windows host end to end: WSL2, Docker Desktop and Git (with the
reboot they need), the clone at `C:\apps\medical-revops-dental`, a `.env` with generated secrets (the owner password
goes to `OWNER-LOGIN.txt` there), the build, and a health wait. Save the file and run it with PowerShell; running it
again updates the clone and restarts the containers. Sign-in works on `localhost` or over HTTPS only (production mode
sets Secure cookies): `-Domain app.example.com`, with DNS and ports 80/443 pointing at the machine, adds a Caddy proxy
with Let's Encrypt. `OWNER-LOGIN.txt`, the Caddy files and `.env` are git-ignored.

To check the image locally, with a filled `.env`: `docker compose up --build`, then `curl 127.0.0.1:3000/api/health`
and `curl 127.0.0.1:4100/health`.

## Known gaps
- The demo deployment runs on `medrev.qualibot.pro` (the staff app) and `site.medrev.qualibot.pro` (the website),
  with Let's Encrypt certificates. Push notifications are built but not yet tried on a phone against it.
- Since 2026-11-19 the live demo's SMS runs on Infobip (Mock SMS off), waiting on the portal's inbound subscription
  and the demo phones on the allowlist. While it does, the patient simulator's texts and Play the night get no SMS
  replies; turn Infobip SMS off and Mock SMS on in **Integrations › Channels** before demoing those.
- Every outside system is mocked: Dentrix, SMS, email, voice, reviews, social, ads, eligibility, payers and referrals.
- In the Playground a new number can't book: registration runs dry, and booking needs a verified patient. Demo a
  new patient's booking over real SMS or the patient simulator; an existing patient's booking and moves work there.
- Assistant setup has no field for the Spanish greetings yet: the Atlantic seed and the code's Spanish default supply
  them (a Reset demo loads the seed's).
- The app seals each mock channel's webhook signing secret at its first boot. If `MOCK_SMS_WEBHOOK_SECRET` (or the
  email or voice one) later changes in the deployment's environment, the mocks' signed texts are refused as
  `invalid_signature` and Play the night silently gets no replies. Replace the secret in **Integrations › Channels** with
  the environment's value (this happened on the live install after the domain move, and was restored on 2026-11-18).
  A real one is an adapter and a connector, written when a real practice installs. SMS can also be real, through
  Twilio or Infobip (see Deploy), on the demo allowlist only.
- WhatsApp has no BAA, so it stays on the demo allowlist.
- Real SMS needs 10DLC registration (or a verified toll-free number) before carriers deliver it. Twilio's fixtures in
  `server/test/fixtures/twilio/` are provisional, typed from its documentation, until real ones are captured. So are
  Infobip's, in `server/test/fixtures/infobip/`, and the encoding of its HMAC signature (hex and base64 are accepted).
- Infobip sends through its SMS API v2 (`/sms/2/text/advanced`), which its documentation calls legacy beside v3.
- A Twilio status that arrives before the send gate has stored the message's SID is logged and dropped, not retried.
- On a phone (390 px wide) every button and stand-alone link is 44 px or taller. What is left under it is the links
  inside a sentence (the Reports note and a help article's "Related" line), which WCAG 2.5.5 exempts.
- The rest are in `HANDOFF.md`, under Needs you and Follow-ups.

## Copyright and ownership

© 2026 Aban Smart System LLC. All rights reserved.

Medical RevOps, including its source code, database schema, prompts, workflows, documentation, and its visual and product
design (screens, layouts, colour palette, brand marks, icons and copy), is the exclusive property of Aban Smart System LLC
and is protected by copyright and other intellectual-property laws.

No licence is granted. Unless Aban Smart System LLC gives prior written permission, no one may use, copy, modify, adapt,
translate, distribute, publish, sublicense, sell, or create derivative works from any part of this code or design, in
whole or in part, in any form or medium, or use it to build or train a similar product. Access to this repository does
not grant any right to use it.

Any unauthorised use is an infringement of Aban Smart System LLC's rights and may lead to civil and criminal
proceedings. To ask for permission, contact Aban Smart System LLC.

The same terms are in [`LICENSE`](LICENSE).
