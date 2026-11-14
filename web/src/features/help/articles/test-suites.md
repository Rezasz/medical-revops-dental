---
title: Prove it with a test suite
group: prove
order: 200
items: prove
---

A test suite runs saved patient conversations against your current setup and tells you which still behave as you expect. Nothing is sent or booked. Open [Assistant → Tests](/assistant/tests). Setup is not finished until a suite has passed.

## Make cases

A test case is a conversation with the answers you expect. The easiest way to make one is to play it in the [Playground](/playground) and press **Save as test case**. You can also edit one in the **All cases** list. A case has:

- a **Title**;
- the patient's messages;
- what you expect: a **Scenario**, or "None matched"; a **Guardrail**; **Actions that must run** and **Actions that must not run**; a **Handoff team**, or "No handoff"; and the **No amount in any reply** switch, on by default.

## Make a suite

Press **New suite**, name it (up to 80 characters), pick a **Language**, or "Any language", and add cases from the list. Order them with the arrows. A suite page shows how many cases it holds and its **Pass rate per run**.

## Run it

Admins press **Run suite**; **Stop** ends a run. The result table has **Case**, **Result** and **What went wrong**, and a case shows the assistant's reply and its steps. The reason a suite cannot run is written under its name.

**Compare models** runs the suite once on each of two models, chosen as **Model A** and **Model B**, one after the other with **Run comparison**. Each run is a dry run. It needs two models to be set up; they are on the AI models part of [Settings → Integrations](/settings/integrations#ig-ai).

## What counts as proven

The checklist item **Proven by a test suite** is done when, for every language you have switched on, a suite of that language passed in its latest run on your current setup. Change a scenario, the assistant's settings, the guardrails, the callback hours, the practice details, the documents or the model, and the earlier pass no longer counts. The detail then reads "Not yet proven" with the language. Run the suite again.

> Keep a suite for each language, and save a case whenever a patient message goes wrong in real life. See [Try it in the Playground](/help/playground) for how.
