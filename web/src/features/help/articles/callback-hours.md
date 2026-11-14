---
title: Callback hours
group: route
order: 140
items: callbacks
---

When a patient asks for a call back, someone on the right team needs to be free at the time offered. Callback hours say when each team phones patients and how many calls it can take. Admins set them in the **Callback hours** section of [Settings → Inbox settings](/settings/inbox#callback-hours).

## Set a team's week

Each team has a card with a week of days. For every day:

1. Press the add button for that day to add a range, then pick **from** and **to** times from the lists, which run from 6:00 to 20:00.
2. Add more ranges for a split day, or remove one with its cross. A day with no ranges reads "No calls".
3. Set **Calls per 15 minutes**: how many calls the team can take in each quarter hour, from 1 to 5.

The rules are checked as you go, and the page marks the day:

- "Use times on the quarter hour: :00, :15, :30 or :45."
- "Each range must end after it starts."
- "Ranges on one day must not overlap."
- At most 24 ranges on a day.

A team with no ranges at all reads "No callback hours — this team is never offered as a callback."

## The earliest callback

At the bottom, **Earliest callback** is how many minutes from now the first offer may be, from 15 to 240. A patient is never promised a call sooner than that.

Press **Save**. A toast says "Callback hours saved." If a day is marked, the page tells you to fix the times and save again.

## Where they are used

When staff book a callback from a call on the [Calls](/calls) page, the choices are as soon as possible, or up to three times inside these hours. See [Answer the phone](/help/phone-line) for how calls reach a team.

## On the checklist

**Callback hours** is done when the Billing team has at least one range on some day. The detail names any team still missing. Billing is the team callbacks are offered for today, so start there.

> Keep a quiet quarter hour or two in each range. Calls per 15 minutes is a ceiling, not a target.
