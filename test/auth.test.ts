import { beforeAll, describe, expect, it } from 'vitest'
import { call, createTestApp, ORIGIN, sessionCookie, signup, validSignup, type TestApp } from './helpers.js'
import type { PGlite } from '@electric-sql/pglite'

let app: TestApp
let pg: PGlite

beforeAll(async () => {
  ;({ app, pg } = await createTestApp())
})

describe('ro‘yxatdan o‘tish va kirish', () => {
  it('signup do‘kon, egasi va xavfsiz cookie yaratadi', async () => {
    const { response, body, cookie } = await signup(app, 'owner1@example.com', 'Birinchi do‘kon')
    expect(response.statusCode).toBe(201)
    expect(body.current.role).toBe('owner')
    expect(body.memberships[0].shopName).toBe('Birinchi do‘kon')
    const setCookie = String(response.headers['set-cookie'])
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/SameSite=Lax/i)
    expect(cookie.length).toBeGreaterThan(30)
    // Parol javobda ham, bazada ham ochiq holda yo'q
    expect(JSON.stringify(body)).not.toMatch(/Secret123|passwordHash|password_hash/)
    const stored = await pg.query<{ password_hash: string }>(`select password_hash from users where email = 'owner1@example.com'`)
    expect(stored.rows[0]?.password_hash.startsWith('scrypt$')).toBe(true)
    expect(stored.rows[0]?.password_hash).not.toContain('Secret123')
  })

  it('sessiya tokeni bazada ochiq saqlanmaydi (faqat xeshi)', async () => {
    const { cookie } = await signup(app, 'owner2@example.com')
    const rows = await pg.query<{ token_hash: string }>(`select token_hash from sessions`)
    expect(rows.rows.some((row) => row.token_hash === cookie)).toBe(false)
    expect(rows.rows.every((row) => row.token_hash.length === 64)).toBe(true)
  })

  it('zaif parol va noto‘g‘ri maydonlar 400 qaytaradi', async () => {
    const response = await call(app, 'POST', '/auth/signup', {
      payload: { ...validSignup('weak@example.com'), password: 'short', phone: 'abc' },
    })
    expect(response.statusCode).toBe(400)
    const { error } = response.json()
    expect(error.code).toBe('validation')
    expect(Object.keys(error.fields)).toEqual(expect.arrayContaining(['password', 'phone']))
  })

  it('takroriy email 409 qaytaradi (katta-kichik harfga e’tiborsiz)', async () => {
    await signup(app, 'dup@example.com')
    const response = await call(app, 'POST', '/auth/signup', { payload: validSignup('DUP@Example.com') })
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('email_taken')
  })

  it('login: noto‘g‘ri parol va mavjud bo‘lmagan email bir xil javob beradi', async () => {
    await signup(app, 'login@example.com')
    const wrongPassword = await call(app, 'POST', '/auth/login', { payload: { email: 'login@example.com', password: 'Wrong1234' } })
    const unknownEmail = await call(app, 'POST', '/auth/login', { payload: { email: 'nobody@example.com', password: 'Wrong1234' } })
    expect(wrongPassword.statusCode).toBe(401)
    expect(unknownEmail.statusCode).toBe(401)
    expect(wrongPassword.json()).toEqual(unknownEmail.json())
    expect(sessionCookie(wrongPassword)).toBeUndefined()
  })

  it('login to‘g‘ri parol bilan sessiya beradi; logoutdan keyin sessiya ishlamaydi', async () => {
    await signup(app, 'cycle@example.com')
    const login = await call(app, 'POST', '/auth/login', { payload: { email: 'cycle@example.com', password: 'Secret123' } })
    expect(login.statusCode).toBe(200)
    const cookie = sessionCookie(login)!
    expect((await call(app, 'GET', '/auth/me', { cookie })).statusCode).toBe(200)
    expect((await call(app, 'POST', '/auth/logout', { cookie })).statusCode).toBe(200)
    expect((await call(app, 'GET', '/auth/me', { cookie })).statusCode).toBe(401)
  })

  it('cookie’siz va soxta cookie bilan 401', async () => {
    expect((await call(app, 'GET', '/auth/me')).statusCode).toBe(401)
    expect((await call(app, 'GET', '/shop', { cookie: 'soxta-token' })).statusCode).toBe(401)
  })

  it('profilni yangilash', async () => {
    const { cookie } = await signup(app, 'profile@example.com')
    const response = await call(app, 'PATCH', '/auth/profile', { cookie, payload: { name: 'Yangi Ism', phone: '+998 91 000 00 00' } })
    expect(response.statusCode).toBe(200)
    expect(response.json().user.name).toBe('Yangi Ism')
  })

  it('parol almashtirilganda boshqa qurilmalar chiqarib yuboriladi', async () => {
    const { cookie: first } = await signup(app, 'pw@example.com')
    const login = await call(app, 'POST', '/auth/login', { payload: { email: 'pw@example.com', password: 'Secret123' } })
    const second = sessionCookie(login)!

    const wrong = await call(app, 'POST', '/auth/change-password', { cookie: first, payload: { current: 'Nope12345', next: 'NewSecret456' } })
    expect(wrong.statusCode).toBe(400)

    const changed = await call(app, 'POST', '/auth/change-password', { cookie: first, payload: { current: 'Secret123', next: 'NewSecret456' } })
    expect(changed.statusCode).toBe(200)
    expect((await call(app, 'GET', '/auth/me', { cookie: first })).statusCode).toBe(200)
    expect((await call(app, 'GET', '/auth/me', { cookie: second })).statusCode).toBe(401)
    expect((await call(app, 'POST', '/auth/login', { payload: { email: 'pw@example.com', password: 'Secret123' } })).statusCode).toBe(401)
    expect((await call(app, 'POST', '/auth/login', { payload: { email: 'pw@example.com', password: 'NewSecret456' } })).statusCode).toBe(200)
  })

  it('audit jurnaliga yozuv tushadi', async () => {
    await signup(app, 'audit@example.com')
    const rows = await pg.query<{ action: string }>(`select action from audit_log where action = 'shop.create'`)
    expect(rows.rows.length).toBeGreaterThan(0)
  })
})

describe('rollar va do‘konlararo ajratish', () => {
  it('egasi kassir hisobi ochadi; kassir faqat o‘z ruxsatlari doirasida ishlaydi', async () => {
    const { cookie: ownerCookie, body } = await signup(app, 'boss@example.com', 'Boss do‘koni')
    const shopId: string = body.current.shopId

    const created = await call(app, 'POST', '/members', {
      cookie: ownerCookie,
      payload: { name: 'Kassir Karim', phone: '+998 93 111 22 33', email: 'karim@example.com', password: 'Kassa12345', role: 'cashier' },
    })
    expect(created.statusCode).toBe(201)

    const login = await call(app, 'POST', '/auth/login', { payload: { email: 'karim@example.com', password: 'Kassa12345' } })
    expect(login.json().current).toEqual({ shopId, role: 'cashier' })
    const cashier = sessionCookie(login)!

    // Ko'ra oladi
    expect((await call(app, 'GET', '/shop', { cookie: cashier })).statusCode).toBe(200)
    // Sozlamani o'zgartira olmaydi, xodim ochib olmaydi, xodimlar ro'yxatini ko'rmaydi
    const patch = await call(app, 'PATCH', '/shop', { cookie: cashier, payload: { name: 'Hack', phone: '', address: '', defaultDebtDays: 7 } })
    expect(patch.statusCode).toBe(403)
    const member = await call(app, 'POST', '/members', {
      cookie: cashier,
      payload: { name: 'Yangi Xodim', phone: '+998 93 111 22 33', email: 'x@example.com', password: 'Kassa12345', role: 'owner' },
    })
    expect(member.statusCode).toBe(403)
    expect((await call(app, 'GET', '/members', { cookie: cashier })).statusCode).toBe(403)

    // Egasi esa o'zgartira oladi
    const ok = await call(app, 'PATCH', '/shop', { cookie: ownerCookie, payload: { name: 'Yangi nom', phone: '', address: 'Toshkent', defaultDebtDays: 7 } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().shop.name).toBe('Yangi nom')
    const members = await call(app, 'GET', '/members', { cookie: ownerCookie })
    expect(members.json().members.map((m: { role: string }) => m.role).sort()).toEqual(['cashier', 'owner'])
  })

  it('bir do‘kon boshqasining ma’lumotini ko‘ra olmaydi', async () => {
    const a = await signup(app, 'shop-a@example.com', 'A do‘kon')
    const b = await signup(app, 'shop-b@example.com', 'B do‘kon')
    const shopA: string = a.body.current.shopId
    const shopB: string = b.body.current.shopId

    const mine = await call(app, 'GET', '/shop', { cookie: a.cookie })
    expect(mine.json().shop.id).toBe(shopA)
    expect(mine.json().shop.name).toBe('A do‘kon')

    // Boshqa do'kon identifikatorini sarlavhada berib ko'rish — rad etiladi
    expect((await call(app, 'GET', '/shop', { cookie: a.cookie, shopId: shopB })).statusCode).toBe(403)
    expect((await call(app, 'PATCH', '/shop', { cookie: a.cookie, shopId: shopB, payload: { name: 'Hack', phone: '', address: '', defaultDebtDays: 7 } })).statusCode).toBe(403)

    // Xodimlar ro'yxatida faqat o'z do'koni
    const members = await call(app, 'GET', '/members', { cookie: a.cookie })
    expect(members.json().members.map((m: { email: string }) => m.email)).toEqual(['shop-a@example.com'])

    // B do'kon o'zgarmagan
    const other = await call(app, 'GET', '/shop', { cookie: b.cookie })
    expect(other.json().shop.name).toBe('B do‘kon')
  })
})

describe('himoya qatlamlari', () => {
  it('ruxsat etilmagan Origin dan kelgan o‘zgartiruvchi so‘rov rad etiladi (CSRF)', async () => {
    const { cookie } = await signup(app, 'csrf@example.com')
    const evil = await call(app, 'PATCH', '/auth/profile', {
      cookie,
      origin: 'https://evil.example',
      payload: { name: 'Hack Hack', phone: '+998 90 123 45 67' },
    })
    expect(evil.statusCode).toBe(403)
    expect(evil.json().error.code).toBe('bad_origin')
    const fine = await call(app, 'PATCH', '/auth/profile', { cookie, origin: ORIGIN, payload: { name: 'Normal Ism', phone: '+998 90 123 45 67' } })
    expect(fine.statusCode).toBe(200)
  })

  it('login urinishlari cheklanadi (rate limit)', async () => {
    const fresh = await createTestApp({ rateLimits: true })
    let last = 0
    for (let i = 0; i < 12; i += 1) {
      last = (await call(fresh.app, 'POST', '/auth/login', { payload: { email: 'x@example.com', password: 'Wrong1234' } })).statusCode
    }
    expect(last).toBe(429)
  })

  it('ichki xato tafsilotini oshkor qilmaydi', async () => {
    const response = await call(app, 'POST', '/auth/login', { payload: '{"email": ' })
    expect([400, 415]).toContain(response.statusCode)
    expect(response.body).not.toMatch(/stack|node_modules|at .*\(/)
  })
})
