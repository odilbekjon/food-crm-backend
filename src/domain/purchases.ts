import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from '../db/tenant.js'
import { products, purchaseItems, purchases, supplierPayments, suppliers, units } from '../db/schema.js'
import { assert, notFound } from '../errors.js'
import type { Actor } from './inventory.js'
import { addBatch, newBatchNo, nextNumber, pushMovement } from './stock.js'
import { dateWithCurrentTime, round3 } from './util.js'

const digits = (value: string) => value.replace(/\D/g, '')
const money = (label: string) => z.number({ error: `${label} kiritilmagan` }).int(`${label} butun son bo‘lishi kerak`).min(0, `${label} manfiy bo‘lmasligi kerak`).max(100_000_000_000)

/* ----------------------------- Yetkazib beruvchilar ----------------------------- */

export const supplierInput = z.object({
  name: z.string().trim().min(2, 'Yetkazib beruvchi nomi kamida 2 ta belgidan iborat bo‘lishi kerak').max(160),
  phone: z.string().trim().max(40).refine((value) => digits(value).length >= 9, 'Telefon raqami noto‘g‘ri'),
  address: z.string().trim().max(300).default(''),
  note: z.string().trim().max(1000).default(''),
})

async function assertSupplierNameFree(tx: Tx, shopId: string, name: string, selfId?: string) {
  const [same] = await tx
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(eq(suppliers.shopId, shopId), sql`lower(${suppliers.name}) = lower(${name})`, selfId ? ne(suppliers.id, selfId) : undefined))
  assert(!same, 'Bunday yetkazib beruvchi mavjud')
}

export async function createSupplier(tx: Tx, shopId: string, input: z.infer<typeof supplierInput>) {
  await assertSupplierNameFree(tx, shopId, input.name)
  const [supplier] = await tx.insert(suppliers).values({ ...input, shopId }).returning()
  return supplier!
}

export async function updateSupplier(tx: Tx, shopId: string, id: string, input: z.infer<typeof supplierInput>) {
  const [existing] = await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.shopId, shopId), eq(suppliers.id, id)))
  if (!existing) throw notFound('Yetkazib beruvchi')
  await assertSupplierNameFree(tx, shopId, input.name, id)
  const [supplier] = await tx.update(suppliers).set(input).where(eq(suppliers.id, id)).returning()
  return supplier!
}

export async function setSupplierStatus(tx: Tx, shopId: string, id: string, status: 'active' | 'archived') {
  const updated = await tx.update(suppliers).set({ status }).where(and(eq(suppliers.shopId, shopId), eq(suppliers.id, id))).returning({ id: suppliers.id })
  if (updated.length === 0) throw notFound('Yetkazib beruvchi')
}

/* ----------------------------- Xaridlar ----------------------------- */

export const purchaseInput = z.object({
  supplierId: z.uuid('Yetkazib beruvchini tanlang'),
  date: z.iso.date('Sana noto‘g‘ri'),
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        quantity: z.number().positive('Miqdor noldan katta bo‘lishi kerak').max(1_000_000_000).transform(round3),
        costPrice: money('Xarid narxi'),
        expiryDate: z.iso.date().nullable().default(null),
      }),
    )
    .min(1, 'Kamida bitta mahsulot qo‘shing')
    .max(500),
  /** Xarid paytida to'langan summa */
  paid: money('To‘langan summa').default(0),
  note: z.string().trim().max(500).default(''),
  /** true bo'lsa darhol tasdiqlanadi va skladga kirim qilinadi */
  confirm: z.boolean().default(false),
})

export const supplierPaymentInput = z.object({
  amount: z.number({ error: 'To‘lov summasi kiritilmagan' }).int('To‘lov summasi butun son bo‘lishi kerak').positive('To‘lov summasi noldan katta bo‘lishi kerak').max(100_000_000_000),
  note: z.string().trim().max(300).default(''),
})

export async function createPurchase(tx: Tx, actor: Actor, timezone: string, input: z.infer<typeof purchaseInput>) {
  const [supplier] = await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.shopId, actor.shopId), eq(suppliers.id, input.supplierId)))
  assert(supplier, 'Yetkazib beruvchini tanlang')

  const ids = input.items.map((item) => item.productId)
  const productRows = await tx.select().from(products).where(and(eq(products.shopId, actor.shopId), inArray(products.id, ids)))
  const byId = new Map(productRows.map((product) => [product.id, product]))
  const unitRows = await tx.select().from(units).where(eq(units.shopId, actor.shopId))
  const decimals = new Map(unitRows.map((unit) => [unit.id, unit.allowDecimal]))
  const seen = new Set<string>()
  for (const item of input.items) {
    const product = byId.get(item.productId)
    assert(product, 'Mahsulot topilmadi')
    assert(!seen.has(item.productId), `"${product.name}" ro‘yxatda takrorlangan`)
    seen.add(item.productId)
    assert(decimals.get(product.unit) || Number.isInteger(item.quantity), `"${product.name}" faqat butun miqdorda bo‘ladi`)
  }
  const total = input.items.reduce((sum, item) => sum + Math.round(item.quantity * item.costPrice), 0)
  assert(input.paid <= total, 'To‘langan summa jami summadan oshib ketdi')

  // Sana mantiqiy oraliqda bo'lsin (xato kiritishdan himoya): bir yildan eski yoki ertangi kundan keyingi emas.
  const date = dateWithCurrentTime(input.date, actor.now, timezone)
  assert(date.getTime() <= actor.now.getTime() + 36 * 3_600_000, 'Xarid sanasi kelajakda bo‘lishi mumkin emas')
  assert(date.getTime() >= actor.now.getTime() - 366 * 86_400_000, 'Xarid sanasi juda eski')

  const number = await nextNumber(tx, actor.shopId, 'purchase')
  const [purchase] = await tx
    .insert(purchases)
    .values({ shopId: actor.shopId, number, supplierId: input.supplierId, date, total, note: input.note })
    .returning()
  await tx.insert(purchaseItems).values(
    input.items.map((item) => ({
      shopId: actor.shopId,
      purchaseId: purchase!.id,
      productId: item.productId,
      quantity: item.quantity,
      costPrice: item.costPrice,
      expiryDate: item.expiryDate,
    })),
  )
  if (input.paid > 0) {
    await tx.insert(supplierPayments).values({ shopId: actor.shopId, purchaseId: purchase!.id, date, amount: input.paid, note: 'Xarid paytida' })
  }
  if (input.confirm) await confirmPurchase(tx, actor, purchase!.id)
  return purchase!.id
}

/** Tasdiqlash: mahsulotlar asosiy skladga kirim qilinadi, tannarx yangilanadi. */
export async function confirmPurchase(tx: Tx, actor: Actor, id: string) {
  const [purchase] = await tx.select().from(purchases).where(and(eq(purchases.shopId, actor.shopId), eq(purchases.id, id))).for('update')
  if (!purchase) throw notFound('Xarid')
  assert(purchase.status === 'draft', 'Faqat qoralama xaridni tasdiqlash mumkin')
  const items = await tx.select().from(purchaseItems).where(and(eq(purchaseItems.shopId, actor.shopId), eq(purchaseItems.purchaseId, id)))
  const batchNo = await newBatchNo(tx, actor.shopId, actor.today)
  for (const item of [...items].sort((a, b) => (a.productId < b.productId ? -1 : 1))) {
    await addBatch(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: 'warehouse',
      quantity: item.quantity,
      batchNo,
      expiryDate: item.expiryDate,
    })
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: 'warehouse',
      quantity: item.quantity,
      type: 'purchase',
      refId: purchase.id,
      refNumber: purchase.number,
    })
    await tx.update(products).set({ costPrice: item.costPrice }).where(eq(products.id, item.productId))
  }
  await tx.update(purchases).set({ status: 'confirmed' }).where(eq(purchases.id, id))
}

export async function cancelPurchase(tx: Tx, actor: Actor, id: string) {
  const [purchase] = await tx.select().from(purchases).where(and(eq(purchases.shopId, actor.shopId), eq(purchases.id, id))).for('update')
  if (!purchase) throw notFound('Xarid')
  assert(purchase.status === 'draft', 'Tasdiqlangan xaridni bekor qilib bo‘lmaydi — yetkazib beruvchiga qaytarish rasmiylashtiriladi')
  await tx.update(purchases).set({ status: 'cancelled' }).where(eq(purchases.id, id))
}

export async function paySupplier(tx: Tx, actor: Actor, purchaseId: string, input: z.infer<typeof supplierPaymentInput>) {
  const [purchase] = await tx.select().from(purchases).where(and(eq(purchases.shopId, actor.shopId), eq(purchases.id, purchaseId))).for('update')
  if (!purchase) throw notFound('Xarid')
  assert(purchase.status === 'confirmed', 'Faqat tasdiqlangan xarid uchun to‘lov kiritiladi')
  const [paid] = await tx
    .select({ total: sql<string>`coalesce(sum(${supplierPayments.amount}), 0)` })
    .from(supplierPayments)
    .where(and(eq(supplierPayments.shopId, actor.shopId), eq(supplierPayments.purchaseId, purchaseId)))
  assert(input.amount <= purchase.total - Number(paid?.total ?? 0), 'To‘lov summasi qolgan qarzdan oshib ketdi')
  await tx.insert(supplierPayments).values({ shopId: actor.shopId, purchaseId, date: actor.now, amount: input.amount, note: input.note })
}
