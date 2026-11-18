---
title: The audit log: who did what, and when
group: prove
order: 215
---

The [Audit log](/audit) is a record of who did what, and when. It is for admins, it is read-only, and nothing in it can be edited or deleted. Opening a patient record counts as something done, so it is written down too.

## Reading it

The table has the columns **Time**, **Who**, **Action**, **Target** and **Detail**, newest first. **Who** is a person's name, **System**, **Assistant**, **Owner (break-glass)** for the emergency login, or **Anonymous** when no one was signed in. The **Action** menu above the table filters the list to one kind of action, and **Load older** brings in earlier rows.

Typical rows are "Signed in", "Sign-in refused", "Opened a patient record", "Listed patients", "Opened a conversation", "Issued a temporary password", "Changed their password", "Paused all outreach", "Switched a guardrail" and "Added a number to the demo allowlist". Changes to integrations, secrets, teams, scenarios, macros, workflows and test suites are recorded too.

## What it holds

The log holds ids and section names, never a patient's details or the text of a message. A target reads as a kind and an id, such as a patient's id, with a detail such as which section of the record was opened. A secret's value is never written, only that it was set or cleared.

## Using it

- Find out who changed a setting that behaves differently today: filter by **Changed a setting** or by the kind of thing, such as **Edited a scenario**.
- Check that records are opened for a reason: filter by **Opened a patient record**. Open only the records you need.
- After an emergency sign-in, filter or scan for **Owner (break-glass)**.

> Try it: open any patient, then come back here. Your visit is at the top, one row for each section you opened. See [The Patients page](/help/patients).
