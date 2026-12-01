import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { LightMyRequestResponse } from 'fastify'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import * as schema from '../src/db/schema.js'
import type { Db } from '../src/db/tenant.js'

export const ORIGIN = 'http://localhost:5173'

/** Har test fayli uchun yangi xotiradagi PostgreSQL (PGlite) va RLS ta'sirida ishlaydigan ilova. */
export async function createTestApp({ rateLimits = false } = {}) {
  /** Sinov soati: "bugun" va yaroqlilik hisoblari aniq bo'lishi uchun qo'lda boshqariladi (12:00 Toshkent vaqti). */
  const clock = { value: new Date('2026-10-24T07:00:00Z') }
  const pg = new PGlite()
  const db = drizzle(pg, { schema })
  await migrate(db, { migrationsFolder: './drizzle' })
  const config = { ...loadConfig({ ALLOWED_ORIGINS: ORIGIN }), enforceRole: true, rateLimits }
  const app = buildApp({ db: db as unknown as Db, config, now: () => clock.value })
  await app.ready()
  return { app, pg, clock }
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>['app']

export function sessionCookie(response: LightMyRequestResponse): string | undefined {
  return response.cookies.find((cookie) => cookie.name === 'sid')?.value
}

export interface CallOptions {
  cookie?: string
  shopId?: string
  origin?: string
  payload?: unknown
}

export function call(app: TestApp, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, options: CallOptions = {}) {
  return app.inject({
    method,
    url,
    payload: options.payload as object | undefined,
    headers: {
      ...(options.cookie ? { cookie: `sid=${options.cookie}` } : {}),
      ...(options.shopId ? { 'x-shop-id': options.shopId } : {}),
      ...(method === 'GET' ? {} : { origin: options.origin ?? ORIGIN }),
    },
  })
}

export const validSignup = (email: string, storeName = 'Baraka Market') => ({
  name: 'Ali Valiyev',
  storeName,
  phone: '+998 90 123 45 67',
  email,
  password: 'Secret123',
})

/** Ro'yxatdan o'tadi va sessiya cookie'sini qaytaradi. */
export async function signup(app: TestApp, email: string, storeName?: string) {
  const response = await call(app, 'POST', '/auth/signup', { payload: validSignup(email, storeName) })
  return { response, cookie: sessionCookie(response)!, body: response.json() }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

/** Bitta do'kon egasi nomidan so'rov yuboruvchi qulay o'ram. */
export async function makeShop(app: TestApp, email: string, storeName?: string) {
  const { cookie, body } = await signup(app, email, storeName)
  const send = (method: Method, url: string, payload?: unknown, as = cookie) => call(app, method, url, { cookie: as, payload })
  const ok = async (method: Method, url: string, payload?: unknown, as = cookie) => {
    const response = await send(method, url, payload, as)
    if (response.statusCode >= 300) throw new Error(`${method} ${url} -> ${response.statusCode} ${response.body}`)
    return response.json()
  }
  const snapshot = async (as = cookie) => (await send('GET', '/snapshot', undefined, as)).json()
  return { cookie, shopId: body.current.shopId as string, send, ok, snapshot }
}
export type Shop = Awaited<ReturnType<typeof makeShop>>
