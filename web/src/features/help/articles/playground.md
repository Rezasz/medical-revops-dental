---
title: Try it in the Playground
group: scenarios
order: 110
items: playground
---

The Playground lets you play a patient and watch the assistant answer, before anything goes live. Open [Assistant → Playground](/playground). It uses the same scenarios, guardrails and tone as real patients. Nothing is sent or booked, and actions run as a dry run.

## Set up a session

1. Pick a channel: **SMS**, **WhatsApp**, **Email**, **Website chat** or **Call**.
2. Under **Play as**, search a patient by name or phone (type at least two characters), or choose **A new number**, someone the practice does not know yet.
3. Write as the patient and press Enter. A scenario's own **Openers** are offered as suggestions above the box.

Each reply from the assistant carries a **Not sent** tag. **Start over** begins a fresh session. The **Recent** list reopens an earlier session, and the bin icon, **Delete this session**, removes one.

## Read the trace

Beside the conversation (below it, in a sheet, on a phone), **What it did, step by step** lists each stage a turn went through:

- **Identified**: who the assistant thinks it is talking to.
- **Guardrail in**: whether a rule fired on the patient's message.
- **Classified** and **Policy**: which scenario matched and its policy.
- **Responder**, **Action** (tagged "dry run"), **Completion** and **Reply**.
- **Guardrail out**, **Gate**, **Handoff** and **Error**.

The turn ends with an outcome tag: **Replied**, **Drafted for staff**, **Handed off**, **Blocked**, **No reply**, **Failed** or **Opted out**. If the wrong scenario matched, change its **When it applies**; see [Write a scenario with the @action picker](/help/write-a-scenario).

## Keep a good one

Press **Save as test case** once a session has a turn. Choose a suite or none, and the case goes on the Tests page. That is how a conversation becomes a regression test: [Prove it with a test suite](/help/test-suites).

## On the checklist

**Tried in the Playground** is done when a turn has been played in the last 30 days. It turns off again if the last one is older.

> Try the same question three different ways, once with a typo and once in another language you have switched on.
