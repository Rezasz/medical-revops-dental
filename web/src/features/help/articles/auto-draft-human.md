---
title: Auto, draft or a person: choosing the policy
group: scenarios
order: 100
---

Every scenario has a policy that decides who sends the reply. It is set in the scenario editor, under **Policy**, with three choices. Guardrails apply under all three. Open [Assistant → Scenarios](/assistant/scenarios) to change one.

## What each one does

- **Auto**: "Answers and acts on its own". The assistant replies, and its steps run, with no one in between.
- **Draft**: "Writes a draft staff approve". The assistant writes the reply and a person decides whether it goes.
- **Human**: "Hands to a person with a holding message". The assistant does not answer; it tells the patient someone will reply and hands the conversation to the scenario's team.

## Choosing

Use **Auto** for questions with one safe, settled answer: hours, directions, what to bring. Use **Draft** where you want a person's eyes first, such as wording that touches money, a reschedule that moves several people, or a scenario you have only just written. Use **Human** for anything the assistant should never decide: clinical questions, complaints, anything you are not ready to automate.

A good path is to start a new scenario on Draft, read the drafts for a week, and move it to Auto when you stop editing them.

## When no scenario fits

**Anything else** is the catch-all: it takes every message the assistant cannot place in another scenario, and it starts on **Auto**, answering from your practice facts and [documents](/help/practice-documents) and handing off to Front Office when they do not cover the question. The assistant never chooses it over one of your scenarios. It takes a message only when the assistant is sure none of them fits, or leans towards one on **Auto** without being sure; a message it leans towards a **Draft** or **Human** scenario, or cannot read at all, is still a front office draft. Its card reads **Catch-all**. You can edit its steps or change its policy; switch it off and those messages become front office drafts instead. It cannot be deleted.

## What staff see

A draft appears in the conversation as a card headed "DRAFT", with its state, "awaiting approval". Staff can press **Approve and send**, **Edit** (then **Send edited**) or **Discard**. A conversation with a draft waiting cannot be resolved: the button says "Approve or discard the draft first." Approved drafts go out through the same send checks as any reply. The time allowed for approval is a promise you can set: see [Reply-time promises](/help/reply-time-promises).

A Human scenario puts the conversation in its team's list. Pick the team and priority in the editor, and choose the holding message from the list the editor offers, such as "Asked for a person" or "Clinical questions". See [Teams and handoffs](/help/teams-and-handoffs).

## Check how many of each

The setup checklist's **Scenarios on** item shows the split as "auto, draft and human" counts. A suite can test that a case ends in a handoff: [Prove it with a test suite](/help/test-suites).

> Changing a policy changes what the assistant does, so any test run before the change no longer counts. Run the suite again.
