---
title: The rules it never breaks
group: teach
order: 60
items: guardrails
---

Guardrails are the rules the assistant follows in every scenario and on every channel. Code checks each message coming in and each reply going out, in the languages you have switched on. The page is [Assistant → Guardrails](/assistant/guardrails).

## The eleven cards

Each card shows a rule in one sentence, what it sends the patient, and who it hands off to: **Money**, **Insurance**, **Clinical**, **Emergencies**, **A person on request**, **Prescriptions**, **Complaints**, **Privacy in public**, **Patient privacy**, **Only what's needed** and **Off-topic**.

**Patient privacy** shares a patient's visits, records or treatment only once the conversation is verified (the number is on file for that patient, or they confirmed their name and date of birth), never tells anyone else that someone is a patient, and hands questions about anyone else to Front Office. **Only what's needed** never asks for a Social Security, card or bank number or a password, and never repeats one, or a condition, symptoms, medication or results, back in a reply; the scenario's own questions and notes for your team are unaffected. Both come from the practice's HIPAA readiness review. They are rules in the prompt, not code checks, and they do not make the practice HIPAA compliant on their own.

Ten of them read **Always on**. Only **Off-topic** has a switch, and only admins can move it. The footer of a card says, for example, "Hands off to" a team, with notes such as urgent, high priority, "pauses the assistant" and how many times it fired this week. A rule written only into the assistant's prompt reads "A rule in the prompt". If the team a card names does not exist, the footer says so and points you to Inbox settings; see [Teams and handoffs](/help/teams-and-handoffs).

## Reword a rule

Admins see **Edit** on every card but **Patient privacy** and **Only what's needed**, which read **Fixed wording**: no code check backs their wording, so nobody can reword it. The assistant is also told these two override every other instruction, a scenario's steps and your own cards included, though never the 911 message or a hand-off: a card that says "tell a parent about their child's visits" should lose to **Patient privacy**. Like the cards themselves, this is an instruction to the assistant, not a code check, so read your own cards against these two. Change the sentence, then **Save**: the assistant reads your wording from its next message on. A changed card reads **Reworded**, and **Reset to default** brings the original back. Keep it to one sentence of at most 300 characters. Only the wording changes: the code checks, the team, the message the card sends and its switch stay as they are, so rewording **Emergencies** never stops the 911 message.

## Your own rules

Below the cards, **Your own rules** holds rules your practice adds, up to 20. **Add a rule**, give it a title and one sentence, and pick who it hands off to, or no one for a rule the assistant simply follows. The assistant reads them with the cards; no code check sits behind them, so try them in the [Playground](/playground) before relying on them. **Edit** and **Delete** sit on each one. Every change is in the audit log, without its words.

A reworded rule or a new one changes the assistant's setup, so test suites that passed before show as run on an older setup until you run them again.

## Try a phrase

At the top, **Try a phrase** lets you test the code checks without sending anything. Choose **A patient writes** or **The assistant replies**, then type. Results appear as you stop typing and show what fired, in which language, on which words, and what would happen: the message a patient gets, the team, the priority.

For a reply, a hit means "This reply would be held": the patient gets a short holding message and the conversation goes to the scenario's team, or to Front Office when no scenario applies. Try an amount such as "A crown is $1,200." to see an outbound check fire.

The box tests the code checks only. The assistant's classifier still reads every message beyond them.

## Checked in code

Below the cards, **Checked in code** lists the checks, **On the way in** (emergencies, a person on request, complaints, prescriptions, money) and **On the way out** (an amount, a diagnosis, "you need" plus a treatment, a coverage or result promise, claiming to be a person). A line under the cards counts the replies held by outbound checks this week.

## On the checklist

The checklist item **Every guardrail on** is done when no card is off. If it is not done, look at **Off-topic**.

> Guardrails are not a place to write practice facts. Put those in [Teach it from your documents](/help/practice-documents).
