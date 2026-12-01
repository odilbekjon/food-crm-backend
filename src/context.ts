import type { Config } from './config.js'
import { withContext, type Db, type TenantContext, type Tx } from './db/tenant.js'

export interface Deps {
  db: Db
  config: Config
  /** Joriy vaqt (sinovlarda almashtiriladi) */
  now?: () => Date
}

export const clock = (deps: Deps): Date => (deps.now ? deps.now() : new Date())

/** Tranzaksiya ichida do'kon/foydalanuvchi kontekstini o'rnatib ishlaydi (RLS uchun). */
export function run<T>(deps: Deps, ctx: Omit<TenantContext, 'enforceRole'>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withContext(deps.db, { ...ctx, enforceRole: deps.config.enforceRole }, fn)
}
