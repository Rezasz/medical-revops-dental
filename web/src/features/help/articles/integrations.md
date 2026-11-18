---
title: Integrations: models, channels and practice systems
group: channels
order: 6
---

[Settings → Integrations](/settings/integrations), headed "Everything the front desk talks to", is where an admin connects everything outside the app. Staff do not see it, and on a phone it asks you to use a computer. Keys are encrypted and never shown again: a key shows only as **Set**, with **Replace** and **Clear**. The page has four parts, each a card of rows.

## AI models

[AI models](/settings/integrations#ig-ai) take a provider, OpenAI or DeepInfra: add it, press **Set** beside its key and press **Test**. Below sits **Model per task**, one row for each job: **Patient chat**, **Phone calls**, **Sorting messages**, **Drafting**, **⌘K assistant**, **Voice notes**, **Review replies**, **Content** and **Content series**. Pick a provider, type the model name and press **Save models**. **Check** asks that model a question and says "Answered in" so many milliseconds, or why it could not. Check is off for a task whose provider has no key, and until you save. For phone calls, pick a fast model: a caller hears the wait.

## Channels

[Channels](/settings/integrations#ig-channels) holds the texts, email and voice lines, WhatsApp and website chat. For a line: add a provider, fill in the **From number** (a plus sign, the 1 and ten digits) or **From address**, set the **API key** and the webhook secret, press **Test**, then turn **Enabled** on. Only one enabled line holds each role, so turn the old one off before you turn a new one on. The steps are in [Connect texts and email](/help/texts-and-email) and [Answer the phone](/help/phone-line). **Website chat** is built in, with nothing to connect: [Put chat on your website](/help/website-chat).

### Real text messages (Twilio and Infobip)

A demo install starts on **Mock SMS**, a stand-in that texts no real phone. To text real phones, add **Twilio SMS** or **Infobip SMS** instead, one SMS provider at a time:

1. Turn **Mock SMS** off.
2. Add the provider. For **Twilio SMS** fill in the **Account SID**, the **From number** and, if you use one, a **Messaging Service SID**, then set the **Auth Token**. For **Infobip SMS** fill in the **Base URL**, which is https://api.infobip.com or your account's own address, such as https://abc123.api.infobip.com, and the **From number**, then set the **API key** and the **Webhook secret**.
3. Press **Test**. It reads the account or its logs and sends nothing.
4. Turn **Enabled** on.
5. For **Twilio**, in its console, point incoming messages at your app's address followed by /webhooks/twilio/sms. Ask whoever installed the app for the exact address.

For **Infobip**, make a webhook secret of at least 16 characters, a shorter one protects nothing, and set it on the Infobip row. Infobip has no box for an incoming-message address, so in its portal, under Developer Tools › Subscriptions Management:

- Add a security setting built from that secret. Basic is recommended, with the secret as the password.
- Add a notification profile for your app's address followed by /webhooks/infobip/sms.
- Add a second notification profile for /webhooks/infobip/sms/status. Keep it **standalone**, linked to no subscription, or delivery reports are refused and texts stay **Sent**.
- Add one subscription for SMS, event Inbound message, using the first profile.

Then, on the number, choose SMS › Inbound configuration › Apply subscription.

To go back, turn the real provider off and **Mock SMS** on. In a demo install, while a real SMS provider or WhatsApp is on, the app texts only numbers on the demo list: see [Setup and settings](/help/setup-and-settings).

A text a carrier filters shows in the thread as **Not delivered**. US carriers filter texts from a long number that is not registered for 10DLC, or from a toll-free number that is not verified, so register the number before a real practice depends on it.

## Practice systems and growth platforms

[Practice systems](/settings/integrations#ig-practice) has four roles: Practice management, where Dentrix connects, Insurance eligibility, Payer portals and Referral network. **Growth platforms** works the same way for advertising, social accounts, reviews and search tracking. Each role shows a tag: **Not set up**, **Off**, **Not tested**, **Working** or **Failing**. A connector's **Sync tools** button lists the actions it offers, each with an **Allow** switch, and **Try a read tool** runs one read-only action. The steps are in [Connect Dentrix and the other practice systems](/help/connect-dentrix).

> In a fictional-data install every outside system is a stand-in, and nothing real is read or written.
