import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

/**
 * Migratsiyalarni baza egasi (MIGRATION_DATABASE_URL) bilan bajaradi; ilova esa cheklangan `app_user` a'zosi bilan ishlaydi.
 * Papka manzili fayl joylashuviga nisbatan — qaysi papkadan ishga tushirilishidan qat'i nazar topiladi.
 */
export async function runMigrations(url: string): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 30_000 })
  try {
    await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) })
  } finally {
    await pool.end()
  }
}

// `npm run db:migrate` (yoki `node dist/db/migrate.js`) sifatida to'g'ridan-to'g'ri ishga tushirilganda
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL
  if (!url) throw new Error('MIGRATION_DATABASE_URL yoki DATABASE_URL o‘rnatilmagan')
  await runMigrations(url)
  console.log('Migratsiyalar bajarildi')
}
