import { and, asc, eq, gt, inArray, isNull, or, gte, sql } from 'drizzle-orm'
import type { Tx } from '../db/tenant.js'
import { counters, products, stockBatches, stockMovements, type AllocationJson } from '../db/schema.js'
import { DomainError, assert } from '../errors.js'
import { round3 } from './util.js'

export type Location = 'warehouse' | 'store'

export const LOCATION_LABELS: Record<Location, string> = {
  warehouse: 'Asosiy sklad',
  store: 'Savdo do‘koni',
}

/** Do'kon doirasidagi ketma-ket raqam: CH-000123, OT-00012 ... (bitta qatorda atomik oshiriladi). */
const NUMBER_FORMATS = {
  sale: { prefix: 'CH-', pad: 6 },
  transfer: { prefix: 'OT-', pad: 5 },
  purchase: { prefix: 'XR-', pad: 5 },
  doc: { prefix: 'SK-', pad: 5 },
  batch: { prefix: 'P-', pad: 5 },
} as const
export type NumberKind = keyof typeof NUMBER_FORMATS

export async function nextNumber(tx: Tx, shopId: string, kind: NumberKind): Promise<string> {
  const [row] = await tx
    .insert(counters)
    .values({ shopId, name: `no_${kind}`, value: 1 })
    .onConflictDoUpdate({ target: [counters.shopId, counters.name], set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value })
  const { prefix, pad } = NUMBER_FORMATS[kind]
  return `${prefix}${String(row!.value).padStart(pad, '0')}`
}

/** Yangi partiya raqami: P-00012/261024 */
export async function newBatchNo(tx: Tx, shopId: string, today: string): Promise<string> {
  return `${await nextNumber(tx, shopId, 'batch')}/${today.slice(2).replace(/-/g, '')}`
}

export interface MovementInput {
  productId: string
  location: Location
  quantity: number
  type: (typeof stockMovements.$inferInsert)['type']
  refId: string
  refNumber: string
  note?: string
}

export async function pushMovement(tx: Tx, shopId: string, now: Date, input: MovementInput): Promise<void> {
  await tx.insert(stockMovements).values({
    shopId,
    date: now,
    productId: input.productId,
    location: input.location,
    quantity: round3(input.quantity),
    type: input.type,
    refId: input.refId,
    refNumber: input.refNumber,
    note: input.note ?? '',
  })
}

/** Joyga partiya qo'shadi; bir xil partiya va muddat bo'lsa, mavjud partiyaga qo'shiladi. */
export async function addBatch(
  tx: Tx,
  shopId: string,
  now: Date,
  params: { productId: string; location: Location; quantity: number; batchNo: string; expiryDate: string | null },
): Promise<void> {
  assert(params.quantity > 0, 'Miqdor noldan katta bo‘lishi kerak')
  await tx
    .insert(stockBatches)
    .values({
      shopId,
      productId: params.productId,
      location: params.location,
      batchNo: params.batchNo,
      quantity: round3(params.quantity),
      expiryDate: params.expiryDate,
      receivedAt: now,
    })
    .onConflictDoUpdate({
      target: [stockBatches.shopId, stockBatches.productId, stockBatches.location, stockBatches.batchNo, stockBatches.expiryDate],
      set: { quantity: sql`${stockBatches.quantity} + ${round3(params.quantity)}` },
    })
}

/** Joydagi jismoniy qoldiq (muddati o'tganlar bilan) yoki, `sellableOn` berilsa, yaroqlisi. */
export async function stockOf(tx: Tx, shopId: string, productId: string, location: Location, sellableOn?: string): Promise<number> {
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${stockBatches.quantity}), 0)` })
    .from(stockBatches)
    .where(
      and(
        eq(stockBatches.shopId, shopId),
        eq(stockBatches.productId, productId),
        eq(stockBatches.location, location),
        sellableOn ? or(isNull(stockBatches.expiryDate), gte(stockBatches.expiryDate, sellableOn)) : undefined,
      ),
    )
  return round3(Number(row?.total ?? 0))
}

/**
 * Qoldiqni FEFO/FIFO tartibida kamaytiradi: avval muddati yaqin, keyin muddatsiz (eskisi birinchi).
 * Partiya qatorlari `FOR UPDATE` bilan qulflanadi: parallel savdolar bir xil qoldiqni ikki marta sota olmaydi.
 * Yetarli bo'lmasa — xato, tranzaksiya bekor qilinadi.
 */
export async function takeStock(
  tx: Tx,
  shopId: string,
  productId: string,
  location: Location,
  quantity: number,
  /** Berilsa, shu sanada muddati o'tgan partiyalar olinmaydi (savdo, o'tkazma uchun) */
  sellableOn?: string,
): Promise<AllocationJson> {
  assert(quantity > 0, 'Miqdor noldan katta bo‘lishi kerak')
  const batches = await tx
    .select()
    .from(stockBatches)
    .where(
      and(
        eq(stockBatches.shopId, shopId),
        eq(stockBatches.productId, productId),
        eq(stockBatches.location, location),
        gt(stockBatches.quantity, 0),
        sellableOn ? or(isNull(stockBatches.expiryDate), gte(stockBatches.expiryDate, sellableOn)) : undefined,
      ),
    )
    .orderBy(sql`${stockBatches.expiryDate} asc nulls last`, asc(stockBatches.receivedAt), asc(stockBatches.id))
    .for('update')

  const available = round3(batches.reduce((sum, batch) => sum + batch.quantity, 0))
  if (available + 1e-9 < quantity) {
    const [product] = await tx.select({ name: products.name }).from(products).where(eq(products.id, productId))
    throw new DomainError(
      `"${product?.name ?? 'Mahsulot'}" yetarli emas: ${LOCATION_LABELS[location]}da ${sellableOn ? 'yaroqli ' : ''}${available} mavjud, ${quantity} kerak`,
    )
  }

  const allocations: AllocationJson = []
  const emptied: string[] = []
  let remaining = round3(quantity)
  for (const batch of batches) {
    if (remaining <= 0) break
    const take = round3(Math.min(batch.quantity, remaining))
    const left = round3(batch.quantity - take)
    remaining = round3(remaining - take)
    allocations.push({ batchNo: batch.batchNo, expiryDate: batch.expiryDate, quantity: take })
    if (left <= 0) emptied.push(batch.id)
    else await tx.update(stockBatches).set({ quantity: left }).where(eq(stockBatches.id, batch.id))
  }
  if (emptied.length > 0) await tx.delete(stockBatches).where(inArray(stockBatches.id, emptied))
  return allocations
}

/** Olingan partiyalarni joyga qaytaradi (o'tkazma qabul qilish, savdo qaytarish). */
export async function restoreAllocations(
  tx: Tx,
  shopId: string,
  now: Date,
  productId: string,
  location: Location,
  allocations: AllocationJson,
): Promise<void> {
  for (const allocation of allocations) {
    await addBatch(tx, shopId, now, {
      productId,
      location,
      quantity: allocation.quantity,
      batchNo: allocation.batchNo,
      expiryDate: allocation.expiryDate,
    })
  }
}
