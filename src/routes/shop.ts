import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { protect, requireAuth } from '../auth/guard.js'
import { hashPassword } from '../auth/password.js'
import { memberSchema, shopSchema } from '../auth/schemas.js'
import { run, type Deps } from '../context.js'
import { auditLog, employees, memberships, shops, users } from '../db/schema.js'
import { AppError, isUniqueViolation, parse } from '../errors.js'

export function shopRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/shop', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request)
    const [shop] = await run(deps, { shopId: auth.shopId }, (tx) => tx.select().from(shops).where(eq(shops.id, auth.shopId)))
    return { shop, role: auth.role }
  })

  app.patch('/shop', { preHandler: protect(deps, { module: 'settings', need: 'full' }) }, async (request) => {
    const auth = requireAuth(request)
    const input = parse(shopSchema, request.body)
    return run(deps, { shopId: auth.shopId }, async (tx) => {
      const [shop] = await tx.update(shops).set(input).where(eq(shops.id, auth.shopId)).returning()
      await tx.insert(auditLog).values({ shopId: auth.shopId, userId: auth.user.id, action: 'shop.update', entity: 'shop', entityId: auth.shopId })
      return { shop }
    })
  })

  app.get('/members', { preHandler: protect(deps, { module: 'employees', need: 'view' }) }, async (request) => {
    const auth = requireAuth(request)
    const rows = await run(deps, { shopId: auth.shopId }, (tx) =>
      tx
        .select({ userId: users.id, name: users.name, email: users.email, phone: users.phone, role: memberships.role })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.shopId, auth.shopId)),
    )
    return { members: rows }
  })

  /** Egasi xodim uchun hisob ochadi (kassir, omborchi va h.k.); xodim shu email/parol bilan kiradi. */
  app.post('/members', { preHandler: protect(deps, { module: 'employees', need: 'full' }) }, async (request, reply) => {
    const auth = requireAuth(request)
    const input = parse(memberSchema, request.body)
    const userId = randomUUID()
    const passwordHash = await hashPassword(input.password)
    try {
      await run(deps, { shopId: auth.shopId }, async (tx) => {
        await tx.insert(users).values({ id: userId, email: input.email, passwordHash, name: input.name, phone: input.phone })
        const [employee] = await tx
          .insert(employees)
          .values({
            shopId: auth.shopId,
            name: input.name,
            phone: input.phone,
            position: input.position,
            role: input.role,
            hireDate: new Date().toISOString().slice(0, 10),
            salaryType: 'monthly',
          })
          .returning({ id: employees.id })
        await tx.insert(memberships).values({ shopId: auth.shopId, userId, role: input.role, employeeId: employee!.id })
        await tx.insert(auditLog).values({
          shopId: auth.shopId,
          userId: auth.user.id,
          action: 'member.create',
          entity: 'user',
          entityId: userId,
          data: { role: input.role },
        })
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError(409, 'email_taken', 'Bu email bilan hisob allaqachon mavjud')
      throw error
    }
    reply.code(201)
    return { member: { userId, name: input.name, email: input.email, role: input.role } }
  })
}
