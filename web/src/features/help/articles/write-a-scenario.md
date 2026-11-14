---
title: Write a scenario with the @action picker
group: scenarios
order: 90
items: scenarios
---

A scenario tells the assistant what to do in one situation and which actions it may use, in plain English. Open [Assistant → Scenarios](/assistant/scenarios). The header counts how many are on ("3 of 12 scenarios on"). Admins press **Add scenario**; on a phone the page says "Edit scenarios on a computer."

## The recipe

Six moves take you from a situation to a working scenario:

1. **How does it start?** Think of the first message a patient sends.
2. **Name the situation.** Fill **Title** and **When it applies**: describe the patient's situation, because the assistant matches messages against it. It holds up to 300 characters.
3. **Write the steps.** Fill **How to handle**, described below.
4. **Check the limits.** Read [The rules it never breaks](/help/guardrails).
5. **Route the exceptions.** Pick the **Team** and **Priority**: [Teams and handoffs](/help/teams-and-handoffs).
6. **Test, then go live.** Try it in the Playground, then save it as a test: [Prove it with a test suite](/help/test-suites).

## The steps and the @ picker

**How to handle** is a text box of up to 4,000 characters. Type @ and a list opens under it, narrowed as you type. Up and down move, Enter or Tab inserts the name, Escape closes. There are two groups:

- **Built-in steps**: `add_note` (a private note for the team), `add_label`, `set_priority`, `hand_off` and `knowledge_lookup`.
- **Dentrix actions**: such as `find_slots`, `book_slot`, `reschedule_visit` and `cancel_visit`. Each is tagged **read** or **write**, and some show who may use them, such as "Needs a verified patient".

A name the assistant does not have is shown with a warning outline: "Not an action the assistant has."

## The other fields

- **Key**: fixed once saved; lower-case letters, digits and underscores.
- **Policy**: Auto, Draft or Human. See [Auto, draft or a person](/help/auto-draft-human).
- **Holding message**: for Human scenarios, what the patient is told while a person picks it up.
- **Completes when**: one of the write actions the steps mention, such as `book_slot`, that finishes the job.
- **Works on**: tick the channels, from SMS and WhatsApp to Voice and Web form.
- **Openers**: up to five messages the Playground offers to start this scenario.
- **On**: the switch that lets the assistant use it.

The **Diagram** tab draws the steps. **Test in Playground** opens the Playground on this scenario. A scenario the assistant has already used cannot be deleted; switch it off.

## On the checklist

**Scenarios on** is done when at least five scenarios are on. The detail counts them by policy.
