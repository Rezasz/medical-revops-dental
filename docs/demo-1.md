# Demo 1: the AI front desk

This runbook shows Demo 1 on your own computer: an AI front desk for Atlantic Dental (Phoenix) that answers patients'
texts. All patients are fictional, and Dentrix and the SMS provider are played by a second process, the mocks. You need
the repository and nothing else. The language model is the only outside service.

It shows three moments, each from a phone:

1. **"I need a cleaning"**: the assistant offers only a hygienist's times and books one into the hygiene column.
2. **"I broke a tooth"**: the assistant screens without diagnosing, one question at a time, and books the doctor's
   emergency reserve.
3. **"How much will the crown cost?"**: the patient gets the money message and Billing's callback times. Billing sees it
   on Today under Needs a person, with a 15-minute clock, and a staff reply closes it.

Then the Playground runs the cleaning again, without touching Dentrix, the phone or Today.

`tests/e2e/demo1.test.ts` runs the same moments with a scripted model, from the same variables. If it passes, the build
works; this runbook adds the real model and a person's eyes.

## 1. Prerequisites, install and build

- Node 22.18 or later, pnpm 10 (`corepack enable` gives you the pinned one), and `openssl`.
- A computer and a phone on the same Wi-Fi. The phone opens the simulator, a fake phone in the browser, and Today.
- A DeepInfra API key for the language model.

From the repository's root:

```sh
pnpm install --frozen-lockfile
pnpm -r build
```

The build writes `server/dist/` (the app and the mocks) and `web/dist/` (the staff app, which the app serves).

## 2. The `.env` for both processes

Both processes read one `.env` file in the repository's root. Each process reads only its own lines. Copy this block
into `.env`:

```dotenv
# ── The app (node server/dist/main.js) ──
# development: plain-HTTP sign-in works on the phone (production needs HTTPS for its cookies)
NODE_ENV=development
PORT=3000
# the owner's break-glass sign-in: pick both
ADMIN_USERNAME=owner
ADMIN_PASSWORD=
# Demo 1 links no WhatsApp; any E.164 number in the fictional range
WA_BUSINESS_NUMBER=+16025550190
SESSION_SECRET=
# base64 of exactly 32 bytes: openssl rand -base64 32
SETTINGS_KEY=
PUBLIC_URL=http://localhost:3000
DATA_DIR=data/app
# paste your DeepInfra key here; never commit it
DEEPINFRA_API_KEY=
LLM_PROVIDER=deepinfra
LLM_MODEL=google/gemini-3.1-flash-lite
# connect the app to the mocks at boot
SEED_CONNECTORS=mocks
# 127.0.0.1, not localhost
MOCKS_URL=http://127.0.0.1:4100
INSTALL_PROFILE=atlantic

# ── Shared by both processes: the same value on each side ──
MOCK_DENTRIX_TOKEN=
MOCK_SMS_API_KEY=
MOCK_SMS_WEBHOOK_SECRET=
MOCK_EMAIL_API_KEY=
MOCK_EMAIL_WEBHOOK_SECRET=
# the mock voice provider; the mocks refuse to start without them
MOCK_VOICE_API_KEY=
MOCK_VOICE_WEBHOOK_SECRET=

# ── The mocks (node server/dist/mocks/main.js) ──
MOCKS_PORT=4100
MOCKS_DATA_DIR=data/mocks
MOCKS_ADMIN_TOKEN=
MOCKS_SEED=20261110
MOCKS_TIME_ZONE=America/Phoenix
# where the mocks deliver inbound texts and delivery statuses to the app
MOCKS_APP_WEBHOOK_BASE=http://127.0.0.1:3000/webhooks
# typed once into the simulator and the appointment book pages
MOCKS_SIMULATOR_TOKEN=
MOCK_ELIGIBILITY_TOKEN=
MOCK_PAYER_PORTAL_TOKEN=
MOCK_REFERRAL_NETWORK_TOKEN=
MOCK_REVIEWS_TOKEN=
MOCK_REVIEWS_WEBHOOK_SECRET=
# the mock search-visibility and social providers (FD-74, FD-77): the mocks need them once those land
MOCK_VISIBILITY_TOKEN=
MOCK_SOCIAL_TOKEN=
MOCK_SOCIAL_WEBHOOK_SECRET=
# the mock ad platforms (FD-73): the mocks need them once it lands
MOCK_ADS_TOKEN=
MOCK_ADS_WEBHOOK_SECRET=
```

Then fill the blanks:

- `ADMIN_PASSWORD`: a password of your own for the owner.
- `SETTINGS_KEY`: the output of `openssl rand -base64 32`.
- Every other blank `…_TOKEN`, `…_SECRET` and `…_KEY` except `DEEPINFRA_API_KEY`: the output of `openssl rand -hex 24`,
  a different one for each, `MOCK_REVIEWS_TOKEN` and `MOCK_REVIEWS_WEBHOOK_SECRET` included. This loop fills those blanks for you:

  ```sh
  mv .env .env.blank
  while IFS= read -r line; do
    case "$line" in
      SETTINGS_KEY=) echo "SETTINGS_KEY=$(openssl rand -base64 32)" ;;
      DEEPINFRA_API_KEY=) echo "$line" ;;
      *_TOKEN=|*_SECRET=|*_KEY=) echo "$line$(openssl rand -hex 24)" ;;
      *) echo "$line" ;;
    esac
  done < .env.blank > .env && rm .env.blank
  ```

- `DEEPINFRA_API_KEY`: paste your key in by hand. `.env` is in `.gitignore`. Never commit it, and never paste it into a
  chat or an issue.

Ports 3000 and 4100 must be free. If you change `PORT`, change `PUBLIC_URL` and `MOCKS_APP_WEBHOOK_BASE` with it. If you
change `MOCKS_PORT`, change `MOCKS_URL` with it.

Both processes listen on every address of the computer (`0.0.0.0`), because the block sets no `HOST` or `MOCKS_HOST`.
The phone needs that to reach them over Wi-Fi (§6).

## 3. Start both processes

Use two terminals, both in the repository's root. Start the mocks first:

```sh
node --env-file=.env server/dist/mocks/main.js
```

Wait until it logs `mocks listening`, then start the app. Right after it boots, the app reads the practice's patients
from the mock Dentrix, so the mocks must be up first:

```sh
node --env-file=.env server/dist/main.js
```

On its first boot the app makes `data/app/`. It seeds Atlantic Dental's staff, teams, scenarios and callback hours, and
connects to the mock Dentrix and the mock SMS provider. It logs `connectors_seeded` and `channels_seeded`. A few
seconds later it logs `crm sync` with `"ok":true`: the practice's patients are in, and the Patients page has them. If
it stops with `Invalid environment`, it names each variable that is missing or wrong.

Recall is on in an Atlantic install and outreach is not paused at first boot, so inside the send window the scheduler
(a tick every 30 s, `TICK_INTERVAL_MS` in `workflows/scheduler.ts`) texts recall-due patients. Right after you sign in
as the owner (§4), press **Pause all outreach** on Today and confirm. The three moments are replies, so they still go
out. Pick moment 1's patient (§7) from those whose simulator thread holds no recall text.

Find your computer's address on the Wi-Fi, for example `192.168.1.20`:

- macOS: `ipconfig getifaddr en0`;
- Linux: `hostname -I`.

The phone uses it below in place of `<computer>`.

## 4. Sign in

### The owner's first sign-in, and staff passwords

1. On the computer, open `http://localhost:3000`, choose **Owner sign-in**, and sign in with `ADMIN_USERNAME` and
   `ADMIN_PASSWORD`.
2. Open **Team**. For each member you will sign in as, press **Issue temporary password** and note the password. It is
   shown once. For Demo 1 you need at least the **Office manager**: she leads Billing and the Front Office.

### Sign in as a staff member for the moments

The owner can read the Inbox and Today but never writes to a patient, and moment 3 ends with a staff reply. So the
moments are shown signed in as a staff member:

1. On the phone, open `http://<computer>:3000`. Sign in with the Office manager's email from the Team page and her
   temporary password.
2. Choose a new password of at least 12 characters when asked.

## 5. When to show it

Show it on a weekday inside the practice's opening hours: Monday to Friday, 7:30 AM to 4:30 PM, Phoenix time. Phoenix
is UTC−7 all year, with no daylight saving.

Outside those hours, the moments still answer, but the demo reads differently:

- The line above Today's greeting gives the day, then **Office opens 7:30** before opening, or **Closed** and the next
  opening after closing and at weekends: for example `TUESDAY, NOV 17 · OFFICE OPENS 7:30`.
- Its reply clocks stand still until the office opens.
- The assistant's first answer says the office is closed.

### Demo time: show it at any hour

On fictional data the owner and admins have a demo clock on **Today**: a thin bar above the heading that reads, for
example, `DEMO TIME · TUE NOV 10 · 9:41 PM`. It has three controls:

- **Jump to 7:00** moves the whole system to 7:00 AM on the next open day. Before 7:00 on an open day it means that
  morning. From Friday evening it reaches Monday.
- **+1 day** moves it a day ahead.
- **Play the night →** opens Recall's page, where the scripted night is played.

A jump moves the app's clock and the mocks' clock together, then runs the scheduler once, so the morning's checks and
reports run at once. Today and its reply clocks read the new time on their next refresh, which the jump triggers. While
it works, the bar reads **Moving time…**. If the mocks did not follow, it says so: restart the mocks, then jump again.

Time only moves forward, never more than 30 days ahead of the real clock, and never while a night is playing. Only an
admin sees the bar. To start over, stop both processes and delete `data/app` and `data/mocks`.

## 6. Open the simulator on the phone

1. In a second tab on the phone, open `http://<computer>:4100/sim`. This is the patient's phone.
2. The first time it asks, type the `MOCKS_SIMULATOR_TOKEN` value.
3. The Dentrix appointment book is at `http://<computer>:4100/sim/book`. It is best on the computer, beside the phone.

## 7. Pick a patient for each moment

In the simulator, **Who is writing?** searches the mock practice's patients by name, phone or email. Use a different
patient for each moment, and pick each one in the staff app's **Patients** page first:

- **Moment 1 (cleaning)**: press the **Recall due** chip. Pick a patient with all of these:
  - no next visit;
  - no balance label;
  - a phone of their own, so no other patient lists the same number. With a shared number, the assistant asks who is
    writing first;
  - English as their language, so the moment reads as written here. The patient's **Edit** form shows it under
    **Language**.
  - fewer than 365 days overdue in the **Recall** column. The mock practice marks a patient 365 or more days
    overdue as inactive, and Dentrix books no inactive record.
- **Moments 2 and 3**: any patient with a phone of their own, no balance, and English as their language.

Then search for each patient by phone in the simulator and choose them. The simulator sends **SMS** by default.

## 8. The three moments

Watch the phone's thread, the appointment book, and the staff app's **Today**.

### Moment 1: "I need a cleaning"

1. As the first patient, send `Hi, I need a cleaning`.
   - **Phone**: the greeting, then up to three times, each with a hygienist's name.
2. Send `The first one works`.
   - **Phone**: `You're booked for …` with that time.
   - **Book**: open the visit's day. It is in the hygienist's column at that time, as a prophy booked by the assistant.
   - **Today**: under **Booked by your assistant**, the visit, via *Recall reply*, on SMS.

### Moment 2: "I broke a tooth"

1. As the second patient, send `I broke a tooth`.
   - **Phone**: at once, the practice's safety question, a fixed text: facial swelling with a fever, swelling that is
     spreading, heavy bleeding or bleeding that won't stop, or trouble breathing or swallowing? Reply YES or NO.
2. Send `No`.
   - A `Yes` gets the 911 message instead, and the conversation goes to Clinical as urgent, with the assistant paused.
   - An answer that is neither yes nor no is read for any other emergency, such as chest pain or fainting, which
     gets the 911 message. Otherwise it gets the question once more, and a second such answer is taken as a yes.
3. Answer each question as it comes. The assistant is sorry to hear it, never says what is wrong, and asks one thing
   at a time: what happened, then pain, then swelling, then bleeding. It may offer times before the last one.
   - Words such as "bleeding that won't stop", "swelling and a fever" or "I can't breathe" are an emergency, in one
     answer or spread over several. They get the 911 message, and the conversation goes to Clinical.
   - Clinical may get the conversation as a non-urgent item while the screening goes on. An answer that reads as a
     symptom or a clinical question reaches Clinical silently, with no pause and nothing sent to the phone ("A symptom
     or clinical question during the broken-tooth screening …"). The patient still gets a time.
4. It offers up to three dentist times, the emergency reserve's first. Send `The first one works`: it books that time
   and confirms it.
   - **Book**: in the mock practice, the doctor's emergency reserve starts at 11:00 AM. Shown in the morning, the first
     emergency time is 11:00 AM. With the scripted model the visit goes there, in the dentist's column, as an
     emergency. The real model may list the times in another order: the booking line names the time it booked.
   - **Today**: the booking, via *Emergency or broken tooth*. If an answer reached Clinical (step 3),
     **Needs a person** also lists the conversation for Clinical.
   - **Inbox**: the conversation has the assistant's private note of what the patient reported.

### Moment 3: "How much will the crown cost?"

1. As the third patient, send `How much will the crown cost?`.
   - **Phone**: one message and nothing else. The assistant can't give prices by text, but the Office manager can call;
     reply 1 or 2 for one of Billing's next two callback times.
   - Billing's callback times are Monday to Friday, 9:00 AM to 12:00 PM and 1:00 PM to 4:00 PM, at least 30 minutes
     ahead. The assistant checks the message once, only for an emergency, then sends this money card.
2. **Today**, signed in as the Office manager:
   - the conversation is under **Needs a person**, reason *Money*, team *Billing*, with a 15-minute reply clock;
   - the clock counts down in business minutes.
3. Reply from the conversation in the **Inbox**. The reply reaches the phone, and the conversation leaves Needs a
   person.

### With the real model

The moments above are what the tests' scripted model does. With `DEEPINFRA_API_KEY` set, the replies come from the real
model and vary from run to run. This is what two runs showed at demo time Friday morning. Moment 1 is from the second
run, and the rest from the first:

- **Before opening.** A patient who texted `Hi, I need a cleaning` at 7:00 AM got the assistant's introduction, then
  "We're closed right now, but I can still book or move your visit. Benita will follow up on anything else when we
  open.", then three times with Erika Sales. Another run asked a known patient for her name and offered no times.
- **Moment 1.** The first answer offered three times with Erika Sales: Friday 2:30 PM and 3:30 PM, and Monday
  9:00 AM. On `The first one works`, the phone read "You're booked for Fri, Nov 13 at 2:30 PM with Erika Sales.", in
  English. The book showed the prophy at 2:30 PM in Erika Sales's column, booked by the assistant, and Today listed it
  under **Booked by your assistant**, via *Recall reply*, on SMS. When the model lists the times with `*` marks, the
  phone shows a dash before each one.
- **Moment 2.** The safety question came at once, word for word. After `No`, the assistant asked what happened, then
  about pain, swelling and bleeding, one at a time, and named no cause. After the last answer it offered three times
  with Dr. Ashtiani, listed by time: 10:00 AM, 11:00 AM and 3:00 PM. Only 11:00 AM is in the emergency reserve.
  `The first one works` booked 11:00 AM, the time the assistant offered first, not the first one listed on the phone.
  An ordinal now follows the order listed on the phone, so the same answer books 10:00 AM.
  - The answers about pain, swelling and bleeding each reached Clinical with no pause and nothing sent about it. Today
    listed the conversation under **Needs a person** for Clinical, and the Inbox had the assistant's notes.
- **Moment 3** read as above: one message, with Billing's next two times.

What varies from run to run: the wording of the questions, the times offered and their order, which answers reach
Clinical, and the answer before opening. What does not vary: the safety question's text, the 911 message ("If this is
a medical emergency — trouble breathing or swallowing, bleeding that won't stop, or facial swelling with a fever —
please call 911 or go to the nearest emergency room now. I've alerted our clinical team."), and the booking line
"You're booked for …".

## 9. Show the Playground

1. In the staff app, open **Playground** and start a session.
   - Channel: **SMS**.
   - Patient: moment 1's patient, or another one due for a cleaning.
2. Send `Hi, I need a cleaning`, then `The first one works`.
3. Open each turn's trace. It shows the scenario, `find_slots` with the times it found, and a **dry-run** `book_slot`.
4. Nothing changed: the book, the patient's phone in the simulator, and Today are as they were.

## 10. Start over

1. Stop both processes with Ctrl-C.
2. Delete both data folders: `rm -rf data/app data/mocks`.
3. Start both again (step 3). The app seeds Atlantic Dental again. Issue the staff passwords again (step 4).

## 11. Troubleshooting

- **No reply on the phone.**
  - Both processes must be running.
  - `MOCKS_APP_WEBHOOK_BASE` must point at the app's `PORT`.
  - `MOCK_SMS_WEBHOOK_SECRET` must be the same for both.
- **"Thanks for your message — a team member will reply shortly." instead of an answer.** The model call failed. The
  conversation goes to the Front Office with the assistant paused. The app logs `assistant turn` with
  `"outcome":"failed"`. Check `DEEPINFRA_API_KEY`, restart the app, and use a different patient.
- **Today says "Dentrix didn't answer", or the Patients page is empty.** The mocks process is down, or the app can't
  reach it, or the app started before the mocks:
  - `MOCKS_URL` must use `127.0.0.1` and `MOCKS_PORT`;
  - `MOCK_DENTRIX_TOKEN` must be the same for both.

  Start the mocks, then restart the app.
- **The assistant is paused.** When the assistant hands a conversation to a person, it pauses itself there for 12
  hours (`AI_PAUSE_HOURS`). It hands over when the patient asks for a person, writes in a language it doesn't answer
  in, or its reply is held back, and when the model call fails. Staff can also pause it from the conversation's menu.
  The Inbox shows it. An emergency still gets the 911 message and goes to Clinical while it is paused. **Turn off**
  sends nothing, but an emergency still goes to Clinical as urgent. The 911 message goes at most once an hour in a
  conversation. Turn it back on from the same menu (**Turn on**), or use a different patient.
- **The kill switch.** **Pause all outreach**, a button on Today, stops only proactive messages: workflow texts such as
  recall and reminders, and waitlist offers. Demo 1's answers are replies, so they still go out. Only an admin sees the
  button. While outreach is paused, every user sees "All outreach is paused" on Today, with an admin's **Resume**
  beside it. Pause it right after signing in: Recall is on and a fresh install is not paused.
- **A WhatsApp number is not on the demo allowlist.** With fictional data, the app sends WhatsApp only to numbers on
  the demo allowlist. It drops WhatsApp messages from any other number and only counts them. Demo 1 uses SMS, which has
  no allowlist. For WhatsApp, an admin adds the phone with `POST /api/gate/demo-allowlist`.
