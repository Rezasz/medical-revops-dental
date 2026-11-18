---
title: Schedule: the visits the assistant may offer
group: scenarios
order: 85
---

The assistant can offer and book only the visit types listed on [Settings → Schedule](/settings/schedule). Admins edit the rules there. The page is for admins, and on a phone it is read-only. If the assistant says it found no times for a visit, check this page first.

## Each appointment type

Each type is a row of fields, edited in place:

- **Name**, up to 60 characters.
- **Minutes**: from 15 to 240, in steps of 15.
- **Provider**: **Any dentist**, **Any hygienist** or a named provider.
- **Allowed blocks**: **Major production**, **Restorative** or **Hygiene**. Pick at least one. This keeps production time for production work, and a production type says so under its fields.
- **Online booking**: **Bookable** or **Not bookable**, whether patients can book it themselves, and **Notice (minutes)**, how much warning it needs, up to 30 days.
- **Note**, up to 200 characters, for the team.

The list of visit types is fixed: you change a type's rules, you do not add types. A row that is wrong says why beside the field, such as "Pick at least one block." Press **Save**, which is on only once something has changed. A toast says "Schedule rules saved."

## The week template

Below the types, **Week template** shows, for each provider, the blocks of each weekday: major production, restorative, hygiene, lunch and held emergency time. It is read-only. The template itself lives in Dentrix, so change blocks, lunch and held reserves there. If the connector is not set up, a notice says the template could not be read.

A note under the table explains how emergencies are offered: today first, then on the next open day, with the held reserve first and other doctor time after it. Other visit types use the reserve only after it has been released.

## What patients are offered

When the assistant offers times it gives at most three. It matches the visit type to the blocks and provider above, and it respects the notice. See [Write a scenario with the @action picker](/help/write-a-scenario) for the booking actions, and [Practice details and hours](/help/practice-details) for the hours these times fall inside.

> Keep the types few and plain. A patient who asks for "a cleaning" should match exactly one row.
