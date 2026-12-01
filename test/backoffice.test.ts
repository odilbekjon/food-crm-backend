import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, createTestApp, makeShop, sessionCookie, type Shop, type TestApp } from './helpers.js'

let app: TestApp
let pg: PGlite
let clock: { value: Date }

beforeAll(async () => {
  ;({ app, pg, clock } = await createTestApp())
})

type Snap = Awaited<ReturnType<Shop['snapshot']>>

interface Ctx {
  shop: Shop
  milk: string
  supplierId: string
  cashier: string
  storekeeper: string
  accountant: string
  manager: string
}

const supplierBody = (over: Record<string, unknown> = {}) => ({ name: 'Agro-Fresh MChJ', phone: '+998712001122', address: 'Toshkent', note: '', ...over })

async function setup(email: string): Promise<Ctx> {
  const shop = await makeShop(app, email)
  const { category } = await shop.ok('POST', '/categories', { name: 'Sut' })
  const { product } = await shop.ok('POST', '/products', {
    name: 'Sut 1 litr', sku: 'SUT-1', barcode: '', categoryId: category.id, unit: 'dona', costPrice: 6000, salePrice: 8000, minStock: 5, shelfLifeDays: 7,
  })
  const { supplier } = await shop.ok('POST', '/suppliers', supplierBody())
  const logins: Record<string, string> = {}
  for (const role of ['cashier', 'storekeeper', 'accountant', 'manager']) {
    const mail = `${role}.${email}`
    await shop.ok('POST', '/members', { name: `${role} xodim`, phone: '+998931112233', email: mail, password: 'Xodim12345', role })
    logins[role] = sessionCookie(await call(app, 'POST', '/auth/login', { payload: { email: mail, password: 'Xodim12345' } }))!
  }
  return { shop, milk: product.id, supplierId: supplier.id, cashier: logins.cashier!, storekeeper: logins.storekeeper!, accountant: logins.accountant!, manager: logins.manager! }
}

const stock = (snap: Snap, productId: string, location: string) =>
  snap.batches.filter((b: any) => b.productId === productId && b.locationId === location).reduce((sum: number, b: any) => sum + b.quantity, 0)

describe('yetkazib beruvchilar', () => {
  let c: Ctx
  beforeAll(async () => {
    c = await setup('suppliers@example.com')
  })

  it('nom takrorlanmaydi (katta-kichik harfga e’tiborsiz), telefon tekshiriladi', async () => {
    expect((await c.shop.send('POST', '/suppliers', supplierBody({ name: 'AGRO-FRESH mchj' }))).statusCode).toBe(422)
    expect((await c.shop.send('POST', '/suppliers', supplierBody({ name: 'Boshqa', phone: '123' }))).statusCode).toBe(400)
  })

  it('tahrirlash va arxivlash; kassir qila olmaydi, omborchi qila oladi', async () => {
    const updated = await c.shop.ok('PUT', `/suppliers/${c.supplierId}`, supplierBody({ address: 'Samarqand' }))
    expect(updated.supplier.address).toBe('Samarqand')
    await c.shop.ok('PATCH', `/suppliers/${c.supplierId}/status`, { status: 'archived' })
    expect((await c.shop.snapshot()).suppliers.find((s: any) => s.id === c.supplierId).status).toBe('archived')
    await c.shop.ok('PATCH', `/suppliers/${c.supplierId}/status`, { status: 'active' })
    expect((await c.shop.send('POST', '/suppliers', supplierBody({ name: 'Cashier test' }), c.cashier)).statusCode).toBe(403)
    expect((await c.shop.send('POST', '/suppliers', supplierBody({ name: 'Keeper supplier' }), c.storekeeper)).statusCode).toBe(201)
  })
})

describe('xaridlar', () => {
  let c: Ctx
  const purchase = (c: Ctx, over: Record<string, unknown> = {}) =>
    c.shop.send('POST', '/purchases', {
      supplierId: c.supplierId,
      date: '2026-10-20',
      items: [{ productId: c.milk, quantity: 10, costPrice: 6500, expiryDate: '2026-11-20' }],
      paid: 15000,
      note: '',
      confirm: false,
      ...over,
    })

  beforeAll(async () => {
    c = await setup('purchases@example.com')
  })

  it('qoralama xarid yaratadi: jami hisoblanadi, boshlang‘ich to‘lov yoziladi, qoldiq o‘zgarmaydi', async () => {
    const response = await purchase(c)
    expect(response.statusCode).toBe(201)
    const snap = await c.shop.snapshot()
    const created = snap.purchases.find((p: any) => p.id === response.json().id)
    expect(created).toMatchObject({ status: 'draft', total: 65000 })
    expect(created.number).toMatch(/^XR-\d{5}$/)
    expect(created.date.startsWith('2026-10-20T')).toBe(true)
    expect(created.payments).toHaveLength(1)
    expect(created.payments[0]).toMatchObject({ amount: 15000, note: 'Xarid paytida' })
    expect(stock(snap, c.milk, 'warehouse')).toBe(0)
  })

  it('tasdiqlash skladga kirim qiladi, tannarxni yangilaydi; ikkinchi marta tasdiqlab bo‘lmaydi', async () => {
    const { id } = (await purchase(c)).json()
    await c.shop.ok('POST', `/purchases/${id}/confirm`)
    const snap = await c.shop.snapshot()
    expect(stock(snap, c.milk, 'warehouse')).toBe(10)
    expect(snap.batches.find((b: any) => b.productId === c.milk).expiryDate).toBe('2026-11-20')
    expect(snap.movements.some((m: any) => m.type === 'purchase' && m.refId === id && m.quantity === 10)).toBe(true)
    expect(snap.products.find((p: any) => p.id === c.milk).costPrice).toBe(6500)
    expect((await c.shop.send('POST', `/purchases/${id}/confirm`)).statusCode).toBe(422)
    expect((await c.shop.send('POST', `/purchases/${id}/cancel`)).statusCode).toBe(422)
  })

  it('confirm:true darhol tasdiqlaydi; qoralamani bekor qilish mumkin', async () => {
    const before = stock(await c.shop.snapshot(), c.milk, 'warehouse')
    const confirmed = await purchase(c, { confirm: true, paid: 0 })
    expect(confirmed.statusCode).toBe(201)
    expect(stock(await c.shop.snapshot(), c.milk, 'warehouse')).toBe(before + 10)

    const draft = (await purchase(c, { paid: 0 })).json().id
    await c.shop.ok('POST', `/purchases/${draft}/cancel`)
    const snap = await c.shop.snapshot()
    expect(snap.purchases.find((p: any) => p.id === draft).status).toBe('cancelled')
    expect(stock(snap, c.milk, 'warehouse')).toBe(before + 10)
  })

  it('yetkazib beruvchiga to‘lov: faqat tasdiqlangan xarid, qolgan qarz doirasida', async () => {
    const draft = (await purchase(c, { paid: 0 })).json().id
    expect((await c.shop.send('POST', `/purchases/${draft}/payments`, { amount: 1000 })).statusCode).toBe(422)

    const { id } = (await purchase(c, { paid: 25000, confirm: true })).json()
    expect((await c.shop.send('POST', `/purchases/${id}/payments`, { amount: 40001 })).statusCode).toBe(422)
    expect((await c.shop.send('POST', `/purchases/${id}/payments`, { amount: 40000, note: 'Qolgani' })).statusCode).toBe(201)
    expect((await c.shop.send('POST', `/purchases/${id}/payments`, { amount: 1 })).statusCode).toBe(422)
    const paid = (await c.shop.snapshot()).purchases.find((p: any) => p.id === id).payments.reduce((sum: number, p: any) => sum + p.amount, 0)
    expect(paid).toBe(65000)
  })

  it('noto‘g‘ri kiritishlar rad etiladi', async () => {
    expect((await purchase(c, { paid: 99999999 })).statusCode).toBe(422)
    expect((await purchase(c, { items: [{ productId: c.milk, quantity: 1.5, costPrice: 100, expiryDate: null }], paid: 0 })).statusCode).toBe(422)
    expect((await purchase(c, { items: [{ productId: c.milk, quantity: 1, costPrice: 100, expiryDate: null }, { productId: c.milk, quantity: 1, costPrice: 100, expiryDate: null }], paid: 0 })).statusCode).toBe(422)
    expect((await purchase(c, { date: '2026-12-31', paid: 0 })).statusCode).toBe(422)
    expect((await purchase(c, { date: '2024-01-01', paid: 0 })).statusCode).toBe(422)
    expect((await purchase(c, { items: [], paid: 0 })).statusCode).toBe(400)
  })

  it('kassir xarid qila olmaydi; boshqa do‘kon yetkazib beruvchisi/mahsuloti ishlamaydi', async () => {
    expect((await c.shop.send('POST', '/purchases', {
      supplierId: c.supplierId, date: '2026-10-20', items: [{ productId: c.milk, quantity: 1, costPrice: 100, expiryDate: null }], paid: 0, note: '', confirm: false,
    }, c.cashier)).statusCode).toBe(403)

    const other = await setup('purchases-other@example.com')
    expect((await purchase(other, { supplierId: c.supplierId, paid: 0 })).statusCode).toBe(422)
    expect((await purchase(other, { items: [{ productId: c.milk, quantity: 1, costPrice: 100, expiryDate: null }], paid: 0 })).statusCode).toBe(422)
    const { id } = (await purchase(c, { paid: 0 })).json()
    expect((await other.shop.send('POST', `/purchases/${id}/confirm`)).statusCode).toBe(404)
  })
})

describe('xarajatlar', () => {
  let c: Ctx
  const body = (employeeId: string, over: Record<string, unknown> = {}) => ({ date: '2026-10-20', category: 'rent', amount: 2_000_000, note: 'Oktabr ijarasi', employeeId, ...over })
  let ownerEmployee: string

  beforeAll(async () => {
    c = await setup('expenses@example.com')
    ownerEmployee = (await c.shop.snapshot()).employees.find((e: any) => e.role === 'owner').id
  })

  it('yaratish, tahrirlash, o‘chirish (o‘chirilgan nusxa auditda qoladi)', async () => {
    const created = await c.shop.ok('POST', '/expenses', body(ownerEmployee))
    expect(created.expense).toMatchObject({ amount: 2_000_000, category: 'rent' })
    const updated = await c.shop.ok('PUT', `/expenses/${created.expense.id}`, body(ownerEmployee, { amount: 2_100_000 }))
    expect(updated.expense.amount).toBe(2_100_000)
    await c.shop.ok('DELETE', `/expenses/${created.expense.id}`)
    expect((await c.shop.snapshot()).expenses).toHaveLength(0)
    const audit = await pg.query<{ data: { amount: number } }>(`select data from audit_log where action = 'expense.delete' and entity_id = $1`, [created.expense.id])
    expect(audit.rows[0]?.data.amount).toBe(2_100_000)
    expect((await c.shop.send('DELETE', `/expenses/${created.expense.id}`)).statusCode).toBe(404)
  })

  it('summa va xodim tekshiriladi', async () => {
    expect((await c.shop.send('POST', '/expenses', body(ownerEmployee, { amount: 0 }))).statusCode).toBe(400)
    expect((await c.shop.send('POST', '/expenses', body(ownerEmployee, { amount: 100.5 }))).statusCode).toBe(400)
    expect((await c.shop.send('POST', '/expenses', body(crypto.randomUUID()))).statusCode).toBe(422)
    const other = await setup('expenses-other@example.com')
    const foreign = (await other.shop.snapshot()).employees[0].id
    expect((await c.shop.send('POST', '/expenses', body(foreign))).statusCode).toBe(422)
  })

  it('buxgalter yoza oladi; kassir va omborchi yoza olmaydi', async () => {
    expect((await c.shop.send('POST', '/expenses', body(ownerEmployee), c.accountant)).statusCode).toBe(201)
    expect((await c.shop.send('POST', '/expenses', body(ownerEmployee), c.cashier)).statusCode).toBe(403)
    expect((await c.shop.send('POST', '/expenses', body(ownerEmployee), c.storekeeper)).statusCode).toBe(403)
  })
})

describe('xodimlar va oylik', () => {
  let c: Ctx
  const employee = (over: Record<string, unknown> = {}) => ({
    name: 'Dilnoza Yusupova', phone: '+998 90 555 66 77', position: 'Sotuvchi', role: 'cashier', hireDate: '2026-01-15', salaryType: 'monthly', salary: 3_000_000, status: 'active', ...over,
  })
  const payrollOf = async (id: string) => (await c.shop.snapshot()).payroll.find((r: any) => r.id === id)

  beforeAll(async () => {
    c = await setup('payroll@example.com')
  })

  it('xodim yaratish va tahrirlash; telefon va lavozim tekshiriladi', async () => {
    const created = await c.shop.ok('POST', '/employees', employee())
    expect(created.employee).toMatchObject({ name: 'Dilnoza Yusupova', salary: 3_000_000, status: 'active' })
    const updated = await c.shop.ok('PUT', `/employees/${created.employee.id}`, employee({ salary: 3_500_000 }))
    expect(updated.employee.salary).toBe(3_500_000)
    expect((await c.shop.send('POST', '/employees', employee({ phone: '12' }))).statusCode).toBe(400)
    expect((await c.shop.send('POST', '/employees', employee({ position: 'a' }))).statusCode).toBe(400)
    expect((await c.shop.send('POST', '/employees', employee(), c.manager)).statusCode).toBe(403) // menejer faqat ko'radi
  })

  it('nofaol qilingan xodim tizimga kira olmaydi; o‘zini nofaol qila olmaydi', async () => {
    const snap = await c.shop.snapshot()
    const cashierEmployee = snap.employees.find((e: any) => e.name === 'cashier xodim')
    const owner = snap.employees.find((e: any) => e.role === 'owner')
    expect((await c.shop.send('GET', '/shop', undefined, c.cashier)).statusCode).toBe(200)
    await c.shop.ok('PUT', `/employees/${cashierEmployee.id}`, employee({ name: cashierEmployee.name, role: 'cashier', status: 'inactive' }))
    expect((await c.shop.send('GET', '/shop', undefined, c.cashier)).statusCode).toBe(403)
    expect((await c.shop.send('PUT', `/employees/${owner.id}`, employee({ name: owner.name, role: 'owner', status: 'inactive' }))).statusCode).toBe(422)
  })

  it('oylik: qoralama yaratish takrorlanmaydi; yangilash, tasdiqlash va to‘lash', async () => {
    const active = (await c.shop.snapshot()).employees.filter((e: any) => e.status === 'active').length
    const first = await c.shop.ok('POST', '/payroll/generate', { period: '2026-10' })
    expect(first.created).toBe(active)
    expect((await c.shop.ok('POST', '/payroll/generate', { period: '2026-10' })).created).toBe(0)
    expect((await c.shop.send('POST', '/payroll/generate', { period: '2026-13' })).statusCode).toBe(400)

    const snap = await c.shop.snapshot()
    const dilnoza = snap.employees.find((e: any) => e.name === 'Dilnoza Yusupova')
    const record = snap.payroll.find((r: any) => r.employeeId === dilnoza.id)
    expect(record).toMatchObject({ baseSalary: 3_500_000, status: 'draft', paid: 0 })

    // Avans hisoblangan oylikdan oshmasin
    expect((await c.shop.send('PATCH', `/payroll/${record.id}`, { baseSalary: 3_500_000, bonus: 0, deduction: 0, advance: 4_000_000, note: '' })).statusCode).toBe(422)
    await c.shop.ok('PATCH', `/payroll/${record.id}`, { baseSalary: 3_500_000, bonus: 300_000, deduction: 100_000, advance: 500_000, note: 'Reja bajarildi' })
    // to'lanadigan = 3 500 000 + 300 000 − 100 000 − 500 000 = 3 200 000
    expect((await c.shop.send('POST', `/payroll/${record.id}/payments`, { amount: 1000 })).statusCode).toBe(422) // tasdiqlanmagan

    await c.shop.ok('POST', `/payroll/${record.id}/approve`)
    expect((await payrollOf(record.id)).status).toBe('approved')
    expect((await c.shop.send('PATCH', `/payroll/${record.id}`, { baseSalary: 1, bonus: 0, deduction: 0, advance: 0, note: '' })).statusCode).toBe(422)
    expect((await c.shop.send('POST', `/payroll/${record.id}/approve`)).statusCode).toBe(422)

    await c.shop.ok('POST', `/payroll/${record.id}/payments`, { amount: 2_000_000 })
    expect(await payrollOf(record.id)).toMatchObject({ paid: 2_000_000, status: 'approved' })
    expect((await c.shop.send('POST', `/payroll/${record.id}/payments`, { amount: 1_200_001 })).statusCode).toBe(422)
    await c.shop.ok('POST', `/payroll/${record.id}/payments`, { amount: 1_200_000 })
    const done = await payrollOf(record.id)
    expect(done).toMatchObject({ paid: 3_200_000, status: 'paid' })
    expect(done.paidAt).toBeTruthy()
  })

  it('to‘lanadigan summa nol bo‘lsa, tasdiqlash darhol "to‘langan" qiladi', async () => {
    const created = await c.shop.ok('POST', '/employees', employee({ name: 'Avans Olgan', phone: '+998 90 777 88 99', salary: 1_000_000 }))
    await c.shop.ok('POST', '/payroll/generate', { period: '2026-11' })
    const record = (await c.shop.snapshot()).payroll.find((r: any) => r.employeeId === created.employee.id && r.period === '2026-11')
    await c.shop.ok('PATCH', `/payroll/${record.id}`, { baseSalary: 1_000_000, bonus: 0, deduction: 0, advance: 1_000_000, note: '' })
    await c.shop.ok('POST', `/payroll/${record.id}/approve`)
    expect(await payrollOf(record.id)).toMatchObject({ status: 'paid', paid: 0 })
  })

  it('oylik bo‘limi: buxgalter to‘liq, menejer faqat ko‘radi, kassir hech narsa ko‘rmaydi', async () => {
    const record = (await c.shop.snapshot()).payroll[0]
    expect((await c.shop.send('POST', `/payroll/${record.id}/approve`, undefined, c.manager)).statusCode).toBe(403)
    expect((await c.shop.send('POST', '/payroll/generate', { period: '2026-12' }, c.accountant)).statusCode).toBe(201)
    expect((await c.shop.snapshot(c.manager)).payroll.length).toBeGreaterThan(0)
    expect((await c.shop.snapshot(c.storekeeper)).payroll).toEqual([])
  })

  it('boshqa do‘kon oyligiga tegib bo‘lmaydi', async () => {
    const other = await setup('payroll-other@example.com')
    const record = (await c.shop.snapshot()).payroll[0]
    expect((await other.shop.send('POST', `/payroll/${record.id}/approve`)).statusCode).toBe(404)
    expect((await other.shop.send('PATCH', `/payroll/${record.id}`, { baseSalary: 1, bonus: 0, deduction: 0, advance: 0, note: '' })).statusCode).toBe(404)
  })
})

describe('sozlamalar', () => {
  let c: Ctx
  beforeAll(async () => {
    c = await setup('settings@example.com')
  })

  it('do‘kon ma’lumotlari va nasiya muddatini yangilash', async () => {
    await c.shop.ok('PATCH', '/settings', { storeName: 'Yangi Market', storePhone: '+998711112233', storeAddress: 'Chilonzor', defaultDebtDays: 21 })
    expect((await c.shop.snapshot()).settings).toMatchObject({ storeName: 'Yangi Market', storeAddress: 'Chilonzor', defaultDebtDays: 21 })
    expect((await c.shop.send('PATCH', '/settings', { defaultDebtDays: 0 })).statusCode).toBe(400)
    expect((await c.shop.send('PATCH', '/settings', { defaultDebtDays: 400 })).statusCode).toBe(400)
    expect((await c.shop.send('PATCH', '/settings', { storeName: 'a' })).statusCode).toBe(400)
  })

  it('o‘lchov birliklari: qo‘shish, ishlatilayotganini o‘chirib bo‘lmaydi, ishlatilmaganini o‘chirish mumkin', async () => {
    const units = (await c.shop.snapshot()).settings.units
    await c.shop.ok('PATCH', '/settings', { units: [...units, { id: 'qop', name: 'Qop (25 kg)', allowDecimal: false }] })
    expect((await c.shop.snapshot()).settings.units.map((u: any) => u.id)).toContain('qop')
    // "dona" mahsulotda ishlatilmoqda
    const withoutDona = (await c.shop.snapshot()).settings.units.filter((u: any) => u.id !== 'dona')
    const blocked = await c.shop.send('PATCH', '/settings', { units: withoutDona })
    expect(blocked.statusCode).toBe(422)
    expect(blocked.json().error.message).toMatch(/ishlatilmoqda/)
    const withoutQop = (await c.shop.snapshot()).settings.units.filter((u: any) => u.id !== 'qop')
    await c.shop.ok('PATCH', '/settings', { units: withoutQop })
    expect((await c.shop.snapshot()).settings.units.map((u: any) => u.id)).not.toContain('qop')
    expect((await c.shop.send('PATCH', '/settings', { units: [{ id: 'BAD ID!', name: 'Xato', allowDecimal: false }] })).statusCode).toBe(400)
    expect((await c.shop.send('PATCH', '/settings', { units: [...units, { id: 'kg', name: 'Takror', allowDecimal: true }] })).statusCode).toBe(422)
  })

  it('to‘lov turlari: naqdni o‘chirib bo‘lmaydi, boshqalarini yoqib-o‘chirish mumkin', async () => {
    const methods = (await c.shop.snapshot()).settings.paymentMethods
    expect((await c.shop.send('PATCH', '/settings', { paymentMethods: methods.map((m: any) => (m.id === 'cash' ? { ...m, enabled: false } : m)) })).statusCode).toBe(422)
    await c.shop.ok('PATCH', '/settings', { paymentMethods: methods.map((m: any) => (m.id === 'card' ? { ...m, enabled: false } : m)) })
    expect((await c.shop.snapshot()).settings.paymentMethods.find((m: any) => m.id === 'card').enabled).toBe(false)
  })

  it('sozlamani faqat egasi o‘zgartiradi: menejer, kassir va buxgalter rad etiladi', async () => {
    for (const cookie of [c.manager, c.cashier, c.accountant, c.storekeeper]) {
      expect((await c.shop.send('PATCH', '/settings', { storeName: 'Hack Market' }, cookie)).statusCode).toBe(403)
    }
    expect((await c.shop.snapshot()).settings.storeName).not.toBe('Hack Market')
  })
})

describe('mijoz qoidalari (mock bilan moslik)', () => {
  it('telefon takrorlanmaydi va qarzi bor mijozni arxivlab bo‘lmaydi', async () => {
    const c = await setup('customers@example.com')
    const { customer } = await c.shop.ok('POST', '/customers', { name: 'Vali Karimov', phone: '+998 90 123 45 67' })
    const duplicate = await c.shop.send('POST', '/customers', { name: 'Boshqa Odam', phone: '998901234567' })
    expect(duplicate.statusCode).toBe(422)
    expect((await c.shop.send('POST', '/customers', { name: 'Telefonsiz', phone: '' })).statusCode).toBe(400)

    await c.shop.ok('POST', '/purchases', {
      supplierId: c.supplierId, date: '2026-10-20', items: [{ productId: c.milk, quantity: 10, costPrice: 6000, expiryDate: null }], paid: 0, note: '', confirm: true,
    })
    await c.shop.ok('POST', '/transfers', { from: 'warehouse', to: 'store', items: [{ productId: c.milk, quantity: 10 }], note: '', send: true })
    const transferId = (await c.shop.snapshot()).transfers[0].id
    await c.shop.ok('POST', `/transfers/${transferId}/receive`)
    await c.shop.ok('POST', '/sales', { customerId: customer.id, items: [{ productId: c.milk, quantity: 2, unitPrice: 8000 }], discount: 0, paidCash: 0, paidCard: 0 })
    const blocked = await c.shop.send('PATCH', `/customers/${customer.id}/status`, { status: 'archived' })
    expect(blocked.statusCode).toBe(422)
    expect(blocked.json().error.message).toMatch(/Qarzi bor/)

    const debt = (await c.shop.snapshot()).debts[0]
    await c.shop.ok('POST', `/debts/${debt.id}/payments`, { amount: 16000, method: 'cash' })
    expect((await c.shop.send('PATCH', `/customers/${customer.id}/status`, { status: 'archived' })).statusCode).toBe(200)

    await c.shop.ok('POST', `/customers/${customer.id}/notes`, { text: 'Birinchi izoh' })
    clock.value = new Date(clock.value.getTime() + 60_000)
    await c.shop.ok('POST', `/customers/${customer.id}/notes`, { text: 'Ikkinchi izoh' })
    const notes = (await c.shop.snapshot()).customers[0].notes
    expect(notes.map((n: any) => n.text)).toEqual(['Ikkinchi izoh', 'Birinchi izoh']) // eng yangisi birinchi
  })
})
