---
title: When something looks wrong
group: more
order: 310
---

Short answers to the questions that come up most. Each says where to look next.

### I can't resolve a conversation.

A draft is waiting in it. Approve it, edit and send it, or discard it first. The button says "Approve or discard the draft first." See [Auto, draft or a person](/help/auto-draft-human).

### The assistant didn't answer a patient.

Check four things. Is the assistant paused or off for that conversation, in the "…" menu? Is the number on the **Never answer** list in [Setup and settings](/settings)? That list is for the business WhatsApp. Was the message in a language that is not switched on, which goes straight to the front office? Did a guardrail hand it to a team? The conversation's events say which one. See [The inbox, day to day](/help/inbox-day-to-day).

### A team never receives handoffs.

Open [Inbox settings → Teams](/settings/inbox#teams) and check that the team has at least one active member. The checklist item "A team for every handoff" names any team that is missing or empty. See [Teams and handoffs](/help/teams-and-handoffs).

### The checklist says "Not yet proven" again.

Something changed since the last suite run: a scenario, a document, the guardrails, the hours or the model. Run the suite again on the Tests page: [Prove it with a test suite](/help/test-suites).

### A test case failed with "The engine failed a turn".

Open the case and read its steps. Usually an action got an input it refused, or found nothing to offer. Fix the scenario's steps or the [Schedule](/help/schedule), then run the case again.

### The voice agent pill says "No phone line connected".

An admin needs to add and enable a voice line in Integrations → Channels, then pick the agent's mode on the Calls page. See [Answer the phone](/help/phone-line).

### A text shows "Not delivered".

The note beside it says why when the provider refused the text, for example when it did not accept our credentials. When a carrier filters a text, the provider accepts it and it never reaches the phone. US carriers filter texts from a number that is not registered for 10DLC, or a toll-free number that is not verified. See [Integrations](/help/integrations).

### In the demo, a phone I texted from gets no answer.

In demo mode, while a real SMS provider or WhatsApp is on, the app texts and answers only the numbers on the demo list. Add the number in [Setup and settings](/help/setup-and-settings).

### I can't find Team, Schedule or Integrations.

Those pages are for admins only. Ask your office manager. See [Roles and signing in](/help/roles-and-signing-in).

### I'm locked out, or my PIN never came.

Five wrong passwords lock an account for 15 minutes, and an admin can issue a temporary password from [Team accounts](/help/team-accounts). A PIN is sent by WhatsApp from the business number, so it does not arrive until that WhatsApp is linked.

### Should we use WhatsApp with patients?

No. WhatsApp is tagged "No BAA — not for real patients", because WhatsApp's terms give no business associate agreement. Use it only for demos and fictional patients.

### Outreach stopped for everyone.

Someone pressed **Pause all outreach** on [Today](/help/today). A banner says so on the Workflows page. An admin can resume it from Today, and each workflow carries on where it stopped.
