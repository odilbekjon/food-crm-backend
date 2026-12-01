import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, ne } from 'drizzle-orm'
import { run, type Deps } from '../context.js'
import { sessions, users } from '../db/schema.js'

/** Cookie'dagi token bazada saqlanmaydi — faqat SHA-256 xeshi. Baza o'g'irlansa ham sessiyalarni ishlatib bo'lmaydi. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export async function createSession(deps: Deps, userId: string, userAgent: string) {
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + deps.config.sessionDays * 86_400_000)
  await run(deps, {}, (tx) =>
    tx.insert(sessions).values({ userId, tokenHash: hashToken(token), expiresAt, userAgent: userAgent.slice(0, 300) }),
  )
  return { token, expiresAt }
}

export async function findSession(deps: Deps, token: string) {
  const [row] = await run(deps, {}, (tx) =>
    tx
      .select({
        sessionId: sessions.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        createdAt: users.createdAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date()))),
  )
  return row
}

export async function destroySession(deps: Deps, sessionId: string) {
  await run(deps, {}, (tx) => tx.delete(sessions).where(eq(sessions.id, sessionId)))
}

/** Parol almashtirilganda boshqa barcha qurilmalardagi sessiyalar yopiladi. */
export async function destroyOtherSessions(deps: Deps, userId: string, keepSessionId: string) {
  await run(deps, {}, (tx) => tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId))))
}
