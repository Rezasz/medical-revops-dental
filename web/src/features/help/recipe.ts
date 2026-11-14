// "The recipe" (plan FD-82): the design's strip of six moves for writing a scenario, each with one line and the article it opens.

export const RECIPE: readonly { n: number; title: string; line: string; slug: string }[] = [
  { n: 1, title: 'How does it start?', line: 'Pick the patient message or event that sets the scenario going.', slug: 'write-a-scenario' },
  { n: 2, title: 'Name the situation', line: 'Give it a plain name, so your team knows it when it shows up.', slug: 'write-a-scenario' },
  { n: 3, title: 'Write the steps', line: 'Say what the assistant does next, one step at a time.', slug: 'write-a-scenario' },
  { n: 4, title: 'Check the limits', line: 'See what the guardrails already forbid before you rely on a step.', slug: 'guardrails' },
  { n: 5, title: 'Route the exceptions', line: 'Decide which team takes over when the assistant cannot finish.', slug: 'teams-and-handoffs' },
  { n: 6, title: 'Test, then go live', line: 'Run a test suite over the scenario, then switch it on.', slug: 'test-suites' },
];
