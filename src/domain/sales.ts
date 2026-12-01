import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from '../db/tenant.js'
import { customerNotes, customers, debts, payments, products, saleItems, sales, shops, units } from '../db/schema.js'
import { assert, notFound } from '../errors.js'
import type { Actor } from './inventory.js'
import { nextNumber, pushMovement, restoreAllocations, takeStock } from './stock.js'
import { addDaysISO, round3 } from './util.js'

const money = (label: string) => z.number({ error: `${label} kiritilmagan` }).int(`${label} butun son bo‘lishi kerak`).min(0, `${label} manfiy bo‘lmasligi kerak`).max(100_000_000_000)

/* ----------------------------- Mijozlar ----------------------------- */

export const customerInput = z.object({
  name: z.string().trim().min(2, 'Ism kamida 2 ta belgidan iborat bo‘lishi kerak').max(120),
  phone: z.string().trim().max(40).refine((value) => value.replace(/\D/g, '').length >= 9, 'Telefon raqami noto‘g‘ri'),
  address: z.string().trim().max(300).default(''),
  note: z.string().trim().max(1000).default(''),
})

/** Telefon (faqat raqamlar bo'yicha) do'kon ichida takrorlanmasligi kerak. */
async function assertPhoneFree(tx: Tx, shopId: string, phone: string, selfId?: string) {
  const [same] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.shopId, shopId), sql`regexp_replace(${customers.phone}, '[^0-9]', '', 'g') = ${phone.replace(/\D/g, '')}`, selfId ? ne(customers.id, selfId) : undefined))
  assert(!same, 'Bu telefon raqamli mijoz allaqachon mavjud')
}

export async function createCustomer(tx: Tx, shopId: string, now: Date, input: z.infer<typeof customerInput>) {
  await assertPhoneFree(tx, shopId, input.phone)
  const [customer] = await tx.insert(customers).values({ ...input, shopId, createdAt: now }).returning()
  return customer!
}

export async function updateCustomer(tx: Tx, shopId: string, id: string, input: z.infer<typeof customerInput>) {
  await assertPhoneFree(tx, shopId, input.phone, id)
  const [customer] = await tx.update(customers).set(input).where(and(eq(customers.shopId, shopId), eq(customers.id, id))).returning()
  if (!customer) throw notFound('Mijoz')
  return customer
}

export async function setCustomerStatus(tx: Tx, shopId: string, id: string, status: 'active' | 'archived') {
  if (status === 'archived') {
    const [open] = await tx
      .select({ id: debts.id })
      .from(debts)
      .where(and(eq(debts.shopId, shopId), eq(debts.customerId, id), eq(debts.state, 'active'), sql`${debts.paid} < ${debts.amount}`))
      .limit(1)
    assert(!open, 'Qarzi bor mijozni arxivlab bo‘lmaydi')
  }
  const updated = await tx.update(customers).set({ status }).where(and(eq(customers.shopId, shopId), eq(customers.id, id))).returning({ id: customers.id })
  if (updated.length === 0) throw notFound('Mijoz')
}

export async function addCustomerNote(tx: Tx, shopId: string, now: Date, id: string, text: string) {
  const [customer] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.shopId, shopId), eq(customers.id, id)))
  if (!customer) throw notFound('Mijoz')
  assert(text.trim().length > 0, 'Izoh matnini kiriting')
  await tx.insert(customerNotes).values({ shopId, customerId: id, date: now, text: text.trim().slice(0, 1000) })
}

/* ----------------------------- Savdo ----------------------------- */

export const saleInput = z.object({
  customerId: z.uuid().nullable(),
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        quantity: z.number().positive('Miqdor noldan katta bo‘lishi kerak').max(1_000_000).transform(round3),
        unitPrice: money('Narx'),
      }),
    )
    .min(1, 'Savat bo‘sh — kamida bitta mahsulot qo‘shing')
    .max(300),
  /** Butun savat bo'yicha chegirma (so'm) */
  discount: money('Chegirma'),
  paidCash: money('Naqd to‘lov'),
  paidCard: money('Karta to‘lovi'),
  /** Nasiya muddati (mijoz tanlangan va qarz qolgan bo'lsa) */
  dueDate: z.iso.date().nullable().default(null),
  note: z.string().trim().max(500).default(''),
})

export const cancelSaleInput = z.object({
  kind: z.enum(['cancelled', 'returned']),
  reason: z.string().trim().min(3, 'Sababni kiriting (kamida 3 ta belgi)').max(500),
})

/**
 * Savdoni tasdiqlaydi (bitta tranzaksiyada):
 *  - qoldiq "savdo do'koni"dan FEFO bo'yicha kamayadi (partiya qatorlari qulflanadi);
 *  - naqd/karta to'lovlari tushum sifatida yoziladi;
 *  - to'lanmagan qism mijoz nasiyasiga (qarzga) aylanadi.
 * Kassir, narx, tannarx va summalar SERVERDA aniqlanadi/qayta hisoblanadi.
 */
export async function createSale(tx: Tx, actor: Actor, input: z.infer<typeof saleInput>) {
  assert(actor.employeeId, 'Hisobingiz xodim sifatida biriktirilmagan — savdo qilib bo‘lmaydi');
  if (input.customerId) {
    const [customer] = await tx.select().from(customers).where(and(eq(customers.shopId, actor.shopId), eq(customers.id, input.customerId)))
    assert(customer, 'Mijoz topilmadi')
    assert(customer.status === 'active', 'Arxivlangan mijozga savdo qilib bo‘lmaydi')
  }

  const ids = input.items.map((item) => item.productId)
  assert(new Set(ids).size === ids.length, 'Bir mahsulot savatda ikki marta takrorlangan')
  const productRows = await tx.select().from(products).where(and(eq(products.shopId, actor.shopId), inArray(products.id, ids)))
  const byId = new Map(productRows.map((product) => [product.id, product]))
  const unitRows = await tx.select().from(units).where(eq(units.shopId, actor.shopId))
  const decimals = new Map(unitRows.map((unit) => [unit.id, unit.allowDecimal]))

  const lines = input.items.map((line) => {
    const product = byId.get(line.productId)
    assert(product, 'Mahsulot topilmadi')
    assert(product.status === 'active', `"${product.name}" arxivlangan`)
    assert(decimals.get(product.unit) || Number.isInteger(line.quantity), `"${product.name}" faqat butun miqdorda sotiladi`)
    return { line, product, total: Math.round(line.quantity * line.unitPrice) }
  })

  const subtotal = lines.reduce((sum, item) => sum + item.total, 0)
  assert(input.discount <= subtotal, 'Chegirma jami summadan oshib ketdi')
  const total = subtotal - input.discount
  const paid = input.paidCash + input.paidCard
  assert(paid <= total, 'To‘langan summa jami summadan oshib ketdi')
  const debtAmount = total - paid
  if (debtAmount > 0) assert(input.customerId, 'Nasiya yoki qisman to‘lov uchun mijozni tanlang')

  const number = await nextNumber(tx, actor.shopId, 'sale')
  const [sale] = await tx
    .insert(sales)
    .values({
      shopId: actor.shopId,
      number,
      date: actor.now,
      customerId: input.customerId,
      cashierId: actor.employeeId,
      subtotal,
      discount: input.discount,
      total,
      paidCash: input.paidCash,
      paidCard: input.paidCard,
      debtAmount,
      note: input.note,
    })
    .returning()

  // Mahsulotlar id bo'yicha tartiblab qulflanadi (parallel savdolar bir-birini kutib qolmasligi uchun).
  const ordered = [...lines].sort((a, b) => (a.product.id < b.product.id ? -1 : 1))
  const allocationsById = new Map<string, Awaited<ReturnType<typeof takeStock>>>()
  for (const { line, product } of ordered) {
    const allocations = await takeStock(tx, actor.shopId, product.id, 'store', line.quantity, actor.today)
    allocationsById.set(product.id, allocations)
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: product.id,
      location: 'store',
      quantity: -line.quantity,
      type: 'sale',
      refId: sale!.id,
      refNumber: number,
    })
  }
  await tx.insert(saleItems).values(
    lines.map(({ line, product, total: lineTotal }) => ({
      shopId: actor.shopId,
      saleId: sale!.id,
      productId: product.id,
      name: product.name,
      unit: product.unit,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      costPrice: product.costPrice,
      total: lineTotal,
      allocations: allocationsById.get(product.id) ?? [],
    })),
  )

  const paymentRows = (['cash', 'card'] as const)
    .map((method) => ({ method, amount: method === 'cash' ? input.paidCash : input.paidCard }))
    .filter((payment) => payment.amount > 0)
    .map((payment) => ({
      shopId: actor.shopId,
      date: actor.now,
      customerId: input.customerId,
      saleId: sale!.id,
      kind: 'sale' as const,
      method: payment.method,
      amount: payment.amount,
    }))
  if (paymentRows.length > 0) await tx.insert(payments).values(paymentRows)

  if (debtAmount > 0 && input.customerId) {
    const [shop] = await tx.select({ days: shops.defaultDebtDays }).from(shops).where(eq(shops.id, actor.shopId))
    await tx.insert(debts).values({
      shopId: actor.shopId,
      customerId: input.customerId,
      saleId: sale!.id,
      saleNumber: number,
      date: actor.now,
      dueDate: input.dueDate ?? addDaysISO(actor.today, shop?.days ?? 14),
      amount: debtAmount,
    })
  }
  return sale!.id
}

/**
 * Savdoni bekor qilish yoki qaytarish: qoldiq "savdo do'koni"ga tiklanadi, ochiq qarz bekor
 * qilinadi, savdo tushum/foyda hisobotlaridan chiqib ketadi.
 */
export async function cancelSale(tx: Tx, actor: Actor, saleId: string, input: z.infer<typeof cancelSaleInput>) {
  const [sale] = await tx.select().from(sales).where(and(eq(sales.shopId, actor.shopId), eq(sales.id, saleId))).for('update')
  if (!sale) throw notFound('Savdo')
  assert(sale.status === 'completed', 'Bu savdo allaqachon bekor qilingan yoki qaytarilgan')
  const items = await tx.select().from(saleItems).where(and(eq(saleItems.shopId, actor.shopId), eq(saleItems.saleId, saleId)))
  for (const item of items) {
    await restoreAllocations(tx, actor.shopId, actor.now, item.productId, 'store', item.allocations)
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: 'store',
      quantity: item.quantity,
      type: 'sale_return',
      refId: sale.id,
      refNumber: sale.number,
      note: input.reason,
    })
  }
  await tx.update(debts).set({ state: 'cancelled' }).where(and(eq(debts.shopId, actor.shopId), eq(debts.saleId, saleId)))
  await tx.update(sales).set({ status: input.kind, cancelledAt: actor.now, cancelReason: input.reason }).where(eq(sales.id, saleId))
}

/* ----------------------------- Nasiya to'lovlari ----------------------------- */

export const debtPaymentInput = z.object({
  amount: z.number({ error: 'To‘lov summasi kiritilmagan' }).int('To‘lov summasi butun son bo‘lishi kerak').positive('To‘lov summasi noldan katta bo‘lishi kerak').max(100_000_000_000),
  method: z.enum(['cash', 'card']),
  note: z.string().trim().max(300).default(''),
})

async function applyPayment(tx: Tx, actor: Actor, debt: typeof debts.$inferSelect, amount: number, method: 'cash' | 'card', note: string) {
  await tx.update(debts).set({ paid: sql`${debts.paid} + ${amount}` }).where(eq(debts.id, debt.id))
  await tx.insert(payments).values({
    shopId: actor.shopId,
    date: actor.now,
    customerId: debt.customerId,
    saleId: debt.saleId,
    debtId: debt.id,
    kind: 'debt_payment',
    method,
    amount,
    note,
  })
}

/** Bitta qarz bo'yicha qisman yoki to'liq to'lov. */
export async function payDebt(tx: Tx, actor: Actor, debtId: string, input: z.infer<typeof debtPaymentInput>) {
  const [debt] = await tx.select().from(debts).where(and(eq(debts.shopId, actor.shopId), eq(debts.id, debtId))).for('update')
  if (!debt) throw notFound('Qarz')
  assert(debt.state === 'active', 'Bekor qilingan savdo qarzini to‘lab bo‘lmaydi')
  const remaining = debt.amount - debt.paid
  assert(remaining > 0, 'Bu qarz allaqachon to‘langan')
  assert(input.amount <= remaining, 'To‘lov summasi qolgan qarzdan oshib ketdi')
  await applyPayment(tx, actor, debt, input.amount, input.method, input.note)
}

/** Mijozning umumiy to'lovini eng eski qarzlardan boshlab taqsimlaydi. */
export async function payCustomerDebts(tx: Tx, actor: Actor, customerId: string, input: z.infer<typeof debtPaymentInput>) {
  const [customer] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.shopId, actor.shopId), eq(customers.id, customerId)))
  if (!customer) throw notFound('Mijoz')
  const open = await tx
    .select()
    .from(debts)
    .where(and(eq(debts.shopId, actor.shopId), eq(debts.customerId, customerId), eq(debts.state, 'active'), sql`${debts.paid} < ${debts.amount}`))
    .orderBy(asc(debts.date), asc(debts.saleNumber), asc(debts.id))
    .for('update')
  const totalRemaining = open.reduce((sum, debt) => sum + (debt.amount - debt.paid), 0)
  assert(totalRemaining > 0, 'Mijozning qarzi yo‘q')
  assert(input.amount <= totalRemaining, 'To‘lov summasi jami qarzdan oshib ketdi')
  let left = input.amount
  for (const debt of open) {
    if (left <= 0) break
    const part = Math.min(left, debt.amount - debt.paid)
    await applyPayment(tx, actor, debt, part, input.method, input.note)
    left -= part
  }
}
