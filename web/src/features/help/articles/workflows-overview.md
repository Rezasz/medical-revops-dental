---
title: The Workflows page: lifecycle, outreach and reports
group: day
order: 240
---

[Workflows](/workflows), headed "Work that runs itself.", holds outreach, triage, exceptions and reports. Each one is a pattern with your settings. Everyone can read it, and admins switch workflows on and off. The recall workflow in detail is in [Recall and the other workflows](/help/recall).

## The tabs

- **Lifecycle** (the one it opens on): the patient journey as nine stages: **Confirmation**, **Pre-visit**, **Appointment**, **Post-visit**, **Treatment**, **Recall**, **Reactivation**, **Review** and **AR**. Each stage shows how many patients or visits are in it and its workflows as chips. A dashed **Not covered** chip means no workflow on that stage is switched on. Press a stage to see its workflows.
- **Outreach**: cadences that write to patients, such as Recall, Reactivation, No-show follow-up, Speed-to-lead follow-up, Balance reminders, Treatment follow-up and Review requests.
- **Inbound triage**: the scenarios, shown here as well, with a summary of how many answer automatically, how many draft and how many hand off.
- **Exceptions**: back-office checks that put failures in front of a team, such as insurance eligibility, records requests, unsigned notes, content and review-reply approvals, referrals and authorisations.
- **Reports**: the Morning huddle, Treatment list, AR aging and Weekly summary.

A tab shows its count after its name. Exceptions and Reports appear once they hold a workflow. Admins on a computer also get **New workflow**, a copy of a cadence or a blank one, which starts off.

## Reading an outreach cadence

Open a workflow to see a diagram in three lanes:

- **Audience**: who starts, such as patients whose recall is due, with the counts eligible and left out.
- **Code checks**: "Before every send: booked? replied? opted out? Send window, daily caps", with a count of messages held back.
- **Cadence**: each step with its timing and chips for waiting, due today, sent and replied. **Exits** on the right count how patients left: **Booked**, **Replied**, **Ran out of steps**.

The **Settings** tab holds **About**, **Audience**, **Steps**, **Exits**, **When the steps run out** and **Daily cap**. The **Runs** tab lists every patient in the cadence and how each one ended. Switching a workflow on shows a preview first, "Start Recall for N patients?", with who is left out and why.

## Exception and report workflows

**Insurance eligibility** runs every 15 minutes while the office is open. It works through a checklist, and each check shows how many are failing. A failure goes to the Billing queue, where a person chooses **Mark verified**, **Check again** or **Patient will pay themselves**. The **Morning huddle** is prepared each open weekday at 7:00 by default. It is read-only and contacts no patient. **Prepared reports** lets you pick a day or press **Prepare now**.

When a page carries "Includes demo history", some numbers come from the generated demo history, not live activity. When all outreach is paused, a banner says so: resume it from [Today](/help/today).
