---
title: Answer the phone
group: channels
order: 30
items: voice
---

A voice agent can pick up calls using the same scenarios and guardrails as chat. Setting it up is two steps: connect a phone line, then choose when the agent answers.

## Connect the line

An admin adds the line on the Channels section of [Settings → Integrations](/settings/integrations#ig-channels), the same way as texts: add a provider, fill in **From number**, set the **API key** and **Webhook signing secret**, press **Test**, then turn **Enabled** on. The steps are in [Connect texts and email](/help/texts-and-email). The setup checklist calls this item **Phone line**.

## Choose when the agent answers

Open [Calls](/calls). In the header sits a pill such as "Voice agent · After hours + overflow". Admins click it to pick one of five modes and press **Save**:

- **Off**: never. The front desk answers every call.
- **After hours**: only when you are closed.
- **Overflow**: when the front desk is busy.
- **After hours + overflow**: when you are closed or the front desk is busy. This is the default.
- **Always**: every call.

A green, pulsing dot means the agent would answer a call right now. Staff see the pill but cannot change it.

If no line is connected, the pill reads "No phone line connected" in amber and admins get a link to connect one. If the assistant has no language model, the picker warns that the agent cannot pick up yet.

## Overflow and handing over to a person

This app has no ring-time setting. For overflow, the phone provider tells the app on each incoming call whether the front desk is busy, and the coverage rule uses that. The Calls page cannot show it ahead of time, so with the front desk open, the pill's dot stays grey in Overflow mode until a call arrives.

When the agent hands a call over, the right team is rung. Which team that is comes from the scenario: see [Teams and handoffs](/help/teams-and-handoffs). The person patients can ask for by name is set in [Name your assistant and write its greetings](/help/name-and-greetings).

## Read the calls

The list filters by **All**, **Voice agent**, **Staff** and **Handed off**. Open a call for its summary, transcript and outcome. A call you took by hand can be added with **Log a call**.
