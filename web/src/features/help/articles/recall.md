---
title: Recall and the other workflows
group: reach
order: 170
items: recall
---

A workflow reaches patients first, on a schedule, instead of waiting for them to write. The [Workflows](/workflows) page, headed "Work that runs itself", holds them. Recall is the one that matters most to a dental practice: patients due, or overdue, for a cleaning.

## The recall cadence

[Recall](/workflows/recall) is a seven-step cadence around each patient's due date. Every step goes out at 10:00 practice time:

1. 30 days before the due date: an SMS or email, "Time to book your cleaning".
2. On the due date: an SMS.
3. 14 days after: an SMS reminder.
4. 30 days after: the assistant starts a text conversation and offers to book it.
5. 45 days after: an assistant call, falling back to a text if nobody answers.
6. 60 days after: a second call or text.
7. 90 days after: a reactivation message, "We miss you".

A patient leaves the cadence the moment they book or reply. If nobody has answered after the last step, the workflow creates a task for the Front Office team: "Recall: no reply after 90 days". Every text ends with a STOP line, has a Spanish twin, and never mentions an amount or a diagnosis.

## Switch it on

An admin opens the workflow and flips its switch. Before anything is sent, a sheet titled "Start Recall for N patients?" shows how many will start today against the daily cap, who is left out and why (opted out, no mobile number, the assistant off, inactive, already in another workflow), and the first messages. Choose **Switch on**. Switching off asks you to confirm first.

When all outreach is paused, a banner reads "All outreach is paused. Workflows wait where they are until it is resumed."

## Change the cadence

The workflow's **Settings** tab holds **About**, **Audience**, **Steps**, **Exits**, **When the steps run out** and **Daily cap**. The daily cap is the most patients started in a day, and each patient still gets at most one message a day and three a week. The **Runs** tab lists who is in the cadence and how each ended: **Booked**, **Replied**, **Opted out**, **Ran out of steps** and so on. Audiences come from Dentrix, synced every 5 minutes.

## The other workflows

The page also holds **Balance reminders** (never with an amount), **Treatment follow-up**, **Reactivation**, **No-show follow-up** and **Speed-to-lead follow-up**. They work the same way: an audience, a few steps, exits, a daily cap, a switch-on preview.

## On the checklist

**Recall is on** is done when the Recall workflow's status is on.

> Reach-out messages go out through the same send checks as every other message, and a patient who has opted out is never texted. See [Your review link, with no gating](/help/review-link) for a message of the same kind.
