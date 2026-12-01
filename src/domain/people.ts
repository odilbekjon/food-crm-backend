import { and, count, eq, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from '../db/tenant.js'
import { employees, expenses, memberships, paymentMethods, payrollRecords, products, sessions, shops, units, users } from '../db/schema.js'
import { emailSchema, newPasswordSchema } from '../auth/schemas.js'
import { assert, notFound } from '../errors.js'
import type { Actor } from './inventory.js'

const digits = (value: string) => value.replace(/\D/g, '')
const money = (label: string) => z.number({ error: `${label} kiritilmagan` }).int(`${label} butun son bo‘lishi kerak`).min(0, `${label} manfiy bo‘lmasligi kerak`).max(100_000_000_000)
const phone = z.string().trim().max(40).refine((value) => digits(value).length >= 9, 'Telefon raqami noto‘g‘ri')

/* ----------------------------- Xarajatlar ----------------------------- */

export const expenseInput = z.object({
  date: z.iso.date('Sana noto‘g‘ri'),
  category: z.enum(['rent', 'utilities', 'transport', 'repair', 'other']),
  amount: z.number({ error: 'Xarajat summasi kiritilmagan' }).int('Summa butun son bo‘lishi kerak').positive('Xarajat summasi noldan katta bo‘lishi kerak').max(100_000_000_000),
  note: z.string().trim().max(500).default(''),
  /** Mas'ul xodim */
  employeeId: z.uuid('Mas’ul xodimni tanlang'),
})

async function requireEmployee(tx: Tx, shopId: string, id: string) {
  const [employee] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.shopId, shopId), eq(employees.id, id)))
  assert(employee, 'Mas’ul xodimni tanlang')
}

export async function createExpense(tx: Tx, shopId: string, input: z.infer<typeof expenseInput>) {
  await requireEmployee(tx, shopId, input.employeeId)
  const [expense] = await tx.insert(expenses).values({ ...input, shopId }).returning()
  return expense!
}

export async function updateExpense(tx: Tx, shopId: string, id: string, input: z.infer<typeof expenseInput>) {
  await requireEmployee(tx, shopId, input.employeeId)
  const [expense] = await tx.update(expenses).set(input).where(and(eq(expenses.shopId, shopId), eq(expenses.id, id))).returning()
  if (!expense) throw notFound('Xarajat')
  return expense
}

/** O'chirilgan xarajat nusxasi qaytariladi — audit jurnaliga yoziladi (moliyaviy yozuv izsiz yo'qolmasin). */
export async function deleteExpense(tx: Tx, shopId: string, id: string) {
  const [expense] = await tx.delete(expenses).where(and(eq(expenses.shopId, shopId), eq(expenses.id, id))).returning()
  if (!expense) throw notFound('Xarajat')
  return expense
}

/* ----------------------------- Xodimlar ----------------------------- */

export const employeeInput = z.object({
  name: z.string().trim().min(2, 'Xodim ismi kamida 2 ta belgidan iborat bo‘lishi kerak').max(120),
  phone,
  position: z.string().trim().min(2, 'Lavozimni kiriting').max(80),
  /** Ma'lumot uchun; kirish huquqi `memberships.role` bilan belgilanadi */
  role: z.enum(['owner', 'manager', 'cashier', 'storekeeper', 'accountant']),
  hireDate: z.iso.date('Sana noto‘g‘ri'),
  salaryType: z.enum(['monthly', 'daily', 'percent']),
  salary: money('Oylik'),
  status: z.enum(['active', 'inactive']),
})

export async function createEmployee(tx: Tx, shopId: string, input: z.infer<typeof employeeInput>) {
  const { status, ...rest } = input
  const [employee] = await tx.insert(employees).values({ ...rest, shopId, active: status === 'active' }).returning()
  return employee!
}

export async function updateEmployee(tx: Tx, shopId: string, currentEmployeeId: string | null, id: string, input: z.infer<typeof employeeInput>) {
  const [existing] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.shopId, shopId), eq(employees.id, id)))
  if (!existing) throw notFound('Xodim')
  // O'zining kirish huquqini o'chirib qo'ygan egasi tizimdan chiqib qolmasligi uchun
  assert(!(input.status === 'inactive' && id === currentEmployeeId), 'O‘zingizni nofaol qilib bo‘lmaydi')

  // Loginli xodimning roli o'zgarsa, kirish huquqi (a'zolik roli) ham shunga mos o'zgaradi.
  const [membership] = await tx.select().from(memberships).where(and(eq(memberships.shopId, shopId), eq(memberships.employeeId, id)))
  if (membership && membership.role !== input.role) {
    assert(id !== currentEmployeeId, 'O‘z rolingizni o‘zgartirib bo‘lmaydi')
    if (membership.role === 'owner') {
      const [owners] = await tx.select({ n: count() }).from(memberships).where(and(eq(memberships.shopId, shopId), eq(memberships.role, 'owner')))
      assert((owners?.n ?? 0) > 1, 'Do‘konda kamida bitta egasi qolishi kerak')
    }
    await tx.update(memberships).set({ role: input.role }).where(and(eq(memberships.shopId, shopId), eq(memberships.userId, membership.userId)))
  }

  const { status, ...rest } = input
  const [employee] = await tx.update(employees).set({ ...rest, active: status === 'active' }).where(eq(employees.id, id)).returning()
  return employee!
}

/* ----------------------------- Xodim logini (tizimga kirish huquqi) ----------------------------- */

export const employeeLoginInput = z.object({ email: emailSchema, password: newPasswordSchema })
export const employeePasswordInput = z.object({ password: newPasswordSchema })

async function membershipOf(tx: Tx, shopId: string, employeeId: string) {
  const [row] = await tx.select().from(memberships).where(and(eq(memberships.shopId, shopId), eq(memberships.employeeId, employeeId)))
  return row
}

/** Xodimga email va parol bilan kirish huquqi beradi; huquq xodimning roli bo'yicha belgilanadi. */
export async function createEmployeeLogin(tx: Tx, shopId: string, employeeId: string, email: string, passwordHash: string) {
  const [employee] = await tx.select().from(employees).where(and(eq(employees.shopId, shopId), eq(employees.id, employeeId)))
  if (!employee) throw notFound('Xodim')
  assert(employee.active, 'Nofaol xodimga login ochib bo‘lmaydi')
  assert(!(await membershipOf(tx, shopId, employeeId)), 'Bu xodimga login allaqachon ochilgan')
  const [user] = await tx.insert(users).values({ email, passwordHash, name: employee.name, phone: employee.phone }).returning({ id: users.id })
  await tx.insert(memberships).values({ shopId, userId: user!.id, role: employee.role, employeeId })
  return { id: user!.id }
}

/** Egasi xodim parolini yangilaydi; xodimning barcha sessiyalari yopiladi. */
export async function resetEmployeePassword(tx: Tx, actor: Actor, employeeId: string, passwordHash: string) {
  assert(employeeId !== actor.employeeId, 'O‘z parolingizni Profil bo‘limida o‘zgartiring')
  const membership = await membershipOf(tx, actor.shopId, employeeId)
  assert(membership, 'Bu xodimda login yo‘q')
  await tx.update(users).set({ passwordHash }).where(eq(users.id, membership.userId))
  await tx.delete(sessions).where(eq(sessions.userId, membership.userId))
  return { id: membership.userId }
}

/** Kirish huquqini olib tashlaydi (xodim yozuvi va tarixi saqlanadi). Boshqa do'konga a'zo bo'lmasa, hisob ham o'chiriladi. */
export async function revokeEmployeeLogin(tx: Tx, actor: Actor, employeeId: string) {
  assert(employeeId !== actor.employeeId, 'O‘z loginingizni o‘chirib bo‘lmaydi')
  const membership = await membershipOf(tx, actor.shopId, employeeId)
  assert(membership, 'Bu xodimda login yo‘q')
  if (membership.role === 'owner') {
    const [owners] = await tx.select({ n: count() }).from(memberships).where(and(eq(memberships.shopId, actor.shopId), eq(memberships.role, 'owner')))
    assert((owners?.n ?? 0) > 1, 'Do‘konda kamida bitta egasi qolishi kerak')
  }
  await tx.delete(memberships).where(and(eq(memberships.shopId, actor.shopId), eq(memberships.userId, membership.userId)))
  // Boshqa do'konlardagi a'zoligini ko'rish uchun foydalanuvchi kontekstini ochamiz (RLS).
  await tx.execute(sql.raw(`SET LOCAL app.user_id = '${membership.userId}'`))
  const [others] = await tx.select({ n: count() }).from(memberships).where(eq(memberships.userId, membership.userId))
  if ((others?.n ?? 0) === 0) await tx.delete(users).where(eq(users.id, membership.userId))
  else await tx.delete(sessions).where(eq(sessions.userId, membership.userId))
  return { id: membership.userId }
}

/* ----------------------------- Oylik ----------------------------- */

type Payroll = typeof payrollRecords.$inferSelect

/** Hisoblangan oylik: belgilangan oylik + bonus − ushlab qolish. */
const accrued = (r: Pick<Payroll, 'baseSalary' | 'bonus' | 'deduction'>) => Math.max(0, r.baseSalary + r.bonus - r.deduction)
/** Avans ayirilgandan keyin to'lanishi kerak bo'lgan summa. */
const payable = (r: Pick<Payroll, 'baseSalary' | 'bonus' | 'deduction' | 'advance'>) => Math.max(0, accrued(r) - r.advance)

export const generatePayrollInput = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Davr noto‘g‘ri') })

export const payrollUpdateInput = z.object({
  baseSalary: money('Belgilangan oylik'),
  bonus: money('Bonus'),
  deduction: money('Ushlanma'),
  advance: money('Avans'),
  note: z.string().trim().max(500).default(''),
})

export const payrollPaymentInput = z.object({
  amount: z.number({ error: 'To‘lov summasi kiritilmagan' }).int('To‘lov summasi butun son bo‘lishi kerak').positive('To‘lov summasi noldan katta bo‘lishi kerak').max(100_000_000_000),
})

/** Berilgan davr uchun faol xodimlarga qoralama hisob-kitob yaratadi; mavjudlariga tegmaydi. */
export async function generatePayroll(tx: Tx, shopId: string, period: string): Promise<number> {
  const active = await tx.select().from(employees).where(and(eq(employees.shopId, shopId), eq(employees.active, true)))
  if (active.length === 0) return 0
  const created = await tx
    .insert(payrollRecords)
    .values(active.map((employee) => ({ shopId, employeeId: employee.id, period, baseSalary: employee.salary })))
    .onConflictDoNothing({ target: [payrollRecords.shopId, payrollRecords.employeeId, payrollRecords.period] })
    .returning({ id: payrollRecords.id })
  return created.length
}

async function lockPayroll(tx: Tx, shopId: string, id: string) {
  const [record] = await tx.select().from(payrollRecords).where(and(eq(payrollRecords.shopId, shopId), eq(payrollRecords.id, id))).for('update')
  if (!record) throw notFound('Hisob-kitob')
  return record
}

export async function updatePayroll(tx: Tx, shopId: string, id: string, input: z.infer<typeof payrollUpdateInput>) {
  const record = await lockPayroll(tx, shopId, id)
  assert(record.status === 'draft', 'Tasdiqlangan hisob-kitobni o‘zgartirib bo‘lmaydi')
  assert(input.advance <= accrued(input), 'Avans hisoblangan oylikdan oshib ketdi')
  const [updated] = await tx.update(payrollRecords).set(input).where(eq(payrollRecords.id, id)).returning()
  return updated!
}

export async function approvePayroll(tx: Tx, actor: Actor, id: string) {
  const record = await lockPayroll(tx, actor.shopId, id)
  assert(record.status === 'draft', 'Hisob-kitob allaqachon tasdiqlangan')
  const settled = payable(record) === 0
  await tx
    .update(payrollRecords)
    .set({ status: settled ? 'paid' : 'approved', approvedAt: actor.now, paidAt: settled ? actor.now : null })
    .where(eq(payrollRecords.id, id))
}

export async function payPayroll(tx: Tx, actor: Actor, id: string, input: z.infer<typeof payrollPaymentInput>) {
  const record = await lockPayroll(tx, actor.shopId, id)
  assert(record.status === 'approved', 'Avval hisob-kitobni tasdiqlang')
  const remaining = Math.max(0, payable(record) - record.paid)
  assert(input.amount <= remaining, 'To‘lov summasi qolgan summadan oshib ketdi')
  const paid = record.paid + input.amount
  const done = paid >= payable(record)
  await tx
    .update(payrollRecords)
    .set({ paid, ...(done ? { status: 'paid' as const, paidAt: actor.now } : {}) })
    .where(eq(payrollRecords.id, id))
}

/* ----------------------------- Sozlamalar ----------------------------- */

export const settingsInput = z
  .object({
    storeName: z.string().trim().min(2, 'Do‘kon nomini kiriting').max(120),
    storePhone: z.string().trim().max(40),
    storeAddress: z.string().trim().max(300),
    defaultDebtDays: z.number().int('Butun son kiriting').min(1, 'Kamida 1 kun').max(365, 'Ko‘pi bilan 365 kun'),
    units: z
      .array(
        z.object({
          id: z.string().trim().toLowerCase().regex(/^[a-z0-9_'-]{1,12}$/, 'Birlik kodi: faqat lotin harflari, raqam, 1–12 ta belgi'),
          name: z.string().trim().min(2, 'Birlik nomini kiriting').max(60),
          allowDecimal: z.boolean(),
        }),
      )
      .min(1, 'Kamida bitta o‘lchov birligi bo‘lishi kerak')
      .max(50),
    paymentMethods: z
      .array(z.object({ id: z.enum(['cash', 'card', 'credit']), name: z.string().trim().min(2).max(40), enabled: z.boolean() }))
      .min(1)
      .max(3),
  })
  .partial()

export async function updateSettings(tx: Tx, shopId: string, patch: z.infer<typeof settingsInput>) {
  const shopPatch: Partial<typeof shops.$inferInsert> = {}
  if (patch.storeName !== undefined) shopPatch.name = patch.storeName
  if (patch.storePhone !== undefined) shopPatch.phone = patch.storePhone
  if (patch.storeAddress !== undefined) shopPatch.address = patch.storeAddress
  if (patch.defaultDebtDays !== undefined) shopPatch.defaultDebtDays = patch.defaultDebtDays
  if (Object.keys(shopPatch).length > 0) await tx.update(shops).set(shopPatch).where(eq(shops.id, shopId))

  if (patch.units) {
    const ids = patch.units.map((unit) => unit.id)
    assert(new Set(ids).size === ids.length, 'Birlik kodlari takrorlangan')
    const used = await tx
      .select({ unit: products.unit })
      .from(products)
      .where(and(eq(products.shopId, shopId), notInArray(products.unit, ids)))
      .limit(1)
    assert(used.length === 0, `"${used[0]?.unit}" birligi mahsulotlarda ishlatilmoqda, o‘chirib bo‘lmaydi`)
    for (const unit of patch.units) {
      await tx
        .insert(units)
        .values({ ...unit, shopId })
        .onConflictDoUpdate({ target: [units.shopId, units.id], set: { name: unit.name, allowDecimal: unit.allowDecimal } })
    }
    await tx.delete(units).where(and(eq(units.shopId, shopId), notInArray(units.id, ids)))
  }

  if (patch.paymentMethods) {
    const cash = patch.paymentMethods.find((method) => method.id === 'cash')
    assert(!cash || cash.enabled, 'Naqd to‘lovni o‘chirib bo‘lmaydi')
    for (const method of patch.paymentMethods) {
      await tx.update(paymentMethods).set({ name: method.name, enabled: method.enabled }).where(and(eq(paymentMethods.shopId, shopId), eq(paymentMethods.id, method.id)))
    }
  }
}
