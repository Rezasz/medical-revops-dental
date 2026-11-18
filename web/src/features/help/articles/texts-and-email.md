---
title: Connect texts and email
group: channels
order: 10
items: sms, email, whatsapp
---

Texts, email and WhatsApp all land in one shared inbox, and the assistant answers on each of them with the same scenarios and the same guardrails. An admin connects them once, on the Channels part of [Settings → Integrations](/settings/integrations#ig-channels). Staff do not see that page, so ask your front office lead if a line looks disconnected.

## Add a texts or email line

1. Open Settings → Integrations and find the **Channels** section.
2. Choose **Add**, pick a provider from the list this install offers, and give the line a name.
3. Fill in the line's fields. A texts or phone line asks for **From number**; an email line asks for **From address**. A number must already be in full international form: a plus sign, the 1 for the United States, and ten digits, with no spaces or dashes.
4. Press the **Add** button that names your provider. The new row appears with its status tag, **Not tested**.
5. Under the row, press **Set** beside **API key** and **Webhook signing secret**, paste each value and save. Keys are encrypted and never shown again; you can only **Replace** or **Clear** them later.
6. Press **Test**. A failed test says why in plain words, for example "The provider refused the key." Fix the key and test again.
7. Turn the **Enabled** switch on.

The setup checklist marks **Texts (SMS)** and **Email** done once the line is enabled. A demo install starts on a mock line that texts no real phone. To text real phones through Twilio or Infobip, see [Integrations](/help/integrations).

## WhatsApp and the "No BAA" tag

WhatsApp Business has its own card in the same section, with a **Link WhatsApp** button that shows a QR code to scan from the practice's business phone. Once scanned it reads **WhatsApp linked**.

The card carries a tag, **No BAA — not for real patients**. WhatsApp's terms give no business associate agreement, so protected health information must not travel over it. The tag is a warning that always shows; it blocks nothing. That is also why WhatsApp is **optional** on the checklist: it never counts toward your progress, done or not.

> Keep WhatsApp for demos and fictional patients only. Use texts and email for real ones.

## Check it works

Use the Playground to play a patient on each channel before you rely on it: [Try it in the Playground](/help/playground). The greetings patients see first are written in [Name your assistant and write its greetings](/help/name-and-greetings).
