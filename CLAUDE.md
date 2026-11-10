# Medical RevOps (dental)

Lead Desk (Prima, real estate) being rebuilt as **Medical RevOps**, an AI front desk and practice-operations app; the
first install is **Atlantic Dental** (Phoenix), on fictional patients, with Dentrix and every other external system
mocked. Design: `docs/superpowers/specs/2026-11-10-medical-revops-dental-design.md`. Plan and task contracts:
`docs/superpowers/plans/2026-11-10-medical-revops-dental.md`. State and next steps: `HANDOFF.md`.

## Hard rules
- **Never push to Prima's repository, and never change git remotes.** `origin` is this product's own private
  repository, `Rezasz/medical-revops-dental` (since 2026-11-10). Prima's `Rezasz/prima-lead-desk` is the remote `prima`,
  with its push URL disabled: its `main` deploys Prima's live app. Push to `origin` only when the user asks.
- Never run git inside the `.claude/worktrees/agent-*` folders dated Oct 24: they are copies whose `.git` points at
  Prima's repository. Never merge from them.
- Fictional patients only — no real patient data in the database, fixtures, logs or prompts. Real staff names
  (Dr. Ashtiani, Erika Sales RDH, Benita) appear only in the Atlantic install seed; tests use invented names.
- Logs, error bodies and the browser console carry ids and error-class names only, never patient details or message
  text.
- `server/src/mocks/` is a second process that plays the external systems; app code never imports from it.
- Every outbound patient message goes through the send gate; nothing else calls a channel provider's `send`.

## Code conventions
While the plan is running, its "Global Constraints" and "Conventions for every task" sections are the conventions
(layout, contracts barrel, migrations, clock, tests).

## Commands
- Install: `pnpm install --frozen-lockfile --offline`
- One test file: `pnpm --filter server exec vitest run <path>` (or `--filter web`)
- Gate: `pnpm -r typecheck && pnpm -r build && pnpm -r test`
