import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, createTestApp, makeShop, sessionCookie, type Shop, type TestApp } from './helpers.js'

/**
 * `scripts/verify-flows.ts` (frontend mock) ssenariylarining server varianti + serverga xos
 * xavfsizlik tekshiruvlari. Har bir amal haqiqiy HTTP marshrut va PostgreSQL (PGlite) orqali o‘tadi.
 */

let app: TestApp
let pg: PGlite
let clock: { value: Date }

beforeAll(async () => {
  ;({ app, pg, clock } = await createTestApp())
})

interface Fixture {
  shop: Shop
  categoryId: string
  milk: string
  cheese: string
  customerId: string
}

type Snap = Awaited<ReturnType<Shop['snapshot']>>
const stock = (snap: Snap, productId: string, location: 'warehouse' | 'store', sellableOn?: string) =>
  snap.batches
    .filter((b: any) => b.productId === productId && b.locationId === location && (!sellableOn || !b.expiryDate || b.expiryDate >= sellableOn))
    .reduce((sum: number, b: any) => sum + b.quantity, 0)

const product = (categoryId: string, over: Record<string, unknown>) => ({
  name: 'Sut 1 litr',
  sku: 'SUT-1',
  barcode: '',
  categoryId,
  unit: 'dona',
  costPrice: 6000,
  salePrice: 8000,
  minStock: 5,
  shelfLifeDays: 7,
  ...over,
})

async function fixture(email: string): Promise<Fixture> {
  const shop = await makeShop(app, email)
  const { category } = await shop.ok('POST', '/categories', { name: 'Sut mahsulotlari' })
  const milk = (await shop.ok('POST', '/products', product(category.id, {}))).product.id
  const cheese = (await shop.ok('POST', '/products', product(category.id, { name: 'Pishloq', sku: 'PISH-1', unit: 'kg', costPrice: 50000, salePrice: 70000, shelfLifeDays: 30 }))).product.id
  const { customer } = await shop.ok('POST', '/customers', { name: 'Vali Karimov', phone: '+998901234567' })
  return { shop, categoryId: category.id, milk, cheese, customerId: customer.id }
}

const receipt = (f: Fixture, items: Array<{ productId: string; quantity: number; expiryDate: string | null }>, locationId = 'store') =>
  f.shop.ok('POST', '/stock/receipts', { locationId, items, note: '' })

const sale = (f: Fixture, over: Record<string, unknown> = {}) =>
  f.shop.send('POST', '/sales', {
    customerId: null,
    items: [{ productId: f.milk, quantity: 2, unitPrice: 8000 }],
    discount: 0,
    paidCash: 16000,
    paidCard: 0,
    ...over,
  })

describe('katalog', () => {
  let f: Fixture
  beforeAll(async () => {
    f = await fixture('catalog@example.com')
  })

  it('SKU katta-kichik harfga e’tiborsiz takrorlanmaydi', async () => {
    const response = await f.shop.send('POST', '/products', product(f.categoryId, { name: 'Boshqa', sku: 'sut-1' }))
    expect(response.statusCode).toBe(422)
    expect(response.json().error.message).toMatch(/allaqachon mavjud/)
  })

  it('kategoriya nomi takrorlanmaydi; mahsuloti bor kategoriyani o‘chirib bo‘lmaydi', async () => {
    expect((await f.shop.send('POST', '/categories', { name: 'SUT MAHSULOTLARI' })).statusCode).toBe(422)
    expect((await f.shop.send('DELETE', `/categories/${f.categoryId}`)).statusCode).toBe(422)
    const { category } = await f.shop.ok('POST', '/categories', { name: 'Bo‘sh kategoriya' })
    expect((await f.shop.send('DELETE', `/categories/${category.id}`)).statusCode).toBe(200)
  })

  it('qoldig‘i bor mahsulotning birligini o‘zgartirib bo‘lmaydi', async () => {
    await receipt(f, [{ productId: f.milk, quantity: 5, expiryDate: null }])
    const response = await f.shop.send('PUT', `/products/${f.milk}`, product(f.categoryId, { unit: 'kg' }))
    expect(response.statusCode).toBe(422)
    expect((await f.shop.send('PUT', `/products/${f.milk}`, product(f.categoryId, { salePrice: 8500 }))).statusCode).toBe(200)
  })

  it('kasr miqdor faqat kasr ruxsat etilgan birlikda', async () => {
    const bad = await f.shop.send('POST', '/stock/receipts', { locationId: 'store', items: [{ productId: f.milk, quantity: 1.5, expiryDate: null }], note: '' })
    expect(bad.statusCode).toBe(422)
    const good = await f.shop.send('POST', '/stock/receipts', { locationId: 'store', items: [{ productId: f.cheese, quantity: 1.5, expiryDate: null }], note: '' })
    expect(good.statusCode).toBe(201)
  })

  it('mahsulotni arxivlash va tiklash', async () => {
    expect((await f.shop.send('PATCH', `/products/${f.cheese}/status`, { status: 'archived' })).statusCode).toBe(200)
    const snap = await f.shop.snapshot()
    expect(snap.products.find((p: any) => p.id === f.cheese).status).toBe('archived')
  })
})

describe('savdo', () => {
  let f: Fixture
  beforeAll(async () => {
    f = await fixture('sales@example.com')
    await receipt(f, [{ productId: f.milk, quantity: 100, expiryDate: '2026-11-10' }], 'warehouse')
    await receipt(f, [{ productId: f.milk, quantity: 30, expiryDate: '2026-11-10' }], 'store')
  })

  it('savdo do‘kon qoldig‘ini kamaytiradi, sklad qoldig‘iga tegmaydi', async () => {
    const before = await f.shop.snapshot()
    const response = await sale(f)
    expect(response.statusCode).toBe(201)
    const after = await f.shop.snapshot()
    expect(stock(after, f.milk, 'store')).toBe(stock(before, f.milk, 'store') - 2)
    expect(stock(after, f.milk, 'warehouse')).toBe(stock(before, f.milk, 'warehouse'))
    const created = after.sales.find((s: any) => s.id === response.json().id)
    expect(created).toMatchObject({ total: 16000, paidCash: 16000, debtAmount: 0, status: 'completed' })
    expect(created.number).toMatch(/^CH-\d{6}$/)
    expect(after.payments.filter((p: any) => p.saleId === created.id)).toHaveLength(1)
  })

  it('kassir va tannarx serverda aniqlanadi (mijoz yuborgan qiymatga ishonilmaydi)', async () => {
    const snap0 = await f.shop.snapshot()
    const owner = snap0.employees.find((e: any) => e.role === 'owner')
    const response = await sale(f, { cashierId: crypto.randomUUID(), costPrice: 1 })
    const created = (await f.shop.snapshot()).sales.find((s: any) => s.id === response.json().id)
    expect(created.cashierId).toBe(owner.id)
    expect(created.items[0].costPrice).toBe(6000)
  })

  it('chegirma va to‘lov summalari tekshiriladi', async () => {
    expect((await sale(f, { discount: 17000 })).statusCode).toBe(422)
    expect((await sale(f, { paidCash: 20000 })).statusCode).toBe(422)
    const withDiscount = await sale(f, { discount: 1000, paidCash: 15000 })
    expect(withDiscount.statusCode).toBe(201)
  })

  it('nasiya mijoz qarzini oshiradi; mijozsiz nasiya rad etiladi', async () => {
    expect((await sale(f, { paidCash: 0 })).statusCode).toBe(422)
    const response = await sale(f, { customerId: f.customerId, paidCash: 0, items: [{ productId: f.milk, quantity: 4, unitPrice: 9000 }] })
    expect(response.statusCode).toBe(201)
    const snap = await f.shop.snapshot()
    const debt = snap.debts.find((d: any) => d.saleId === response.json().id)
    expect(debt).toMatchObject({ amount: 36000, paid: 0, state: 'active' })
    // standart muddat: bugun (2026-10-24, Toshkent) + 14 kun
    expect(debt.dueDate).toBe('2026-11-07')
  })

  it('qisman to‘lov qarzni kamaytiradi, ortiqcha to‘lov rad etiladi', async () => {
    const snap = await f.shop.snapshot()
    const debt = snap.debts.find((d: any) => d.state === 'active')
    expect((await f.shop.send('POST', `/debts/${debt.id}/payments`, { amount: 10000, method: 'cash' })).statusCode).toBe(201)
    expect((await f.shop.send('POST', `/debts/${debt.id}/payments`, { amount: 99999999, method: 'cash' })).statusCode).toBe(422)
    const after = (await f.shop.snapshot()).debts.find((d: any) => d.id === debt.id)
    expect(after.paid).toBe(10000)
    const payment = (await f.shop.snapshot()).payments.find((p: any) => p.debtId === debt.id)
    expect(payment).toMatchObject({ kind: 'debt_payment', amount: 10000 })
  })

  it('mijoz to‘lovi eng eski qarzdan boshlab taqsimlanadi', async () => {
    const second = await sale(f, { customerId: f.customerId, paidCash: 0, items: [{ productId: f.milk, quantity: 1, unitPrice: 8000 }] })
    expect(second.statusCode).toBe(201)
    clock.value = new Date('2026-10-25T07:00:00Z')
    // 26 000 (birinchining qolgani) + 5 000 (ikkinchidan)
    expect((await f.shop.send('POST', `/customers/${f.customerId}/payments`, { amount: 31000, method: 'card' })).statusCode).toBe(201)
    clock.value = new Date('2026-10-24T07:00:00Z')
    const debts = (await f.shop.snapshot()).debts.filter((d: any) => d.customerId === f.customerId).sort((a: any, b: any) => (a.date < b.date ? -1 : 1))
    expect(debts.map((d: any) => [d.amount, d.paid])).toEqual([[36000, 36000], [8000, 5000]])
    expect((await f.shop.send('POST', `/customers/${f.customerId}/payments`, { amount: 99999, method: 'cash' })).statusCode).toBe(422)
  })

  it('yetarli bo‘lmagan qoldiqda savdo rad etiladi va hech narsa o‘zgarmaydi', async () => {
    const before = await f.shop.snapshot()
    const response = await sale(f, { items: [{ productId: f.milk, quantity: 9999, unitPrice: 8000 }], paidCash: 9999 * 8000 })
    expect(response.statusCode).toBe(422)
    expect(response.json().error.message).toMatch(/yetarli emas/)
    const after = await f.shop.snapshot()
    expect(after.sales).toHaveLength(before.sales.length)
    expect(stock(after, f.milk, 'store')).toBe(stock(before, f.milk, 'store'))
    expect(after.movements).toHaveLength(before.movements.length)
  })

  it('qaytarilgan savdo qoldiqni tiklaydi va qarzini bekor qiladi; ikki marta qaytarib bo‘lmaydi', async () => {
    const credit = await sale(f, { customerId: f.customerId, paidCash: 0, items: [{ productId: f.milk, quantity: 3, unitPrice: 8000 }] })
    const saleId = credit.json().id
    const before = await f.shop.snapshot()
    expect((await f.shop.send('POST', `/sales/${saleId}/cancel`, { kind: 'returned', reason: 'Mijoz qaytardi' })).statusCode).toBe(200)
    const after = await f.shop.snapshot()
    expect(stock(after, f.milk, 'store')).toBe(stock(before, f.milk, 'store') + 3)
    expect(after.debts.find((d: any) => d.saleId === saleId).state).toBe('cancelled')
    expect(after.sales.find((s: any) => s.id === saleId).status).toBe('returned')
    expect((await f.shop.send('POST', `/sales/${saleId}/cancel`, { kind: 'cancelled', reason: 'Yana' })).statusCode).toBe(422)
    const debtId = after.debts.find((d: any) => d.saleId === saleId).id
    expect((await f.shop.send('POST', `/debts/${debtId}/payments`, { amount: 1000, method: 'cash' })).statusCode).toBe(422)
  })

  it('FEFO: avval muddati yaqin partiya sotiladi; muddati o‘tgan sotilmaydi', async () => {
    const g = await fixture('fefo@example.com')
    await receipt(g, [{ productId: g.milk, quantity: 5, expiryDate: '2026-11-20' }])
    await receipt(g, [{ productId: g.milk, quantity: 5, expiryDate: '2026-10-30' }])
    await receipt(g, [{ productId: g.milk, quantity: 5, expiryDate: '2026-10-01' }]) // muddati o'tgan
    const response = await sale(g, { items: [{ productId: g.milk, quantity: 7, unitPrice: 8000 }], paidCash: 56000 })
    expect(response.statusCode).toBe(201)
    const snap = await g.shop.snapshot()
    const allocations = snap.sales[0].items[0].allocations
    expect(allocations.map((a: any) => [a.expiryDate, a.quantity])).toEqual([['2026-10-30', 5], ['2026-11-20', 2]])
    // Yaroqli qoldiq: 3; muddati o'tgan 5 ta turibdi, lekin sotilmaydi
    expect((await sale(g, { items: [{ productId: g.milk, quantity: 4, unitPrice: 8000 }], paidCash: 32000 })).statusCode).toBe(422)
    expect((await sale(g, { items: [{ productId: g.milk, quantity: 3, unitPrice: 8000 }], paidCash: 24000 })).statusCode).toBe(201)
  })

  it('"bugun" do‘kon vaqt mintaqasi (Toshkent) bo‘yicha: UTC yarim tundan keyin ham to‘g‘ri', async () => {
    const g = await fixture('tz@example.com')
    await receipt(g, [{ productId: g.milk, quantity: 5, expiryDate: '2026-10-24' }])
    // 2026-10-24 20:00 UTC = 2026-10-25 01:00 Toshkent: 24-sanada tugagan partiya endi yaroqsiz
    clock.value = new Date('2026-10-24T20:00:00Z')
    expect((await sale(g, { items: [{ productId: g.milk, quantity: 1, unitPrice: 8000 }], paidCash: 8000 })).statusCode).toBe(422)
    // 24-sanada (Toshkent 12:00) esa hali yaroqli
    clock.value = new Date('2026-10-24T07:00:00Z')
    expect((await sale(g, { items: [{ productId: g.milk, quantity: 1, unitPrice: 8000 }], paidCash: 8000 })).statusCode).toBe(201)
  })
})

describe('ombor', () => {
  let f: Fixture
  beforeAll(async () => {
    f = await fixture('inventory@example.com')
    await receipt(f, [{ productId: f.milk, quantity: 50, expiryDate: '2026-11-15' }], 'warehouse')
  })
  const transfer = (send: boolean, quantity = 10) =>
    f.shop.ok('POST', '/transfers', { from: 'warehouse', to: 'store', items: [{ productId: f.milk, quantity }], note: '', send })

  it('qoralama o‘tkazma qoldiqni o‘zgartirmaydi; yuborilganda sklad kamayadi, do‘kon hali o‘zgarmaydi; qabul qilinganda do‘kon oshadi', async () => {
    const start = await f.shop.snapshot()
    const { id } = await transfer(false)
    const draft = await f.shop.snapshot()
    expect(stock(draft, f.milk, 'warehouse')).toBe(stock(start, f.milk, 'warehouse'))

    await f.shop.ok('POST', `/transfers/${id}/send`)
    const sent = await f.shop.snapshot()
    expect(stock(sent, f.milk, 'warehouse')).toBe(stock(start, f.milk, 'warehouse') - 10)
    expect(stock(sent, f.milk, 'store')).toBe(stock(start, f.milk, 'store'))

    await f.shop.ok('POST', `/transfers/${id}/receive`)
    const received = await f.shop.snapshot()
    expect(stock(received, f.milk, 'store')).toBe(stock(start, f.milk, 'store') + 10)
    expect(received.transfers.find((t: any) => t.id === id)).toMatchObject({ status: 'received' })
    expect((await f.shop.send('POST', `/transfers/${id}/cancel`)).statusCode).toBe(422)
    // Partiya muddati o'tkazmada saqlanadi
    expect(received.batches.some((b: any) => b.locationId === 'store' && b.expiryDate === '2026-11-15')).toBe(true)
  })

  it('yuborilgan o‘tkazma bekor qilinsa, sklad tiklanadi', async () => {
    const before = await f.shop.snapshot()
    const { id } = await transfer(true, 5)
    expect(stock(await f.shop.snapshot(), f.milk, 'warehouse')).toBe(stock(before, f.milk, 'warehouse') - 5)
    await f.shop.ok('POST', `/transfers/${id}/cancel`)
    expect(stock(await f.shop.snapshot(), f.milk, 'warehouse')).toBe(stock(before, f.milk, 'warehouse'))
  })

  it('yetarli bo‘lmagan qoldiq bilan yuborib bo‘lmaydi; bir xil joyga o‘tkazma rad etiladi', async () => {
    const { id } = await transfer(false, 9999)
    expect((await f.shop.send('POST', `/transfers/${id}/send`)).statusCode).toBe(422)
    const same = await f.shop.send('POST', '/transfers', { from: 'store', to: 'store', items: [{ productId: f.milk, quantity: 1 }], note: '', send: false })
    expect(same.statusCode).toBe(422)
  })

  it('yetkazib beruvchiga qaytarish va inventarizatsiya', async () => {
    const before = await f.shop.snapshot()
    expect((await f.shop.send('POST', '/stock/returns', { locationId: 'warehouse', supplierId: null, items: [{ productId: f.milk, quantity: 5 }], note: 'Nuqsonli' })).statusCode).toBe(201)
    expect((await f.shop.send('POST', '/stock/returns', { locationId: 'warehouse', supplierId: null, items: [{ productId: f.milk, quantity: 9999 }], note: '' })).statusCode).toBe(422)
    const whAfterReturn = stock(await f.shop.snapshot(), f.milk, 'warehouse')
    expect(whAfterReturn).toBe(stock(before, f.milk, 'warehouse') - 5)

    // Sanalgan miqdor kamroq — farq tuzatish sifatida yoziladi; ko'proq — yangi partiya
    await f.shop.ok('POST', '/stock/audits', { locationId: 'warehouse', items: [{ productId: f.milk, counted: whAfterReturn - 3 }], note: '' })
    expect(stock(await f.shop.snapshot(), f.milk, 'warehouse')).toBe(whAfterReturn - 3)
    await f.shop.ok('POST', '/stock/audits', { locationId: 'warehouse', items: [{ productId: f.milk, counted: whAfterReturn + 4 }], note: '' })
    const final = await f.shop.snapshot()
    expect(stock(final, f.milk, 'warehouse')).toBe(whAfterReturn + 4)
    expect(final.movements.filter((m: any) => m.type === 'audit').map((m: any) => m.quantity)).toEqual([-3, 7])
    expect(final.stockDocs.filter((d: any) => d.kind === 'audit')).toHaveLength(2)
  })

  it('hujjat raqamlari ketma-ket va do‘kon doirasida', async () => {
    const snap = await f.shop.snapshot()
    const numbers = snap.transfers.map((t: any) => t.number)
    expect(numbers[0]).toBe('OT-00001')
    expect(new Set(numbers).size).toBe(numbers.length)
  })
})

describe('rollar va xavfsizlik', () => {
  let f: Fixture
  let cashier: string
  let storekeeper: string

  beforeAll(async () => {
    f = await fixture('roles@example.com')
    await receipt(f, [{ productId: f.milk, quantity: 20, expiryDate: null }])
    for (const [email, role] of [['cashier@roles.example.com', 'cashier'], ['keeper@roles.example.com', 'storekeeper']] as const) {
      await f.shop.ok('POST', '/members', { name: 'Xodim Xodimov', phone: '+998931112233', email, password: 'Xodim12345', role })
    }
    const login = async (email: string) => sessionCookie(await call(app, 'POST', '/auth/login', { payload: { email, password: 'Xodim12345' } }))!
    cashier = await login('cashier@roles.example.com')
    storekeeper = await login('keeper@roles.example.com')
  })

  it('kassir sota oladi (muallif — o‘zi), lekin mahsulot va o‘tkazma yarata olmaydi', async () => {
    const created = await f.shop.send('POST', '/sales', { customerId: null, items: [{ productId: f.milk, quantity: 1, unitPrice: 8000 }], discount: 0, paidCash: 8000, paidCard: 0 }, cashier)
    expect(created.statusCode).toBe(201)
    const snap = await f.shop.snapshot()
    const author = snap.employees.find((e: any) => e.id === snap.sales[0].cashierId)
    expect(author.role).toBe('cashier')

    expect((await f.shop.send('POST', '/products', product(f.categoryId, { name: 'X', sku: 'X-1' }), cashier)).statusCode).toBe(403)
    expect((await f.shop.send('POST', '/categories', { name: 'Yangi' }, cashier)).statusCode).toBe(403)
    expect((await f.shop.send('POST', '/transfers', { from: 'warehouse', to: 'store', items: [{ productId: f.milk, quantity: 1 }], note: '', send: false }, cashier)).statusCode).toBe(403)
    expect((await f.shop.send('POST', '/stock/receipts', { locationId: 'store', items: [{ productId: f.milk, quantity: 1, expiryDate: null }], note: '' }, cashier)).statusCode).toBe(403)
  })

  it('omborchi sota olmaydi, lekin kirim qila oladi', async () => {
    const attempt = await f.shop.send('POST', '/sales', { customerId: null, items: [{ productId: f.milk, quantity: 1, unitPrice: 8000 }], discount: 0, paidCash: 8000, paidCard: 0 }, storekeeper)
    expect(attempt.statusCode).toBe(403)
    const receiptResponse = await f.shop.send('POST', '/stock/receipts', { locationId: 'warehouse', items: [{ productId: f.milk, quantity: 1, expiryDate: null }], note: '' }, storekeeper)
    expect(receiptResponse.statusCode).toBe(201)
  })

  it('snapshot rolga qarab filtrlanadi: kassirga maosh, xarajat va hujjatlar chiqmaydi', async () => {
    const owner = await f.shop.snapshot()
    const cashierView = await f.shop.snapshot(cashier)
    expect(owner.transfers).toBeDefined()
    expect(cashierView.movements).toEqual([])
    expect(cashierView.transfers).toEqual([])
    expect(cashierView.stockDocs).toEqual([])
    expect(cashierView.expenses).toEqual([])
    expect(cashierView.payroll).toEqual([])
    expect(cashierView.employees.every((e: any) => e.salary === 0 && e.phone === '')).toBe(true)
    // POS ishlashi uchun mahsulot, qoldiq va mijozlar bor
    expect(cashierView.products.length).toBeGreaterThan(0)
    expect(cashierView.batches.length).toBeGreaterThan(0)
    expect(cashierView.customers.length).toBeGreaterThan(0)
    const keeperView = await f.shop.snapshot(storekeeper)
    expect(keeperView.customers).toEqual([])
  })

  it('kirmagan foydalanuvchi hech narsa qila olmaydi', async () => {
    for (const [method, url] of [['GET', '/snapshot'], ['POST', '/sales'], ['POST', '/products'], ['POST', '/stock/receipts']] as const) {
      expect((await call(app, method, url, {})).statusCode).toBe(401)
    }
  })

  it('noto‘g‘ri identifikator va tuzilma 400 qaytaradi', async () => {
    expect((await f.shop.send('PUT', '/products/not-a-uuid', product(f.categoryId, {}))).statusCode).toBe(400)
    expect((await f.shop.send('POST', '/sales', { items: [] })).statusCode).toBe(400)
    expect((await f.shop.send('POST', '/products', { ...product(f.categoryId, {}), costPrice: -5 })).statusCode).toBe(400)
  })
})

describe('do‘konlararo ajratish', () => {
  it('boshqa do‘kon mahsulotini sota, o‘zgartira va bekor qila olmaydi', async () => {
    const a = await fixture('tenant-a@example.com')
    const b = await fixture('tenant-b@example.com')
    await receipt(a, [{ productId: a.milk, quantity: 10, expiryDate: null }])
    await receipt(b, [{ productId: b.milk, quantity: 10, expiryDate: null }])
    const aSale = (await sale(a)).json().id

    // B do'koni A'ning mahsulotini sota olmaydi
    const cross = await b.shop.send('POST', '/sales', { customerId: null, items: [{ productId: a.milk, quantity: 1, unitPrice: 8000 }], discount: 0, paidCash: 8000, paidCard: 0 })
    expect(cross.statusCode).toBe(422)
    // A'ning mijozi B savdosiga biriktirilmaydi
    expect((await sale(b, { customerId: a.customerId })).statusCode).toBe(422)
    // A'ning mahsuloti/savdosi/qarzi/o'tkazmasiga tegib bo'lmaydi
    expect((await b.shop.send('PUT', `/products/${a.milk}`, product(b.categoryId, { salePrice: 1 }))).statusCode).toBe(404)
    expect((await b.shop.send('POST', `/sales/${aSale}/cancel`, { kind: 'cancelled', reason: 'Hujum' })).statusCode).toBe(404)
    expect((await b.shop.send('POST', `/customers/${a.customerId}/payments`, { amount: 100, method: 'cash' })).statusCode).toBe(404)
    expect((await b.shop.send('PATCH', `/products/${a.milk}/status`, { status: 'archived' })).statusCode).toBe(404)
    expect((await b.shop.send('POST', '/stock/receipts', { locationId: 'store', items: [{ productId: a.milk, quantity: 5, expiryDate: null }], note: '' })).statusCode).toBe(422)

    // A'ning ma'lumoti o'zgarmagan, B ko'rinishida A yo'q
    const aSnap = await a.shop.snapshot()
    expect(aSnap.sales.find((s: any) => s.id === aSale).status).toBe('completed')
    expect(aSnap.products.find((p: any) => p.id === a.milk).salePrice).toBe(8000)
    const bSnap = await b.shop.snapshot()
    expect(JSON.stringify(bSnap)).not.toContain(a.milk)
    expect(JSON.stringify(bSnap)).not.toContain(aSale)
    // Hisoblagichlar do'konga xos: ikkalasida ham birinchi savdo CH-000001
    expect(aSnap.sales.at(-1).number).toBe('CH-000001')
  })

  it('audit jurnaliga amallar yoziladi', async () => {
    const rows = await pg.query<{ action: string }>(`select distinct action from audit_log where action in ('sale.create', 'product.create', 'transfer.send', 'sale.returned')`)
    expect(rows.rows.map((row) => row.action).sort()).toEqual(['product.create', 'sale.create', 'sale.returned', 'transfer.send'])
  })
})
