import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema.js'

/** DATABASE_URL ilova roli (`app_user`, RLS ta'sirida) bilan ulanishi kerak — egasi/superuser bilan emas. */
export function createPool(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL o‘rnatilmagan')
  const pool = new Pool({
    connectionString,
    max: Number(process.env.DB_POOL_MAX ?? 10),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  })
  // Bulutli bazalar (masalan Neon) bo'sh ulanishni o'zi uzadi — bu jarayonni to'xtatmasligi kerak.
  pool.on('error', (error) => console.error('DB pool xatosi (e’tiborsiz qoldirildi):', error.message))
  return pool
}

export function createDb(pool: Pool) {
  return drizzle(pool, { schema })
}
