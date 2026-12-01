import { sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import type * as schema from './schema.js'

/** node-postgres ham, PGlite ham shu turga mos keladi. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function uuidLiteral(value: string) {
  if (!UUID.test(value)) throw new Error('Noto‘g‘ri identifikator')
  return value
}

export interface TenantContext {
  shopId?: string
  userId?: string
  /** Sinovlarda: RLS ta'sirida bo'lish uchun ilova roliga o'tish (ishlab chiqarishda ulanish allaqachon `app_user`) */
  enforceRole?: boolean
}

/**
 * Tranzaksiya ichida joriy do'kon/foydalanuvchini o'rnatadi. RLS siyosatlari shu qiymatlarga
 * qarab ishlaydi. `SET LOCAL` tranzaksiya tugagach o'zi tozalanadi, shuning uchun ulanish
 * havzasida (pool) bir do'kon qiymati boshqasiga o'tib qolmaydi.
 */
export async function withContext<T>(db: Db, ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    if (ctx.enforceRole) await tx.execute(sql.raw('SET LOCAL ROLE app_user'))
    if (ctx.shopId) await tx.execute(sql.raw(`SET LOCAL app.shop_id = '${uuidLiteral(ctx.shopId)}'`))
    if (ctx.userId) await tx.execute(sql.raw(`SET LOCAL app.user_id = '${uuidLiteral(ctx.userId)}'`))
    return fn(tx)
  })
}
