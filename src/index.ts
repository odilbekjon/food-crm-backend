import { lt } from 'drizzle-orm'
import { buildApp } from './app.js'
import { createDb, createPool } from './db/client.js'
import { runMigrations } from './db/migrate.js'
import { sessions } from './db/schema.js'

/**
 * Ishlab chiqarish serveri. `MIGRATION_DATABASE_URL` berilsa, ishga tushishda migratsiyalar bajariladi
 * (bepul hostinglarda alohida "pre-deploy" qadami bo'lmagani uchun qulay).
 */
if (process.env.MIGRATION_DATABASE_URL) {
  await runMigrations(process.env.MIGRATION_DATABASE_URL)
  console.log('Migratsiyalar bajarildi')
}

const pool = createPool()
const db = createDb(pool)
const app = buildApp({ db })
const port = Number(process.env.PORT ?? 3000)

// Muddati o'tgan sessiyalarni vaqti-vaqti bilan tozalash (sessiya sinov paytida ham tekshiriladi, bu faqat hajmni kamaytiradi)
const cleanup = setInterval(() => {
  db.delete(sessions)
    .where(lt(sessions.expiresAt, new Date()))
    .catch((error: Error) => app.log.warn({ err: error.message }, 'Sessiyalarni tozalab bo‘lmadi'))
}, 6 * 3_600_000)
cleanup.unref()

// Joylashtirish vaqtida (SIGTERM) joriy so'rovlar tugatilib, ulanishlar yopiladi
let closing = false
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return
    closing = true
    app.log.info({ signal }, 'To‘xtatilmoqda')
    void app
      .close()
      .then(() => pool.end())
      .finally(() => process.exit(0))
  })
}

try {
  await app.listen({ port, host: '0.0.0.0' })
} catch (error) {
  app.log.error(error)
  process.exit(1)
}
