import type { FastifyRequest } from 'fastify'
import { requireAuth } from '../auth/guard.js'
import { clock, run, type Deps } from '../context.js'
import { auditLog } from '../db/schema.js'
import type { Tx } from '../db/tenant.js'
import type { Actor } from '../domain/inventory.js'
import { todayISO } from '../domain/util.js'

/** Natija id (matn) yoki `{ id }` obyekti bo'lsa, audit yozuviga shu id yoziladi. */
function entityIdOf(result: unknown): string | undefined {
  if (typeof result === 'string') return result
  const id = (result as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : undefined
}

export interface AuditSpec {
  action: string
  entity: string
  /** true bo'lsa, natija (masalan, o'chirilgan qator nusxasi) audit yozuviga `data` sifatida saqlanadi */
  keep?: boolean
}

/**
 * Yozish amalini bitta tranzaksiyada bajaradi: do'kon konteksti (RLS), muallif (xodim), server vaqti
 * va audit jurnali. Biznes qoidasi buzilsa, tranzaksiya to'liq bekor qilinadi.
 */
export function createMutate(deps: Deps) {
  return async function mutate<T>(request: FastifyRequest, audit: AuditSpec, fn: (tx: Tx, actor: Actor) => Promise<T>): Promise<T> {
    const auth = requireAuth(request)
    const now = clock(deps)
    const actor: Actor = { shopId: auth.shopId, employeeId: auth.employeeId, now, today: todayISO(now, deps.config.timezone) }
    return run(deps, { shopId: auth.shopId }, async (tx) => {
      const result = await fn(tx, actor)
      const params = request.params as { id?: string } | undefined
      await tx.insert(auditLog).values({
        shopId: auth.shopId,
        userId: auth.user.id,
        action: audit.action,
        entity: audit.entity,
        entityId: entityIdOf(result) ?? params?.id ?? '',
        data: audit.keep ? (JSON.parse(JSON.stringify(result)) as object) : {},
      })
      return result
    })
  }
}
