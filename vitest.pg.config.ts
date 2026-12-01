import { defineConfig } from 'vitest/config'

/** Haqiqiy PostgreSQL (embedded-postgres) bilan sinovlar: `npm run test:pg` */
export default defineConfig({
  test: {
    include: ['test/**/*.pg.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
})
