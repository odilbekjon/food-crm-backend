// Mahalliy HAQIQIY PostgreSQL (embedded-postgres) — ishlab chiqarish yo'lini (rollar, migratsiya, pool) sinash uchun.
// Ishga tushirish: `node scripts/pg-real-dev.mjs` (Ctrl+C bilan to'xtatiladi). Ma'lumot `.pgdata-real` papkasida saqlanadi.
import { existsSync } from 'node:fs'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'

const port = Number(process.env.PG_PORT ?? 54329)
const dir = process.env.PG_DIR ?? './.pgdata-real'
const fresh = !existsSync(dir)
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'ownerpw', port, persistent: true, onLog: () => {}, onError: () => {} })

if (fresh) await server.initialise()
await server.start()
if (fresh) {
  await server.createDatabase('foodcrm')
  const owner = new pg.Client({ connectionString: `postgres://postgres:ownerpw@127.0.0.1:${port}/foodcrm` })
  await owner.connect()
  // Ishlab chiqarishdagi kabi: avval rollar, keyin migratsiya (u `app_user` mavjud bo'lsa, qayta yaratmaydi)
  await owner.query(`CREATE ROLE app_user NOLOGIN`)
  await owner.query(`CREATE ROLE foodcrm_app LOGIN PASSWORD 'apppw' IN ROLE app_user`)
  await owner.end()
}
console.log(`Postgres tayyor: postgres://foodcrm_app:apppw@127.0.0.1:${port}/foodcrm (egasi: postgres/ownerpw)`)

const stop = async () => {
  await server.stop()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
setInterval(() => {}, 1 << 30)
