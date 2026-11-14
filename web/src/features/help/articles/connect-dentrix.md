---
title: Connect Dentrix and the other practice systems
group: scenarios
order: 80
items: dentrix, systems
---

Scenarios can look up and change things in your practice systems: find an open time, book it, check a patient's chart. Those actions need a connector. Admins set them up in the **Practice systems** section of [Settings → Integrations](/settings/integrations#ig-practice). In a fictional-mode install the systems behind these roles are stand-ins, so nothing real is read or written.

## The four roles

The section lists one row per role, each with a status tag and the name of its connector:

- **Practice management**: where Dentrix connects.
- **Insurance eligibility**.
- **Payer portals**.
- **Referral network**.

The tag reads **Not set up**, **Off**, **Not tested**, **Working** or **Failing**. A failing role shows its reason in plain words under its name.

## Add a connector

1. On a role that is **Not set up**, press **Add connector**.
2. The provider is an **MCP connector**. Give it a **Name** and type its **Server URL**. An address the app may not call is refused with "That address isn't allowed."
3. Press **Add MCP connector**.
4. On the new row, press **Set** beside **Auth header** and **Webhook signing secret** and save each. Secrets are write-only.
5. Press **Test**. The tag moves to **Working**, or says in words what failed.
6. Turn **Enabled** on.

## Sync and allow tools

An MCP connector's row has a **Sync tools** button. It reads the tools the server offers and lists them with a switch each, **Allow** or not. Only tools in the Medical RevOps contract can be allowed. A tool the app does not use reads "Not used by Medical RevOps"; one the server did not list reads "Not listed by the server"; one whose inputs differ reads "Its inputs don't match the contract". A summary tag shows how many of the expected tools are available.

**Try a read tool** at the foot of the section calls one read-only tool with JSON arguments of at most 4 KB, so you can see a real answer before a scenario depends on it.

## On the checklist

- **Connect Dentrix** is done when the practice management role has a connector.
- **Eligibility, payer portals, referrals** is done when all three of those roles do. It shows how many of the three are connected.

Once Dentrix is connected, its actions appear in the scenario editor's @ picker. See [Write a scenario with the @action picker](/help/write-a-scenario).
