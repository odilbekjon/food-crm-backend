import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import * as schema from './db/schema.js'
import type { Db } from './db/tenant.js'

/**
 * Mahalliy ishlab chiqish serveri: PostgreSQL o'rnatmasdan, PGlite bilan (ma'lumot `.pgdata` papkasida saqlanadi).
 * Haqiqiy joylashtirish uchun emas — faqat dasturlash va sinash uchun (`npm run dev:pglite`).
 */
const pg = new PGlite(process.env.PGDATA ?? './.pgdata')
const db = drizzle(pg, { schema })
await migrate(db, { migrationsFolder: './drizzle' })

// Mahalliy frontend manzillari (Vite turli portlarda ishga tushishi mumkin)
process.env.ALLOWED_ORIGINS ??= [5173, 5174, 5175].flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]).join(',')

const config = { ...loadConfig(), enforceRole: true }
const app = buildApp({ db: db as unknown as Db, config })
const port = Number(process.env.PORT ?? 3000)
await app.listen({ port, host: '127.0.0.1' })
console.log(`Dev server (PGlite): http://127.0.0.1:${port}`)
