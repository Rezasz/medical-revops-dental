# Demo data for Reports (LD-28)

**Code:** LD (task LD-28)

Goal: the admin can show Reports in a demo. Settings → Demo leads → Add writes demo agents and demo leads with full
histories; Reports counts them while they exist; Remove deletes all of it.

## Decisions
- Reports include demo data while demo data exists (user, 2026-10-27: "add data for agents … to show reports"),
  with a "Demo data included" notice on Reports. LD-26 kept demo out of Reports; this reverses that on purpose.
- Demo agents: `agents.demo = 1`, stored `active = 0`, `pin_hash NULL`, WhatsApp numbers `+9990000000NN` (no such
  country code). Risk: security-critical (routing real leads, sending WhatsApp, sign-in), so every path refuses them:
  - handover.assign → `agent_demo`; matchPortalAgent / pickRoundRobin skip demo; admin assign route → 409.
  - PATCH /api/agents/:id, POST …/pin, POST …/whatsapp/unlink → 409 `demo_agent`; agentPhones skips demo.
  - push to a demo agent → 0 (inactive already).
- Lead histories are written with explicit timestamps (created → chatting → qualified → handed_over/assigned →
  contacted → viewing → won/lost), never through changeLeadStatus (which stamps now).

## Steps
1. Migration 005: `agents.demo`.
2. db: Agent.demo in contracts/rowToAgent; agentPhones skips demo.
3. Guards: handover assign + match; agent routes.
4. demo/index.ts: demo agents + pipeline leads + event chains; remove deletes agents too.
5. reports/queries.ts: drop the demo filter; GET /api/demo-leads returns agents count.
6. Web: Demo tag + no actions on demo agents; Settings card copy; Reports notice.
7. Tests: real SQLite — guards (planted defects), histories feed overview/agents, remove leaves real data.
