import { beforeAll, describe, expect, it } from 'vitest'
import { call, createTestApp, makeShop, sessionCookie, type Shop, type TestApp } from './helpers.js'

let app: TestApp

beforeAll(async () => {
  ;({ app } = await createTestApp())
})

const employee = (over: Record<string, unknown> = {}) => ({
  name: 'Karim Sotuvchi', phone: '+998 93 111 22 33', position: 'Kassir', role: 'cashier', hireDate: '2026-02-01', salaryType: 'monthly', salary: 2_500_000, status: 'active', ...over,
})
const login = async (email: string, password: string) => call(app, 'POST', '/auth/login', { payload: { email, password } })
type Snap = Awaited<ReturnType<Shop['snapshot']>>
const find = (snap: Snap, id: string) => snap.employees.find((e: any) => e.id === id)

describe('xodimga login ochish', () => {
  let shop: Shop
  let karim: string
  let cashierCookie: string

  beforeAll(async () => {
    shop = await makeShop(app, 'boss@login.example.com')
    karim = (await shop.ok('POST', '/employees', employee())).employee.id
  })

  it('egasi login ochadi; xodim shu email/parol bilan o‘z roli doirasida kiradi', async () => {
    expect(find(await shop.snapshot(), karim).account).toBeNull()
    const created = await shop.send('POST', `/employees/${karim}/login`, { email: 'Karim@Login.Example.com', password: 'Kassa12345' })
    expect(created.statusCode).toBe(201)
    expect(find(await shop.snapshot(), karim).account).toEqual({ email: 'karim@login.example.com' })

    const response = await login('karim@login.example.com', 'Kassa12345')
    expect(response.statusCode).toBe(200)
    expect(response.json().current.role).toBe('cashier')
    cashierCookie = sessionCookie(response)!
    expect((await shop.send('GET', '/shop', undefined, cashierCookie)).statusCode).toBe(200)
    expect((await shop.send('POST', '/products', {}, cashierCookie)).statusCode).toBe(403)
  })

  it('takroriy email, zaif parol, ikkinchi login va nofaol xodim rad etiladi', async () => {
    const other = (await shop.ok('POST', '/employees', employee({ name: 'Boshqa Xodim', phone: '+998 93 222 33 44' }))).employee.id
    expect((await shop.send('POST', `/employees/${other}/login`, { email: 'karim@login.example.com', password: 'Kassa12345' })).statusCode).toBe(409)
    expect((await shop.send('POST', `/employees/${other}/login`, { email: 'x@login.example.com', password: 'short' })).statusCode).toBe(400)
    expect((await shop.send('POST', `/employees/${karim}/login`, { email: 'again@login.example.com', password: 'Kassa12345' })).statusCode).toBe(422)
    const inactive = (await shop.ok('POST', '/employees', employee({ name: 'Nofaol Xodim', phone: '+998 93 333 44 55', status: 'inactive' }))).employee.id
    expect((await shop.send('POST', `/employees/${inactive}/login`, { email: 'inactive@login.example.com', password: 'Kassa12345' })).statusCode).toBe(422)
  })

  it('login ochish faqat egasiga ruxsat: kassir va hisobchi rad etiladi', async () => {
    const other = (await shop.ok('POST', '/employees', employee({ name: 'Uchinchi Xodim', phone: '+998 93 444 55 66' }))).employee.id
    expect((await shop.send('POST', `/employees/${other}/login`, { email: 'third@login.example.com', password: 'Kassa12345' }, cashierCookie)).statusCode).toBe(403)
    expect((await shop.send('PUT', `/employees/${karim}/login`, { password: 'Boshqa12345' }, cashierCookie)).statusCode).toBe(403)
    expect((await shop.send('DELETE', `/employees/${karim}/login`, undefined, cashierCookie)).statusCode).toBe(403)
  })

  it('akkaunt ma’lumoti faqat xodimlarni ko‘ra oladigan rollarga ko‘rinadi', async () => {
    expect(find(await shop.snapshot(cashierCookie), karim).account).toBeNull()
  })

  it('rol o‘zgarsa, kirish huquqi darhol shunga mos o‘zgaradi', async () => {
    expect((await shop.send('POST', '/expenses', { date: '2026-10-20', category: 'rent', amount: 1000, note: '', employeeId: karim }, cashierCookie)).statusCode).toBe(403)
    await shop.ok('PUT', `/employees/${karim}`, employee({ role: 'accountant', position: 'Buxgalter' }))
    expect((await shop.send('POST', '/expenses', { date: '2026-10-20', category: 'rent', amount: 1000, note: '', employeeId: karim }, cashierCookie)).statusCode).toBe(201)
    await shop.ok('PUT', `/employees/${karim}`, employee({ role: 'cashier' }))
    expect((await shop.send('POST', '/expenses', { date: '2026-10-20', category: 'rent', amount: 1000, note: '', employeeId: karim }, cashierCookie)).statusCode).toBe(403)
  })

  it('parolni yangilash eski sessiyalarni yopadi; eski parol ishlamaydi', async () => {
    expect((await shop.send('PUT', `/employees/${karim}/login`, { password: 'weak' })).statusCode).toBe(400)
    expect((await shop.send('PUT', `/employees/${karim}/login`, { password: 'Yangi12345' })).statusCode).toBe(200)
    expect((await shop.send('GET', '/shop', undefined, cashierCookie)).statusCode).toBe(401)
    expect((await login('karim@login.example.com', 'Kassa12345')).statusCode).toBe(401)
    const fresh = await login('karim@login.example.com', 'Yangi12345')
    expect(fresh.statusCode).toBe(200)
    cashierCookie = sessionCookie(fresh)!
  })

  it('o‘zining parolini/loginini/rolini bu yo‘l bilan o‘zgartira olmaydi; oxirgi egasi himoyalangan', async () => {
    const snap = await shop.snapshot()
    const owner = snap.employees.find((e: any) => e.role === 'owner')
    expect((await shop.send('PUT', `/employees/${owner.id}/login`, { password: 'Yangi12345' })).statusCode).toBe(422)
    expect((await shop.send('DELETE', `/employees/${owner.id}/login`)).statusCode).toBe(422)
    expect((await shop.send('PUT', `/employees/${owner.id}`, employee({ name: owner.name, phone: owner.phone ?? '+998 93 111 22 33', role: 'manager' }))).statusCode).toBe(422)
    expect((await shop.send('PUT', `/employees/${owner.id}`, employee({ name: owner.name, role: 'owner', status: 'inactive' }))).statusCode).toBe(422)
  })

  it('ikkinchi egasi qo‘shilsa, birinchisini pasaytirish mumkin, lekin oxirgisini emas', async () => {
    const second = (await shop.ok('POST', '/employees', employee({ name: 'Sherik Egasi', phone: '+998 93 555 66 77', role: 'owner', position: 'Hamkor' }))).employee.id
    await shop.ok('POST', `/employees/${second}/login`, { email: 'partner@login.example.com', password: 'Hamkor12345' })
    const partner = sessionCookie(await login('partner@login.example.com', 'Hamkor12345'))!
    const owner = (await shop.snapshot()).employees.find((e: any) => e.name === 'Ali Valiyev')
    // Sherik asosiy egasini menejerga tushiradi: ikkinchi egasi bor — mumkin
    expect((await shop.send('PUT', `/employees/${owner.id}`, employee({ name: owner.name, role: 'manager', position: 'Menejer' }), partner)).statusCode).toBe(200)
    // Endi sherik yagona egasi: loginini ham, rolini ham tegish mumkin emas (o'zi emas, boshqa tomonidan ham)
    expect((await shop.send('DELETE', `/employees/${second}/login`, undefined, partner)).statusCode).toBe(422) // o'zi
    const oldOwnerCookie = shop.cookie
    // Asosiy hisob endi menejer: egaligini yo'qotgan
    expect((await shop.send('POST', `/employees/${karim}/login`, { email: 'z@login.example.com', password: 'Kassa12345' }, oldOwnerCookie)).statusCode).toBe(403)
  })

  it('huquqni olib tashlash: xodim kira olmaydi, yozuvi va tarixi qoladi', async () => {
    const boss = await makeShop(app, 'boss2@login.example.com')
    const emp = (await boss.ok('POST', '/employees', employee({ name: 'Vaqtinchalik', phone: '+998 93 666 77 88' }))).employee.id
    await boss.ok('POST', `/employees/${emp}/login`, { email: 'temp@login.example.com', password: 'Vaqt12345' })
    const cookie = sessionCookie(await login('temp@login.example.com', 'Vaqt12345'))!
    expect((await boss.send('GET', '/shop', undefined, cookie)).statusCode).toBe(200)

    expect((await boss.send('DELETE', `/employees/${emp}/login`)).statusCode).toBe(200)
    expect((await boss.send('GET', '/shop', undefined, cookie)).statusCode).toBe(401)
    expect((await login('temp@login.example.com', 'Vaqt12345')).statusCode).toBe(401)
    const record = find(await boss.snapshot(), emp)
    expect(record.name).toBe('Vaqtinchalik')
    expect(record.account).toBeNull()
    expect((await boss.send('DELETE', `/employees/${emp}/login`)).statusCode).toBe(422) // allaqachon yo'q
    // Email qayta ishlatilishi mumkin
    expect((await boss.send('POST', `/employees/${emp}/login`, { email: 'temp@login.example.com', password: 'Vaqt12345' })).statusCode).toBe(201)
  })

  it('boshqa do‘kon egasi bu do‘kon xodimiga login ocha olmaydi', async () => {
    const intruder = await makeShop(app, 'intruder@login.example.com')
    expect((await intruder.send('POST', `/employees/${karim}/login`, { email: 'hack@login.example.com', password: 'Hack12345' })).statusCode).toBe(404)
    expect((await intruder.send('PUT', `/employees/${karim}/login`, { password: 'Hack12345' })).statusCode).toBe(422)
    expect((await intruder.send('DELETE', `/employees/${karim}/login`)).statusCode).toBe(422)
    expect((await login('karim@login.example.com', 'Yangi12345')).statusCode).toBe(200)
  })
})
