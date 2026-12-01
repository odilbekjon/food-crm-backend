import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import Fastify from 'fastify'
import { loadConfig, type Config } from './config.js'
import type { Deps } from './context.js'
import type { Db } from './db/tenant.js'
import { AppError } from './errors.js'
import { authRoutes } from './routes/auth.js'
import { backofficeRoutes } from './routes/backoffice.js'
import { operationRoutes } from './routes/operations.js'
import { shopRoutes } from './routes/shop.js'

export interface AppOptions {
  db: Db
  config?: Config
  now?: () => Date
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function buildApp({ db, config = loadConfig(), now }: AppOptions) {
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test' && { redact: ['req.headers.cookie', 'req.headers.authorization'] },
    bodyLimit: 1_000_000,
    trustProxy: true,
  })
  const deps: Deps = { db, config, now }

  app.decorateRequest('auth', null)
  app.register(cookie)
  app.register(rateLimit, { global: false })
  app.register(cors, {
    origin: config.allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  })

  // CSRF himoyasi: brauzer o'zgartiruvchi so'rovga doim Origin qo'shadi — ruxsat etilmagan manzildan kelsa rad etiladi.
  app.addHook('onRequest', async (request) => {
    const origin = request.headers.origin
    if (!SAFE_METHODS.has(request.method) && origin && !config.allowedOrigins.includes(origin)) {
      throw new AppError(403, 'bad_origin', 'So‘rov manbasi ruxsat etilmagan')
    }
  })

  app.addHook('onSend', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')
  })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message, fields: error.fields } })
    }
    const status = (error as { statusCode?: number }).statusCode
    if (status === 429) {
      return reply.status(429).send({ error: { code: 'rate_limited', message: 'Juda ko‘p urinish. Biroz kutib qayta urinib ko‘ring' } })
    }
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: { code: 'bad_request', message: 'So‘rov noto‘g‘ri' } })
    }
    // Ichki xatoning tafsilotini mijozga bermaymiz (faqat logda).
    request.log.error(error)
    return reply.status(500).send({ error: { code: 'internal', message: 'Ichki xatolik yuz berdi' } })
  })

  app.get('/health', async () => ({ status: 'ok' }))
  // Marshrutlar plaginlardan KEYIN yuklanadi: rate-limit kabi plaginlar marshrut qo'shilishini kuzatadi.
  app.register(async (scope) => {
    authRoutes(scope, deps)
    shopRoutes(scope, deps)
    operationRoutes(scope, deps)
    backofficeRoutes(scope, deps)
  })

  return app
}
