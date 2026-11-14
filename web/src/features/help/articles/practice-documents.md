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

## On the checklist

The checklist item **Practice documents** is done when at least one document is enabled and none of the enabled ones is out of date. If it shows "out of date", review that document.

> Anything the assistant should do, rather than know, belongs in a scenario. See [Write a scenario with the @action picker](/help/write-a-scenario).
