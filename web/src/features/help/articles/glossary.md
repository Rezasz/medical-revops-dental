---
title: Glossary
group: more
order: 300
---

The words this app uses, in alphabetical order.

- **Action**: something the assistant can do in a practice system, such as `find_slots` or `book_slot`. It is tagged read or write.
- **AHCCCS**: Arizona's Medicaid program. Some visits need prior authorisation, which an exception workflow tracks.
- **Auto, Draft, Human**: a scenario's policy. Reply on its own, write a draft for a person to approve, or hand off at once with a holding message. See [Auto, draft or a person](/help/auto-draft-human).
- **Business minutes**: time counted only while the practice is open. Reply-time promises use it.
- **Cadence**: an outreach workflow's timed steps, such as 30 days before the due date, the due date and 14 days after.
- **Connector**: the link to an outside system (Dentrix, eligibility, payers, referrals) that gives the assistant its actions. See [Integrations](/help/integrations).
- **Demo time**: a clock that demo installs can move forward, with Jump to 7:00, +1 day and Play the night.
- **Dry run**: an action that is worked out but not carried out. The Playground and Tests always use dry runs.
- **Exception**: a back-office check that failed and needs a person, such as eligibility not verified or a note not signed.
- **Guardrail**: a rule checked in code on every message in and every reply out. See [The rules it never breaks](/help/guardrails).
- **Handoff**: the assistant passing a conversation to a team, with a priority and a holding message to the patient. See [Teams and handoffs](/help/teams-and-handoffs).
- **Macro**: a saved reply plus up to five actions, applied in one click. It never sends on its own. See [Labels and macros](/help/labels-and-macros).
- **Operations item**: an inbox item that comes from the practice rather than a patient, such as a review to answer or a failed check.
- **Promise**: how fast a team commits to answer. The time-left chips count down to it. See [Reply-time promises](/help/reply-time-promises).
- **Scenario**: how the assistant handles one situation when a patient writes or calls. See [Write a scenario with the @action picker](/help/write-a-scenario).
- **Send checks**: the final checks every outbound message passes: opt-outs, send windows, daily caps and the outbound guardrails. In demo mode, while a real SMS provider or WhatsApp is on, they also hold a text to numbers on the demo list.
- **Suite**: a named set of test cases, run together against the current setup. See [Prove it with a test suite](/help/test-suites).
- **Workflow**: work the practice starts on a schedule or a trigger: outreach, exceptions or reports. See [The Workflows page](/help/workflows-overview).
