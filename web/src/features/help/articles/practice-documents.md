---
title: Teach it from your documents
group: teach
order: 70
items: knowledge
---

The assistant answers from what you give it: parking, policies, after-care and the like. Each document is a topic. When a patient asks, the assistant looks up the best passages, and the Playground trace shows which document an answer came from. Open [Assistant → Knowledge](/assistant/knowledge).

## Add a document

Admins press **Add document**. Staff can read documents but not add them.

1. Give it a **Title**, up to 120 characters.
2. Choose a **Source**: **Paste text**, **Upload a file** or **PDF text**. A file must be a .txt or .md of at most 200 KB. For a PDF, paste its text instead.
3. Optionally name where the text came from in **File name**.
4. Write or paste the body, up to 100,000 characters. A line that starts with # begins a new passage, so use short headed sections.
5. Choose **Review every**: 3 months, 6 months or 12 months.
6. Leave **The assistant may use this** on, and press **Save**.

One topic per document works best. Write plainly and avoid prices and clinical promises, which the guardrails will not let the assistant repeat.

## Status and keeping it fresh

The list shows **Document**, **Source**, **Last read** and **Status**: **Synced**, **Processing**, **Out of date** or **Off**. A document goes out of date when its review period passes. Open it, check the text and press **Mark reviewed**. An admin can also **Delete** a document.

## Try it

At the foot of the page, **Try it** takes a question: "Ask like a patient would". It lists up to three passages, best first, each linking to its document with the matching words marked. If the right passage is missing, edit that document.

## From past chats

Admins see **From past chats** below **Try it**. **Read past chats** reads up to ten replies your team sent patients in the last 90 days, ones no earlier read has seen, and the AI rewrites each one worth keeping as a general question and answer, such as "Is there parking?". It passes over anything about one patient: their visits, records, balance, treatment or health, prices and diagnoses. The app also refuses any suggestion that still holds a name from the patient's record or their household's, an email, a phone number, a long number, a date or a link to a website, or that a reply guardrail would stop.

Nothing reaches the assistant until you approve it. Each suggestion opens under **To review** with its question and answer: change the wording if needed, then **Approve**, or **Dismiss** it. Your wording is checked the same way, so a name or a price is refused with the reason. Approved answers are kept together in one document, **Answers from past chats**, which the assistant searches like any other. It is written from the answers, so edit or **Remove** them under **In the assistant's knowledge**, not on the document. A demo reset clears the answers with the chats; the document stays, as an ordinary one you can edit or delete. The audit log records each read with its counts, a read that stopped part way included, and each approval or dismissal, without the words.

Read the suggestions closely, and open **See the chat it came from** when in doubt: the app catches the names on a patient's and their household's records, but not a name the patient typed about someone else, and a chat not linked to a patient record has no names to check at all.

## On the checklist

The checklist item **Practice documents** is done when at least one document is enabled and none of the enabled ones is out of date. If it shows "out of date", review that document.

> Anything the assistant should do, rather than know, belongs in a scenario. See [Write a scenario with the @action picker](/help/write-a-scenario).
