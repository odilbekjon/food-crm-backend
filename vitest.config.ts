import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Haqiqiy PostgreSQL sinovlari alohida: `npm run test:pg`
    exclude: ['**/node_modules/**', '**/*.pg.test.ts'],
    // Parol xeshlash (scrypt) ataylab sekin; PGlite ishga tushishi ham vaqt oladi.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
