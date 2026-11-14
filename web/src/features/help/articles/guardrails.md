---
title: The rules it never breaks
group: teach
order: 60
items: guardrails
---

Guardrails are the rules the assistant follows in every scenario and on every channel. Code checks each message coming in and each reply going out, in the languages you have switched on. The page is [Assistant → Guardrails](/assistant/guardrails).

## The nine cards

Each card shows a rule in one sentence, what it sends the patient, and who it hands off to: **Money**, **Insurance**, **Clinical**, **Emergencies**, **A person on request**, **Prescriptions**, **Complaints**, **Privacy in public** and **Off-topic**.

Eight of them read **Always on**. Only **Off-topic** has a switch, and only admins can move it. The footer of a card says, for example, "Hands off to" a team, with notes such as urgent, high priority, "pauses the assistant" and how many times it fired this week. A rule written only into the assistant's prompt reads "A rule in the prompt". If the team a card names does not exist, the footer says so and points you to Inbox settings; see [Teams and handoffs](/help/teams-and-handoffs).

## Try a phrase

At the top, **Try a phrase** lets you test the code checks without sending anything. Choose **A patient writes** or **The assistant replies**, then type. Results appear as you stop typing and show what fired, in which language, on which words, and what would happen: the message a patient gets, the team, the priority.

For a reply, a hit means "This reply would be held": the patient gets a short holding message and the conversation goes to the scenario's team, or to Front Office when no scenario applies. Try an amount such as "A crown is $1,200." to see an outbound check fire.

The box tests the code checks only. The assistant's classifier still reads every message beyond them.

## Checked in code

Below the cards, **Checked in code** lists the checks, **On the way in** (emergencies, a person on request, complaints, prescriptions, money) and **On the way out** (an amount, a diagnosis, "you need" plus a treatment, a coverage or result promise, claiming to be a person). A line under the cards counts the replies held by outbound checks this week.

## On the checklist

The checklist item **Every guardrail on** is done when no card is off. If it is not done, look at **Off-topic**.

> Guardrails are not a place to write practice facts. Put those in [Teach it from your documents](/help/practice-documents).
