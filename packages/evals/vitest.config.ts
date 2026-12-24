import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'evals',
    include: ['src/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
