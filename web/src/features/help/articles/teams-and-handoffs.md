---
title: Teams and handoffs
group: route
order: 120
items: teams
---

When the assistant cannot or should not answer, it hands the conversation to a team. A team is a named group of staff with a key that scenarios and guardrails refer to. Admins manage them on [Settings → Inbox settings](/settings/inbox#teams).

The people themselves, their roles and how they sign in are on the Team page: [Team accounts](/help/team-accounts).

## Add a team

In the **Teams** section, fill in the **Add team** card:

- **Team name**, up to 60 characters.
- **Key**: filled in from the name, and you can change it. Scenarios and guardrails name a team by its key. Use 2 to 32 lower-case letters, digits or underscores, starting with a letter.

Press **Add team**. The guardrails hand to three teams by key, `front_office`, `billing` and `clinical`, so make sure those three exist.

## Members, rename and delete

Each team card has three buttons:

- **Members**: tick the active staff who belong to it, tick **Lead** for the person in charge, then **Save members**. Staff who are no longer active come off the team when you save.
- **Rename**: type a new name and press **Save name**.
- **Delete**: asks first. Resolved conversations keep their history but lose the team, and scenarios that hand to it show as missing on the board.

## Who handles what

The **Who handles what** board has one column per team. A column shows the number of members, the first-reply promise for that team (see [Reply-time promises](/help/reply-time-promises)), the scenarios that hand to it, each tagged with its policy, and the guardrail cards that hand to it, with an "urgent" tag where it applies. A greyed chip is a scenario that is switched off.

A scenario's team is chosen in its editor, and guardrail teams are fixed. Click a scenario chip to open it. See [Write a scenario with the @action picker](/help/write-a-scenario).

## On the checklist

**A team for every handoff** is done when every team that a switched-on scenario or guardrail hands to exists and has at least one active member. When it is not, the detail names the teams: "No team: …" for a missing one and "No active member: …" for an empty one.

> Give each team more than one member, so a day off does not leave a handoff waiting. Your front office lead can be marked as the team's **Lead**.
