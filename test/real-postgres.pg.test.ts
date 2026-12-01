import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import EmbeddedPostgres from 'embedded-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createDb } from '../src/db/client.js'
import { call, makeShop, sessionCookie, type Shop, type TestApp } from './helpers.js'

/**
 * HAQIQIY PostgreSQL bilan sinov (embedded-postgres): ishlab chiqarishdagi yo'l — `pg` havzasi, migratsiyalar baza egasi
 * bilan, ilova esa cheklangan `app_user` a'zosi sifatida ulanadi (RLS ta'sirida). Parallel so'rovlar ham sinaladi.
 * Ishga tushirish: `npm run test:pg`
 */
const PORT = 54000 + Math.floor(Math.random() * 900)
const dataDir = mkdtempSync(join(tmpdir(), 'foodcrm-pg-'))
const postgres = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'ownerpw', port: PORT, persistent: false, onLog: () => {}, onError: () => {} })

let owner: Pool
let appPool: Pool
let app: TestApp

beforeAll(async () => {
  await postgres.initialise()
  await postgres.start()
  await postgres.createDatabase('foodcrm')
  owner = new Pool({ connectionString: `postgres://postgres:ownerpw@127.0.0.1:${PORT}/foodcrm`, max: 2 })
  await migrate(drizzle(owner), { migrationsFolder: './drizzle' })
  await owner.query(`CREATE ROLE foodcrm_app LOGIN PASSWORD 'apppw'`)
  await owner.query(`GRANT app_user TO foodcrm_app`)
  appPool = new Pool({ connectionString: `postgres://foodcrm_app:apppw@127.0.0.1:${PORT}/foodcrm`, max: 10 })
  // Ulanish allaqachon `app_user` huquqlari bilan, shuning uchun rolga qayta o'tish (enforceRole) kerak emas.
  app = buildApp({ db: createDb(appPool), config: { ...loadConfig({ ALLOWED_ORIGINS: 'http://localhost:5173' }), rateLimits: false, enforceRole: false } })
  await app.ready()
}, 180_000)

afterAll(async () => {
  await app?.close()
  await appPool?.end()
  await owner?.end()
  await postgres.stop()
  rmSync(dataDir, { recursive: true, force: true })
}, 60_000)

interface Fx {
  shop: Shop
  milk: string
  other: string
  customerId: string
}

async function fixture(email: string, stock = 10): Promise<Fx> {
  const shop = await makeShop(app, email)
  const { category } = await shop.ok('POST', '/categories', { name: 'Sut' })
  const mk = async (sku: string) =>
    (await shop.ok('POST', '/products', { name: `Mahsulot ${sku}`, sku, barcode: '', categoryId: category.id, unit: 'dona', costPrice: 1000, salePrice: 2000, minStock: 0, shelfLifeDays: null })).product.id as string
  const milk = await mk('M-1')
  const other = await mk('M-2')
  await shop.ok('POST', '/stock/receipts', { locationId: 'store', items: [{ productId: milk, quantity: stock, expiryDate: null }, { productId: other, quantity: stock, expiryDate: null }], note: '' })
  const { customer } = await shop.ok('POST', '/customers', { name: 'Vali', phone: `+99890${Math.floor(1000000 + Math.random() * 8999999)}` })
  return { shop, milk, other, customerId: customer.id }
}

const sale = (f: Fx, items: Array<{ productId: string; quantity: number }>, over: Record<string, unknown> = {}) =>
  f.shop.send('POST', '/sales', {
    customerId: null,
    items: items.map((item) => ({ ...item, unitPrice: 2000 })),
    discount: 0,
    paidCash: items.reduce((sum, item) => sum + item.quantity * 2000, 0),
    paidCard: 0,
    ...over,
  })

const stockOf = async (f: Fx, productId: string) =>
  ((await f.shop.snapshot()).batches as any[]).filter((b) => b.productId === productId && b.locationId === 'store').reduce((sum, b) => sum + b.quantity, 0)

describe('haqiqiy PostgreSQL: migratsiya va xavfsizlik', () => {
  it('migratsiyalar egasi bilan bajarildi; ilova cheklangan rolda ishlaydi', async () => {
    const role = await appPool.query<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `select current_user, r.rolsuper, r.rolbypassrls from pg_roles r where r.rolname = current_user`,
    )
    expect(role.rows[0]).toMatchObject({ current_user: 'foodcrm_app', rolsuper: false, rolbypassrls: false })
    const tables = await owner.query(`select count(*)::int as n from pg_tables where schemaname = 'public'`)
    expect(tables.rows[0].n).toBeGreaterThan(25)
  })

  it('kontekstsiz so‘rov hech qanday do‘kon qatorini ko‘rmaydi; do‘konlar bir-birini ko‘rmaydi', async () => {
    const a = await fixture('pg-a@example.com')
    const b = await fixture('pg-b@example.com')
    const direct = await appPool.query(`select count(*)::int as n from products`)
    expect(direct.rows[0].n).toBe(0) // do'kon kontekstisiz RLS hamma narsani yashiradi
    const bView = JSON.stringify(await b.shop.snapshot())
    expect(bView).not.toContain(a.milk)
    expect((await b.shop.send('POST', '/sales', { customerId: null, items: [{ productId: a.milk, quantity: 1, unitPrice: 2000 }], discount: 0, paidCash: 2000, paidCard: 0 })).statusCode).toBe(422)
  })

  it('ilova roli audit jurnalini o‘zgartira olmaydi', async () => {
    const a = await fixture('pg-audit@example.com')
    await sale(a, [{ productId: a.milk, quantity: 1 }])
    await expect(appPool.query(`update audit_log set action = 'x'`)).rejects.toThrow(/permission denied/i)
    await expect(appPool.query(`delete from audit_log`)).rejects.toThrow(/permission denied/i)
  })

  it('havzadagi ulanish orqali do‘kon konteksti boshqasiga o‘tib ketmaydi', async () => {
    const a = await fixture('pg-leak-a@example.com')
    const b = await fixture('pg-leak-b@example.com')
    // Ko'p parallel so'rov: har bir javob faqat o'z do'koni ma'lumotini qaytarishi shart.
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? a : b).shop.send('GET', '/snapshot').then((r) => ({ owner: i % 2 === 0 ? 'a' : 'b', body: r.body }))),
    )
    for (const result of results) {
      const own = result.owner === 'a' ? a : b
      const foreign = result.owner === 'a' ? b : a
      expect(result.body).toContain(own.milk)
      expect(result.body).not.toContain(foreign.milk)
    }
  })
})

describe('haqiqiy PostgreSQL: parallel so‘rovlar', () => {
  it('oxirgi donani parallel sotishda faqat bittasi o‘tadi, qoldiq manfiy bo‘lmaydi', async () => {
    const f = await fixture('pg-race1@example.com', 1)
    const responses = await Promise.all(Array.from({ length: 6 }, () => sale(f, [{ productId: f.milk, quantity: 1 }])))
    const codes = responses.map((r) => r.statusCode).sort()
    expect(codes.filter((c) => c === 201)).toHaveLength(1)
    expect(codes.filter((c) => c === 422)).toHaveLength(5)
    expect(await stockOf(f, f.milk)).toBe(0)
    expect((await f.shop.snapshot()).sales).toHaveLength(1)
  })

  it('20 ta parallel savdo 10 dona qoldiqqa: aniq 10 tasi o‘tadi, chek raqamlari takrorlanmaydi', async () => {
    const f = await fixture('pg-race2@example.com', 10)
    const responses = await Promise.all(Array.from({ length: 20 }, () => sale(f, [{ productId: f.milk, quantity: 1 }])))
    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(10)
    expect(responses.filter((r) => r.statusCode === 422)).toHaveLength(10)
    const snap = await f.shop.snapshot()
    expect(await stockOf(f, f.milk)).toBe(0)
    const numbers = snap.sales.map((s: any) => s.number).sort()
    expect(new Set(numbers).size).toBe(10)
    expect(numbers.every((n: string) => /^CH-\d{6}$/.test(n))).toBe(true)
    // Savdo qatorlari va to'lovlar mos: har savdoga bitta to'lov
    expect(snap.payments).toHaveLength(10)
  })

  it('qarama-qarshi tartibdagi savatlar bir-birini qulflab qo‘ymaydi (deadlock yo‘q)', async () => {
    const f = await fixture('pg-deadlock@example.com', 50)
    const responses = await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        sale(f, i % 2 === 0 ? [{ productId: f.milk, quantity: 1 }, { productId: f.other, quantity: 1 }] : [{ productId: f.other, quantity: 1 }, { productId: f.milk, quantity: 1 }]),
      ),
    )
    expect(responses.map((r) => r.statusCode).every((code) => code === 201)).toBe(true)
    expect(await stockOf(f, f.milk)).toBe(26)
    expect(await stockOf(f, f.other)).toBe(26)
  })

  it('bir xil qarzga parallel to‘lovlar qarz summasidan oshib ketmaydi', async () => {
    const f = await fixture('pg-debt@example.com', 10)
    const created = await sale(f, [{ productId: f.milk, quantity: 5 }], { customerId: f.customerId, paidCash: 0 }) // qarz 10 000
    expect(created.statusCode).toBe(201)
    const debt = (await f.shop.snapshot()).debts[0]
    const responses = await Promise.all(Array.from({ length: 6 }, () => f.shop.send('POST', `/debts/${debt.id}/payments`, { amount: 4000, method: 'cash' })))
    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(2) // 4000 + 4000, uchinchisi sig'maydi
    const after = (await f.shop.snapshot()).debts[0]
    expect(after.paid).toBe(8000)
    expect((await f.shop.snapshot()).payments.filter((p: any) => p.kind === 'debt_payment')).toHaveLength(2)
  })

  it('bir o‘tkazmani parallel yuborishda qoldiq bir marta kamayadi', async () => {
    const f = await fixture('pg-transfer@example.com', 5)
    await f.shop.ok('POST', '/stock/receipts', { locationId: 'warehouse', items: [{ productId: f.milk, quantity: 20, expiryDate: null }], note: '' })
    const { id } = await f.shop.ok('POST', '/transfers', { from: 'warehouse', to: 'store', items: [{ productId: f.milk, quantity: 8 }], note: '', send: false })
    const responses = await Promise.all(Array.from({ length: 5 }, () => f.shop.send('POST', `/transfers/${id}/send`)))
    expect(responses.filter((r) => r.statusCode === 200)).toHaveLength(1)
    const warehouse = ((await f.shop.snapshot()).batches as any[]).filter((b) => b.productId === f.milk && b.locationId === 'warehouse').reduce((s, b) => s + b.quantity, 0)
    expect(warehouse).toBe(12)
  })

  it('bir xil email bilan parallel ro‘yxatdan o‘tishda faqat bittasi muvaffaqiyatli', async () => {
    const body = { name: 'Poyga Test', storeName: 'Poyga Market', phone: '+998 90 123 45 67', email: 'race-signup@example.com', password: 'Secret123' }
    const responses = await Promise.all(Array.from({ length: 4 }, () => call(app, 'POST', '/auth/signup', { payload: body })))
    const codes = responses.map((r) => r.statusCode).sort()
    expect(codes).toEqual([201, 409, 409, 409])
    const created = responses.find((r) => r.statusCode === 201)!
    expect(sessionCookie(created)).toBeTruthy()
    const shops = await owner.query(`select count(*)::int as n from shops where name = 'Poyga Market'`)
    expect(shops.rows[0].n).toBe(1) // yarim qolgan do'kon yo'q: tranzaksiya to'liq bekor qilingan
  })
})
