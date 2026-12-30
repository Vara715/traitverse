import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', '{apps,packages}/**/src/**/*.test.ts'],
    // Parallel CPU-heavy simulations can starve the default five-second tests.
    // Match the baseline's total Vitest concurrency without extending deadlines.
    minWorkers: 1,
    maxWorkers: 3,
  },
})
