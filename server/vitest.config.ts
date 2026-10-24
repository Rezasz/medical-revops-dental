import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // A run that collects zero tests is a failure, not a pass.
    passWithNoTests: false,
    testTimeout: 15_000,
  },
});
