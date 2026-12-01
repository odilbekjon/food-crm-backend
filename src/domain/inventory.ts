import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from '../db/tenant.js'
import {
  stockDocItems,
  stockDocs,
  products,
  suppliers,
  transferItems,
  transfers,
  units,
} from '../db/schema.js'
import { assert, notFound } from '../errors.js'
import {
  addBatch,
  newBatchNo,
  nextNumber,
  pushMovement,
  restoreAllocations,
  stockOf,
  takeStock,
  type Location,
} from './stock.js'
import { addDaysISO, round3 } from './util.js'

const location = z.enum(['warehouse', 'store'])
const quantity = z.number().positive('Miqdor noldan katta bo‘lishi kerak').max(1_000_000_000).transform(round3)
const isoDate = z.iso.date('Sana noto‘g‘ri')
const note = z.string().trim().max(500).default('')

export const transferInput = z.object({
  from: location,
  to: location,
  items: z.array(z.object({ productId: z.uuid(), quantity })).min(1, 'Kamida bitta mahsulot qo‘shing').max(500),
  note,
  /** true bo'lsa darhol "yuborilgan" holatiga o'tadi */
  send: z.boolean().default(false),
})
export type TransferInput = z.infer<typeof transferInput>

export const stockReceiptInput = z.object({
  locationId: location,
  items: z.array(z.object({ productId: z.uuid(), quantity, expiryDate: isoDate.nullable() })).min(1, 'Kamida bitta mahsulot qo‘shing').max(500),
  note,
})

export const stockReturnInput = z.object({
  locationId: location,
  supplierId: z.uuid().nullable(),
  items: z.array(z.object({ productId: z.uuid(), quantity })).min(1, 'Kamida bitta mahsulot qo‘shing').max(500),
  note,
})

export const auditInput = z.object({
  locationId: location,
  items: z
    .array(z.object({ productId: z.uuid(), counted: z.number().min(0, 'Miqdor manfiy bo‘lmasligi kerak').max(1_000_000_000).transform(round3) }))
    .min(1, 'Kamida bitta mahsulot qo‘shing')
    .max(2000),
  note,
})

export interface Actor {
  shopId: string
  /** Hujjat muallifi (xodim yozuvi) */
  employeeId: string | null
  now: Date
  /** Do'kon vaqt mintaqasidagi bugungi sana */
  today: string
}

/** Mahsulotlar do'konga tegishli ekanini, takrorlanmaganini va butun/kasr qoidasini tekshiradi. */
async function validateItems(tx: Tx, shopId: string, items: Array<{ productId: string; quantity: number }>, allowZero = false) {
  assert(items.length > 0, 'Kamida bitta mahsulot qo‘shing')
  const ids = [...new Set(items.map((item) => item.productId))]
  const rows = await tx
    .select({ id: products.id, name: products.name, unit: products.unit })
    .from(products)
    .where(and(eq(products.shopId, shopId), inArray(products.id, ids)))
  const byId = new Map(rows.map((row) => [row.id, row]))
  const unitRows = await tx.select().from(units).where(eq(units.shopId, shopId))
  const decimals = new Map(unitRows.map((unit) => [unit.id, unit.allowDecimal]))
  const seen = new Set<string>()
  for (const item of items) {
    const product = byId.get(item.productId)
    assert(product, 'Mahsulot topilmadi')
    assert(!seen.has(item.productId), `"${product.name}" ro‘yxatda takrorlangan`)
    seen.add(item.productId)
    assert(allowZero ? item.quantity >= 0 : item.quantity > 0, `"${product.name}" miqdori noto‘g‘ri`)
    assert(decimals.get(product.unit) || Number.isInteger(item.quantity), `"${product.name}" faqat butun miqdorda bo‘ladi`)
  }
  return byId
}

async function requireTransfer(tx: Tx, shopId: string, id: string) {
  const [transfer] = await tx.select().from(transfers).where(and(eq(transfers.shopId, shopId), eq(transfers.id, id))).for('update')
  if (!transfer) throw notFound('O‘tkazma')
  const items = await tx.select().from(transferItems).where(and(eq(transferItems.shopId, shopId), eq(transferItems.transferId, id)))
  return { transfer, items }
}

/** Qoldiq harakati bir tartibda (mahsulot id bo'yicha) qulflanadi: parallel amallar o'zaro qulflanib qolmasligi uchun. */
const byProduct = <T extends { productId: string }>(items: T[]) => [...items].sort((a, b) => (a.productId < b.productId ? -1 : 1))

/* ----------------------------- O'tkazmalar ----------------------------- */

export async function createTransfer(tx: Tx, actor: Actor, input: TransferInput) {
  assert(input.from !== input.to, 'Jo‘natuvchi va qabul qiluvchi joy bir xil bo‘lishi mumkin emas')
  await validateItems(tx, actor.shopId, input.items)
  const number = await nextNumber(tx, actor.shopId, 'transfer')
  const [transfer] = await tx
    .insert(transfers)
    .values({
      shopId: actor.shopId,
      number,
      fromLocation: input.from,
      toLocation: input.to,
      note: input.note,
      createdAt: actor.now,
      createdBy: actor.employeeId,
    })
    .returning()
  await tx.insert(transferItems).values(input.items.map((item) => ({ shopId: actor.shopId, transferId: transfer!.id, productId: item.productId, quantity: item.quantity })))
  if (input.send) await sendTransfer(tx, actor, transfer!.id)
  return transfer!.id
}

/** Yuborish: qoldiq jo'natuvchi joydan chiqadi (yo'lda). Qabul qilinmaguncha boshqa joyga qo'shilmaydi. */
export async function sendTransfer(tx: Tx, actor: Actor, id: string) {
  const { transfer, items } = await requireTransfer(tx, actor.shopId, id)
  assert(transfer.status === 'draft', 'Faqat qoralama o‘tkazmani yuborish mumkin')
  for (const item of byProduct(items)) {
    const allocations = await takeStock(tx, actor.shopId, item.productId, transfer.fromLocation, item.quantity, actor.today)
    await tx.update(transferItems).set({ allocations }).where(eq(transferItems.id, item.id))
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: transfer.fromLocation,
      quantity: -item.quantity,
      type: 'transfer_out',
      refId: transfer.id,
      refNumber: transfer.number,
    })
  }
  await tx.update(transfers).set({ status: 'sent', sentAt: actor.now }).where(eq(transfers.id, id))
}

/** Qabul qilish: qoldiq qabul qiluvchi joyga qo'shiladi. */
export async function receiveTransfer(tx: Tx, actor: Actor, id: string) {
  const { transfer, items } = await requireTransfer(tx, actor.shopId, id)
  assert(transfer.status === 'sent', 'Faqat yuborilgan o‘tkazmani qabul qilish mumkin')
  for (const item of items) {
    await restoreAllocations(tx, actor.shopId, actor.now, item.productId, transfer.toLocation, item.allocations)
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: transfer.toLocation,
      quantity: item.quantity,
      type: 'transfer_in',
      refId: transfer.id,
      refNumber: transfer.number,
    })
  }
  await tx.update(transfers).set({ status: 'received', receivedAt: actor.now }).where(eq(transfers.id, id))
}

/** Bekor qilish: yuborilgan bo'lsa, qoldiq jo'natuvchi joyga qaytariladi. */
export async function cancelTransfer(tx: Tx, actor: Actor, id: string) {
  const { transfer, items } = await requireTransfer(tx, actor.shopId, id)
  assert(transfer.status === 'draft' || transfer.status === 'sent', 'Bu o‘tkazmani bekor qilib bo‘lmaydi')
  if (transfer.status === 'sent') {
    for (const item of items) {
      await restoreAllocations(tx, actor.shopId, actor.now, item.productId, transfer.fromLocation, item.allocations)
      await pushMovement(tx, actor.shopId, actor.now, {
        productId: item.productId,
        location: transfer.fromLocation,
        quantity: item.quantity,
        type: 'transfer_cancel',
        refId: transfer.id,
        refNumber: transfer.number,
      })
    }
  }
  await tx.update(transfers).set({ status: 'cancelled', cancelledAt: actor.now }).where(eq(transfers.id, id))
}

/* ----------------------------- Kirim / qaytarish / inventarizatsiya ----------------------------- */

async function createDoc(
  tx: Tx,
  actor: Actor,
  doc: { kind: 'receipt' | 'return' | 'audit'; location: Location; supplierId: string | null; note: string },
) {
  const number = await nextNumber(tx, actor.shopId, 'doc')
  const [created] = await tx
    .insert(stockDocs)
    .values({ shopId: actor.shopId, number, date: actor.now, createdBy: actor.employeeId, ...doc })
    .returning()
  return created!
}

/** Xarid hujjatisiz, qo'lda skladga (yoki do'konga) kirim. */
export async function createStockReceipt(tx: Tx, actor: Actor, input: z.infer<typeof stockReceiptInput>) {
  await validateItems(tx, actor.shopId, input.items)
  const doc = await createDoc(tx, actor, { kind: 'receipt', location: input.locationId, supplierId: null, note: input.note })
  await tx.insert(stockDocItems).values(
    input.items.map((item) => ({ shopId: actor.shopId, docId: doc.id, productId: item.productId, quantity: item.quantity, expiryDate: item.expiryDate })),
  )
  const batchNo = await newBatchNo(tx, actor.shopId, actor.today)
  for (const item of byProduct(input.items)) {
    await addBatch(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: input.locationId,
      quantity: item.quantity,
      batchNo,
      expiryDate: item.expiryDate,
    })
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: input.locationId,
      quantity: item.quantity,
      type: 'receipt',
      refId: doc.id,
      refNumber: doc.number,
      note: input.note,
    })
  }
  return doc.id
}

/** Yetkazib beruvchiga qaytarish: joydagi qoldiq kamayadi. */
export async function createStockReturn(tx: Tx, actor: Actor, input: z.infer<typeof stockReturnInput>) {
  const productsById = await validateItems(tx, actor.shopId, input.items)
  if (input.supplierId) {
    const [supplier] = await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.shopId, actor.shopId), eq(suppliers.id, input.supplierId)))
    assert(supplier, 'Yetkazib beruvchi topilmadi')
  }
  for (const item of input.items) {
    const available = await stockOf(tx, actor.shopId, item.productId, input.locationId)
    assert(available + 1e-9 >= item.quantity, `"${productsById.get(item.productId)!.name}" yetarli emas: ${available} mavjud, ${item.quantity} kerak`)
  }
  const doc = await createDoc(tx, actor, { kind: 'return', location: input.locationId, supplierId: input.supplierId, note: input.note })
  await tx.insert(stockDocItems).values(input.items.map((item) => ({ shopId: actor.shopId, docId: doc.id, productId: item.productId, quantity: item.quantity })))
  for (const item of byProduct(input.items)) {
    await takeStock(tx, actor.shopId, item.productId, input.locationId, item.quantity)
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: item.productId,
      location: input.locationId,
      quantity: -item.quantity,
      type: 'return_out',
      refId: doc.id,
      refNumber: doc.number,
      note: input.note,
    })
  }
  return doc.id
}

/** Inventarizatsiya: sanalgan miqdor tizimdagidan farq qilsa, farq tuzatish sifatida yoziladi. */
export async function createAudit(tx: Tx, actor: Actor, input: z.infer<typeof auditInput>) {
  await validateItems(tx, actor.shopId, input.items.map((item) => ({ productId: item.productId, quantity: item.counted })), true)
  const lines: Array<{ productId: string; counted: number; expected: number }> = []
  for (const item of byProduct(input.items)) {
    lines.push({ productId: item.productId, counted: item.counted, expected: await stockOf(tx, actor.shopId, item.productId, input.locationId) })
  }
  const doc = await createDoc(tx, actor, { kind: 'audit', location: input.locationId, supplierId: null, note: input.note })
  await tx.insert(stockDocItems).values(
    lines.map((line) => ({ shopId: actor.shopId, docId: doc.id, productId: line.productId, quantity: line.counted, expectedQty: line.expected })),
  )
  for (const line of lines) {
    const diff = round3(line.counted - line.expected)
    if (diff === 0) continue
    if (diff > 0) {
      const [product] = await tx.select({ shelfLifeDays: products.shelfLifeDays }).from(products).where(eq(products.id, line.productId))
      await addBatch(tx, actor.shopId, actor.now, {
        productId: line.productId,
        location: input.locationId,
        quantity: diff,
        batchNo: await newBatchNo(tx, actor.shopId, actor.today),
        expiryDate: product?.shelfLifeDays ? addDaysISO(actor.today, product.shelfLifeDays) : null,
      })
    } else {
      await takeStock(tx, actor.shopId, line.productId, input.locationId, -diff)
    }
    await pushMovement(tx, actor.shopId, actor.now, {
      productId: line.productId,
      location: input.locationId,
      quantity: diff,
      type: 'audit',
      refId: doc.id,
      refNumber: doc.number,
      note: input.note,
    })
  }
  return doc.id
}
