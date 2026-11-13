import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // test/: the cross-module attack tests (FD-64's calls.attack.test.ts) beside their shared rigs.
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    // A run that collects zero tests is a failure, not a pass.
    passWithNoTests: false,
    testTimeout: 15_000,
  },
});
