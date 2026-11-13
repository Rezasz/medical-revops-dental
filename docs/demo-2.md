# Demo 2: the practice runs itself overnight

This runbook shows Demo 2 on your own computer. It follows Demo 1 (`docs/demo-1.md`): the same two processes, the same
fictional Atlantic Dental, and the same mocks for Dentrix, the SMS provider and now also the eligibility service, the
payer portal and the referral network. The language model is the only outside service.

The moment: Benita, the office manager, presses **Play the night**. The app plays one night of demo time at the
practice: recall texts go out, patients answer, the assistant books them, a patient texts STOP, and the nightly checks
and reports run. In the morning Today opens on

> Good morning, Benita — 3 items need you

a patient's crown financing question for Billing, a VA authorization for a visit booked overnight, and a clinical note
left unsigned at closing. She works each one to done, and the greeting goes to none.

Then the rest of the practice-operations app: a workflow's live diagram, an exception check and a report; ⌘K, which
answers from the practice's data and proposes changes that run only after her OK; Pause all outreach; and demo time.

`tests/e2e/demo2.test.ts` plays the same night and every step below with a scripted model, from the same variables.
If it passes, the build works; this runbook adds the real model and a person's eyes.

## 1. Before you start

Do Demo 1's runbook first, at least its steps 1 to 6: the build, the `.env`, both processes running, the owner's
sign-in, and the simulator on the phone. This runbook names only what Demo 2 adds.

## 2. The `.env` for both processes

Demo 2's `.env` is Demo 1's with four variables moved to the shared part: the app now talks to the eligibility
service, the payer portal and the referral network, and drives the mocks' clock and their night with the admin token.
This is the whole block. Fill it as Demo 1's §2 says: the loop there fills every blank `…_TOKEN`, `…_SECRET` and
`…_KEY` with `openssl rand -hex 24` (`MOCK_REVIEWS_TOKEN` and `MOCK_REVIEWS_WEBHOOK_SECRET` included) (and `SETTINGS_KEY` with `openssl rand -base64 32`), and leaves
`DEEPINFRA_API_KEY` for you to paste.

```dotenv
# ── The app (node server/dist/main.js) ──
# development: plain-HTTP sign-in works on the phone (production needs HTTPS for its cookies)
NODE_ENV=development
PORT=3000
# the owner's break-glass sign-in: pick both
ADMIN_USERNAME=owner
ADMIN_PASSWORD=
# Demo 2 links no WhatsApp; any E.164 number in the fictional range
WA_BUSINESS_NUMBER=+16025550190
SESSION_SECRET=
# base64 of exactly 32 bytes: openssl rand -base64 32
SETTINGS_KEY=
PUBLIC_URL=http://localhost:3000
DATA_DIR=data/app
# paste your DeepInfra key here; never commit it. Play the night needs it.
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
# Demo 2: the eligibility service, the payer portal (AHCCCS and the VA) and the referral network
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
# Demo 2: the app moves the mocks' clock with demo time and plays their night with it
MOCKS_ADMIN_TOKEN=

# ── The mocks (node server/dist/mocks/main.js) ──
MOCKS_PORT=4100
MOCKS_DATA_DIR=data/mocks
MOCKS_SEED=20261110
MOCKS_TIME_ZONE=America/Phoenix
# where the mocks deliver inbound texts and delivery statuses to the app
MOCKS_APP_WEBHOOK_BASE=http://127.0.0.1:3000/webhooks
# typed once into the simulator and the appointment book pages
MOCKS_SIMULATOR_TOKEN=
```

If you already ran Demo 1, the four values are in your `.env`: keep them, and the app reads them on its next start.

The app and the mocks listen on `0.0.0.0` unless `HOST` and `MOCKS_HOST` say otherwise, which a phone on the Wi-Fi
needs. A demo on the computer alone may set both to `127.0.0.1`.

Start the mocks, then the app, as Demo 1's §3 says. Starting over from empty data folders gives the clearest morning
(§13).

## 3. Sign in as Benita

Play the night, demo time and Pause all outreach are for admins. Benita is the Atlantic install's office manager and an
admin.

1. Sign in as the owner and open **Team**. Press **Issue temporary password** on Benita's row.
2. Sign in as Benita with her email from the Team page and that password, and choose a new one.

Demo 1 paused outreach right after signing in. **Resume it for Demo 2** (Today's header, or
`POST /api/gate/outreach/resume`): the night sends recall texts, and Play the night refuses while outreach is paused.

## 4. Two recall counts

The Patients page's **Recall due** chip and Recall's own count are not the same number, on purpose:

- **Recall due** on Patients lists every patient past their recall date, the long-overdue included.
- **Recall** texts only patients overdue up to its `overdue_max_days` setting, 365 days. Recall's page does not
  count the rest, and Reactivation is the workflow for them.

## 5. Set demo time to a weekday

The night is played from the practice's closing (4:30 PM) to 7:00 AM on the next open day, so pick its day first. On
**Today**, the demo bar above the heading has **Jump to 7:00** and **+1 day**:

1. Press **Jump to 7:00**. Demo time moves to 7:00 AM on the next open day, for the app and the mocks together, and
   the scheduler runs once: that day's nightly checks run now and the morning huddle is prepared.
2. Press **+1 day** until the bar reads **Monday to Thursday**. A night started on a Friday runs to Monday morning;
   it works, but the morning reads differently from the one below.

The night needs the install to have ticked once on its day after 2:00 AM, so that day's nightly checks have run before
the night starts. Each jump does that, and so does leaving the app running for a minute in the daytime. Recall's texts
that are due go out from the night's first step, at closing.

Before playing, look at **Today**: the nightly checks found work already. The VA authorization check alone opens
several items on the stock data (treatment records to send for visits completed in the last two weeks, and
authorizations that have expired or are still pending). These are the practice's backlog; the night adds one more.

## 6. Play the night

1. Press **Play the night →** on the demo bar. It opens Recall's page with the night panel, which says the span it
   will play.
2. Press **Play the night**. The confirm says where demo time jumps to (today's closing) and where it runs to (7:00 AM
   on the next open day). Confirm.
3. The panel's strip fills from dusk to dawn, a step every 15 minutes of demo time. Each pip is one kind of thing that
   happened in that step:
   - **sent** (accent): texts the practice sent;
   - **reply** (second accent): patients' replies;
   - **booked** (success): visits the assistant booked in Dentrix;
   - **handoff** (warning): conversations handed to a person;
   - **opt out** (danger): a patient texted STOP;
   - **job** (muted): a nightly check or report ran.

   The counter line under it adds them up, for example `86 texts sent · 12 replies · 5 booked · 1 handed to staff ·
   1 opted out`. A kind with none is left out of the line.
4. When the strip reaches 7:00 AM the night is done. It takes well under a minute with the scripted model; with the
   real model each reply waits for the model, so allow a few minutes.

What the mock patients do overnight, by the mocks' night script: three recall patients reply yes and pick the first
time offered, a Spanish-speaking patient does the same in Spanish, one texts STOP, a VA patient asks to book a
cleaning and picks a time, the day's last visit is completed with its clinical note left unsigned, and one patient asks
about a payment plan for a crown.

## 7. Today at 7:00

Open **Today**. The headline reads **Good morning, Benita — 3 items need you**, and the three new items are:

1. **Money · Billing**: the crown financing question. The assistant answered with the money message and Billing's
   callback times, and handed it to Billing, under **Needs a person**.
2. **VA authorization**: for the visit the VA patient booked overnight. The VA has no current authorization for it
   (expired or still pending); the item says which. The patient's page carries the `prior-auth-va` label while it is
   open.
3. **Unsigned clinical notes**: "Note not signed", for the visit completed at closing, with the provider and the date.

Everything else on Today's exception list began before the closing, the VA backlog among it, and is not counted as new.

Also on Today:

- **Booked by your assistant**: the night's bookings, each with the scenario that booked it.
- **The morning huddle**, prepared at 7:00 AM: today's patients and visits by provider, unconfirmed visits,
  prior authorizations and referrals outstanding, and incomplete notes. Each count is read from the mirror and
  Dentrix; a source that did not answer says so.
- **Reports**: the treatment list and AR aging, each prepared at 6:00 AM, with its one line.
- **The engines**: the AI Automation card lists the front desk and the exceptions first, then the morning huddle and
  Ask AI.

The STOP patient is opted out: their thread has one confirmation after the STOP, and nothing since.

### With the real model

The night above is the scripted one the tests play. With `DEEPINFRA_API_KEY` set, the patients' messages still follow
the mocks' night script, but the replies come from the real model, and they vary from run to run. This is what one run
showed, played from demo time Monday 7:00 AM:

- **The heading** is the greeting, there **Good morning, Benita — 4 items need you**. The line above it reads
  **TUESDAY, NOV 17 · OFFICE OPENS 7:30**.
- **The items.** Today shows the crown question, the VA authorization and the unsigned note, and it may show more:
  - The crown question (**Money · Billing**) came from a patient a treatment follow-up text had reached at closing. The
    assistant answered with the money message, which offers two callback times, and handed it to Billing.
  - The VA authorization read "VA authorization expired · visit Wed, Nov 25 at 11:00 AM", for the visit the VA patient
    booked overnight, and the note read "Note not signed · Dr. Ashtiani · Mon, Nov 16".
  - That run added **Reply held by a guardrail** for Front Office: a recall patient's answer was held before it went
    out. Other runs have shown a second **VA authorization**, "Send VA treatment record", for a visit already on
    Monday's book, and **Assistant error** (the patient got "Thanks for your message — a team member will reply
    shortly."). Each waits under **Needs a person**, or with the exceptions: reply from the Inbox and resolve it.
- **The counts are larger than the tests'.** With every workflow on, as the app seeds them, the night also sends
  reminders and follow-ups. That run's counter line read `147 texts sent · 12 replies · 2 booked · 2 handed to staff ·
  1 opted out`, and the night took about a minute and a quarter.
- **The bookings.** Today's booked card listed two cleanings: one via **Recall** (the Spanish-speaking patient's yes to
  a recall text) and one via **Recall reply** (the VA patient's request). The card read **1 from recall**, and Recall's
  page showed **1 booked by your assistant**. The three English recall patients who answered yes were offered times and
  not booked: the assistant read their yes as a request to move a visit.
- **The night's record** is counts and pips: the panel's counter line and `GET /api/demo/night` say how many of each
  kind happened in each step, not which rule or patient did it. A conversation's thread says that.

## 8. Work the three items

Billing has only Benita as its lead in the Atlantic install. To show a Billing team member answering, add one first:
**Team → Add team member** with any name, role *staff*, then add them to **Billing** and sign them in on the phone.

1. **The crown question.** Open it from Today and reply from the conversation (for example, that payment plans are
   available and someone will call this morning). The reply reaches the patient's phone in the simulator, and the
   conversation leaves Needs a person.
2. **The VA authorization.** Open the item. On a wide screen, its actions sit under **Show record**.
   - **Check again** asks the VA again. It still has no authorization, so the item stays, with the same reason.
   - **VA confirmed coverage by phone** (after its confirm) closes it: the front desk called the VA. The patient's
     `prior-auth-va` label goes once no other VA item of theirs is open. On the stock data the night's VA patient may
     also have an older item from the backlog; the label stays until that one is worked too.
3. **The unsigned note.** Open the item. On a wide screen, its actions sit under **Show record**.
   - **Mark signed in Dentrix** first: Dentrix still lists the note, so the item stays and says so.
   - On the computer, open the mock appointment book (`http://<computer>:4100/sim/book`) on the visit's day. Under
     **Incomplete notes**, press **Sign** on the note the item names (its doctor and day). Older backlog notes may be
     listed too; leave those.
   - **Mark signed in Dentrix** again: the item closes.

Refresh **Today**: the headline reads **Good morning, Benita.** with no items, and the two exceptions are off the list.

## 9. A workflow, an exception check and a report

Open **Workflows**. Each kind of workflow has a live page:

- **Recall** (a cadence): its diagram, with each step's waiting, due, sent and replied counts, and what it booked.
- **VA authorization** (an exception check): its open items (the backlog plus the night's one, until you work them),
  what it checked this week, each checklist line and how many open items fail it, and its actions.
- **Morning huddle** (a report): when it last ran (7:00 AM today) and each source it read.

### A referral

1. On a patient's page with an insurance plan and an x-ray on the chart, start a referral: a specialty, the urgency
   and the reason. It opens an item.
2. In the item, **Choose specialist** lists the specialists of that kind who take the patient's plan. Pick the first.
3. **Send referral** shows a preview first (the specialist, the urgency, the documents and the reason's length) and
   sends nothing until you confirm. Once sent, the item is done.
4. As demo time passes, the referral reads **Received**, then **Scheduled** with the specialist's date. Neither raises
   an item.
   - The mock network declines about one referral in ten, by its id, and with the stock seed the first one sent is
     declined. A decline opens an item: choose the next specialist there and send it on, and that one is followed to
     scheduled.

## 10. ⌘K: ask the practice

Press ⌘K (Ctrl-K on Windows and Linux), or open **Ask AI** on the phone. Ask each of these once:

- **"Summarize today"**: a card with Today's own figures (handled, waiting, at risk, booked, from recall, open time,
  new items, exceptions) and a sentence about them. The sentence's numbers come from the card: a number the data does
  not hold is dropped.
- **"Who is waiting?"**: the conversations waiting for a person, each a link.
- **"Text the waitlist"**: a proposal card, **NEEDS YOUR OK · SMS**, "Text N waitlist patients": today's open chair
  time, the waitlist patients the waitlist fill would offer each time to, and the exact offer text. Nothing is sent
  yet.
  - Do this inside the texting window, 8:00 AM to 7:00 PM Monday to Friday, with open time left today. The office
    opens at 7:30, but the first text waits for 8:00. Demo time runs on with the clock after **Jump to 7:00**, so
    once the morning's items are done, wait until the bar reads 8:00 AM or later. Pressed earlier, the card reads
    **N offers waiting to send**, and the offers go out when the window opens.
  - Press **Send texts** within 10 minutes. The card turns done and reads **N offers sent**. Each patient gets the
    offer, and the first to reply **YES** in the simulator is booked into that time.
  - A household that shares one phone number shares one conversation, and the practice sends a conversation one
    proactive text a day: when the card names two patients of one household, the count is one lower than its patients.
  - Pressing it again does nothing: a proposal runs once. Another staff member cannot send someone else's proposal.

Without an LLM key, ⌘K still answers: the cards and lists come from the data, with no sentence, and "Text the waitlist"
still makes its card.

## 11. Pause all outreach

On **Today**, **Pause all outreach** (an admin's button in the header) asks first, then stops every proactive message:
recall and the other workflows, waitlist offers, reminders. Replies to patients still go out. The workflows keep their
patients due; nothing is skipped. **Resume** sends what is due on the scheduler's next tick, within a minute.

## 12. Demo time

The demo bar (admins only, fictional data only):

- **Jump to 7:00** and **+1 day** move the app and the mocks together, then run the scheduler once: the morning's
  checks and reports run at once, and Today refreshes to the new time.
- If the mocks did not follow (their process is down), the bar says so. Start the mocks, then jump again.
- Time only moves forward, at most 30 days ahead of the real clock, and never while a night is playing.
- Other staff members do not see the bar, and the server refuses them.

## 13. Start over

There is no Reset demo button yet. To start over:

1. Stop both processes with Ctrl-C.
2. Delete both data folders: `rm -rf data/app data/mocks`.
3. Start both again (Demo 1's §3), issue Benita's password again (§3 here), and resume outreach.

## 14. Troubleshooting

- **Play the night is disabled.** The panel says why:
  - "Play the night needs a language model key": `DEEPINFRA_API_KEY` is blank, or the app's language model is set to
    a provider with no key. It never plays on a scripted model.
  - "Play the night needs the demo systems to be connected": the app has no mocks connectors, or
    `MOCKS_ADMIN_TOKEN` differs between the two processes. Check `SEED_CONNECTORS=mocks` and the token, and restart
    both.
  - "A night is already playing": wait for it, or see the next item.
  - "Outreach is paused": resume it (§3).
  - "Demo time is near 30 days ahead": start over (§13).
- **The night's confirm or panel mentions Reset demo.** Reset demo comes later. Until then, start over by stopping both
  processes and deleting both data folders (§13).
- **The night says interrupted.** The app stopped while a night was playing. Its next start marks the night
  interrupted, and demo time stays where it stopped. Start over (§13) for a clean morning.
- **No huddle on Today.** The huddle is prepared at 7:00 AM on open days. Before 7:00, or on a weekend or holiday, Today
  has none: press **Jump to 7:00**.
- **"Not connected" on an exception check or report.** The app has no connector for that system: one of
  `MOCK_ELIGIBILITY_TOKEN`, `MOCK_PAYER_PORTAL_TOKEN` or `MOCK_REFERRAL_NETWORK_TOKEN` is blank or differs between the
  two processes, or the app started before the mocks. Fix it and restart the app.
- **⌘K answers with cards but no sentence.** There is no LLM key, or the model call failed. The cards come from the
  data either way.
- **Everything else** (no reply on the phone, an empty Patients page, a paused assistant): Demo 1's troubleshooting.
