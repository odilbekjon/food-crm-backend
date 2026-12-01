import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { SESSION_COOKIE, protect, requireAuth, type AuthContext } from '../auth/guard.js'
import { burnPasswordCheck, hashPassword, verifyPassword } from '../auth/password.js'
import { changePasswordSchema, loginSchema, profileSchema, signupSchema } from '../auth/schemas.js'
import { loadActiveMemberships } from '../auth/memberships.js'
import { createSession, destroyOtherSessions, destroySession } from '../auth/sessions.js'
import { clock, run, type Deps } from '../context.js'
import { auditLog, employees, memberships, paymentMethods, shops, units, users } from '../db/schema.js'
import { AppError, isUniqueViolation, parse } from '../errors.js'

function setSessionCookie(deps: Deps, reply: FastifyReply, token: string, expiresAt: Date) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: deps.config.secureCookies,
    sameSite: deps.config.crossSiteCookies ? 'none' : 'lax',
    path: '/',
    expires: expiresAt,
  })
}

/** Daqiqada `max` ta urinish; sinovlarda o'chirilishi mumkin. */
const limit = (deps: Deps, max: number): { rateLimit: false | { max: number; timeWindow: string } } => ({ rateLimit: deps.config.rateLimits ? { max, timeWindow: '1 minute' } : false })

const DEFAULT_UNITS = [
  { id: 'dona', name: 'Dona', allowDecimal: false },
  { id: 'kg', name: 'Kilogramm (kg)', allowDecimal: true },
  { id: 'litr', name: 'Litr', allowDecimal: true },
  { id: 'gramm', name: 'Gramm', allowDecimal: false },
]
const DEFAULT_PAYMENT_METHODS = [
  { id: 'cash', name: 'Naqd', enabled: true },
  { id: 'card', name: 'Karta', enabled: true },
  { id: 'credit', name: 'Nasiya', enabled: true },
]

/** Joriy foydalanuvchi, uning do'konlari (nomlari bilan) va hozirgi do'kondagi roli. */
async function describeSession(deps: Deps, auth: AuthContext) {
  const shopsInfo = await Promise.all(
    auth.memberships.map(async (membership) => {
      const [shop] = await run(deps, { shopId: membership.shopId }, (tx) =>
        tx.select({ name: shops.name }).from(shops).where(eq(shops.id, membership.shopId)),
      )
      return { shopId: membership.shopId, shopName: shop?.name ?? '', role: membership.role }
    }),
  )
  return { user: auth.user, current: { shopId: auth.shopId, role: auth.role }, memberships: shopsInfo }
}

export function authRoutes(app: FastifyInstance, deps: Deps) {
  app.post('/auth/signup', { config: limit(deps, 5) }, async (request, reply) => {
    const input = parse(signupSchema, request.body)
    const userId = randomUUID()
    const shopId = randomUUID()
    const passwordHash = await hashPassword(input.password)
    try {
      await run(deps, { shopId, userId }, async (tx) => {
        await tx.insert(users).values({ id: userId, email: input.email, passwordHash, name: input.name, phone: input.phone })
        await tx.insert(shops).values({ id: shopId, name: input.storeName, phone: input.phone })
        const [employee] = await tx
          .insert(employees)
          .values({
            shopId,
            name: input.name,
            phone: input.phone,
            position: 'Egasi',
            role: 'owner',
            hireDate: new Date().toISOString().slice(0, 10),
            salaryType: 'monthly',
          })
          .returning({ id: employees.id })
        await tx.insert(memberships).values({ shopId, userId, role: 'owner', employeeId: employee!.id })
        await tx.insert(units).values(DEFAULT_UNITS.map((unit) => ({ ...unit, shopId })))
        await tx.insert(paymentMethods).values(DEFAULT_PAYMENT_METHODS.map((method) => ({ ...method, shopId })))
        await tx.insert(auditLog).values({ shopId, userId, action: 'shop.create', entity: 'shop', entityId: shopId })
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError(409, 'email_taken', 'Bu email bilan hisob allaqachon mavjud')
      throw error
    }
    const session = await createSession(deps, userId, request.headers['user-agent'] ?? '')
    setSessionCookie(deps, reply, session.token, session.expiresAt)
    reply.code(201)
    return describeSession(deps, {
      sessionId: '',
      user: { id: userId, name: input.name, email: input.email, phone: input.phone, createdAt: clock(deps).toISOString() },
      memberships: [{ shopId, role: 'owner' }],
      shopId,
      role: 'owner',
      employeeId: null,
    })
  })

  app.post('/auth/login', { config: limit(deps, 10) }, async (request, reply) => {
    const input = parse(loginSchema, request.body)
    const [user] = await run(deps, {}, (tx) => tx.select().from(users).where(eq(users.email, input.email)))
    // Email yo'q yoki parol xato — bir xil javob va bir xil vaqt (foydalanuvchini aniqlab bo'lmasin).
    if (!user) await burnPasswordCheck(input.password)
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new AppError(401, 'invalid_credentials', 'Email yoki parol noto‘g‘ri')
    }
    const rows = await loadActiveMemberships(deps, user.id)
    if (rows.length === 0) throw new AppError(403, 'no_shop', 'Hisobingiz hech bir do‘konga biriktirilmagan')
    const session = await createSession(deps, user.id, request.headers['user-agent'] ?? '')
    setSessionCookie(deps, reply, session.token, session.expiresAt)
    const first = rows[0]!
    return describeSession(deps, {
      sessionId: '',
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone, createdAt: user.createdAt.toISOString() },
      memberships: rows,
      shopId: first.shopId,
      role: first.role,
      employeeId: null,
    })
  })

  app.post('/auth/logout', { preHandler: protect(deps) }, async (request, reply) => {
    await destroySession(deps, requireAuth(request).sessionId)
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    return { ok: true }
  })

  app.get('/auth/me', { preHandler: protect(deps) }, async (request) => describeSession(deps, requireAuth(request)))

  app.patch('/auth/profile', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request)
    const input = parse(profileSchema, request.body)
    await run(deps, {}, (tx) => tx.update(users).set(input).where(eq(users.id, auth.user.id)))
    return describeSession(deps, { ...auth, user: { ...auth.user, ...input } })
  })

  app.post('/auth/change-password', { preHandler: protect(deps), config: limit(deps, 5) }, async (request) => {
    const auth = requireAuth(request)
    const input = parse(changePasswordSchema, request.body)
    const [user] = await run(deps, {}, (tx) => tx.select().from(users).where(eq(users.id, auth.user.id)))
    if (!user || !(await verifyPassword(input.current, user.passwordHash))) {
      throw new AppError(400, 'wrong_password', 'Joriy parol noto‘g‘ri')
    }
    const passwordHash = await hashPassword(input.next)
    await run(deps, {}, (tx) => tx.update(users).set({ passwordHash }).where(eq(users.id, user.id)))
    await destroyOtherSessions(deps, user.id, auth.sessionId)
    await run(deps, { shopId: auth.shopId }, (tx) =>
      tx.insert(auditLog).values({ shopId: auth.shopId, userId: user.id, action: 'password.change', entity: 'user', entityId: user.id }),
    )
    return { ok: true }
  })
}
