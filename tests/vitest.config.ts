import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['smoke/**/*.test.ts', 'e2e/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
    testTimeout: 60_000,
  },
});
