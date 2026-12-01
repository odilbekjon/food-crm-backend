import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Deps } from '../context.js'
import { AppError, forbidden, unauthorized } from '../errors.js'
import { loadActiveMemberships } from './memberships.js'
import { can, type Module, type Role } from './permissions.js'
import { findSession } from './sessions.js'

export const SESSION_COOKIE = 'sid'

export interface AuthContext {
  sessionId: string
  user: { id: string; name: string; email: string; phone: string; createdAt: string }
  memberships: Array<{ shopId: string; role: Role }>
  /** Joriy do'kon va undagi rol */
  shopId: string
  role: Role
  /** Joriy do'kondagi xodim yozuvi (savdo/hujjat muallifi uchun) */
  employeeId: string | null
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Cookie bo'yicha sessiyani topadi; do'kon `X-Shop-Id` sarlavhasi (faqat o'z a'zoliklari ichidan) yoki birinchi a'zolik. */
export async function authenticate(deps: Deps, request: FastifyRequest): Promise<AuthContext> {
  const token = request.cookies[SESSION_COOKIE]
  if (!token) throw unauthorized()
  const session = await findSession(deps, token)
  if (!session) throw unauthorized()

  const rows = await loadActiveMemberships(deps, session.userId)
  if (rows.length === 0) throw forbidden()

  const requested = request.headers['x-shop-id']
  let current = rows[0]!
  if (typeof requested === 'string') {
    const found = UUID.test(requested) ? rows.find((row) => row.shopId === requested) : undefined
    if (!found) throw forbidden()
    current = found
  }
  return {
    sessionId: session.sessionId,
    user: { id: session.userId, name: session.name, email: session.email, phone: session.phone, createdAt: session.createdAt.toISOString() },
    memberships: rows,
    shopId: current.shopId,
    role: current.role,
    employeeId: current.employeeId,
  }
}

/** Marshrut uchun: kirgan bo'lishi shart, ixtiyoriy ravishda bo'lim ruxsati (ko'rish yoki to'liq). */
export function protect(deps: Deps, access?: { module: Module; need: 'view' | 'full' }) {
  return async (request: FastifyRequest, _reply: FastifyReply) => {
    const auth = await authenticate(deps, request)
    if (access && !can(auth.role, access.module, access.need)) throw new AppError(403, 'forbidden', 'Bu amal uchun ruxsat yo‘q')
    request.auth = auth
  }
}

export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw unauthorized()
  return request.auth
}
