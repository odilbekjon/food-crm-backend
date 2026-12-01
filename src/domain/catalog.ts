import { and, eq, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from '../db/tenant.js'
import { categories, products, stockBatches, units } from '../db/schema.js'
import { assert, notFound } from '../errors.js'
import { round3 } from './util.js'

const money = (label: string) => z.number({ error: `${label} kiritilmagan` }).int(`${label} butun son bo‘lishi kerak`).min(0, `${label} manfiy bo‘lmasligi kerak`).max(100_000_000_000)

export const productInput = z.object({
  name: z.string().trim().min(2, 'Mahsulot nomi kamida 2 ta belgidan iborat bo‘lishi kerak').max(200),
  sku: z.string().trim().min(1, 'SKU kiriting').max(60),
  barcode: z.string().trim().max(60).default(''),
  categoryId: z.uuid('Kategoriya noto‘g‘ri'),
  unit: z.string().min(1).max(12),
  costPrice: money('Tannarx'),
  salePrice: money('Sotuv narxi'),
  minStock: z.number().min(0, 'Minimal zaxira manfiy bo‘lmasligi kerak').max(1_000_000_000).transform(round3),
  shelfLifeDays: z.number().int().min(1).max(3650).nullable(),
})
export type ProductInput = z.infer<typeof productInput>

export const categoryInput = z.object({
  name: z.string().trim().min(2, 'Kategoriya nomi kamida 2 ta belgidan iborat bo‘lishi kerak').max(80),
})

async function validateProduct(tx: Tx, shopId: string, input: ProductInput, selfId?: string) {
  const [category] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.shopId, shopId), eq(categories.id, input.categoryId)))
  assert(category, 'Kategoriya topilmadi')
  const [unit] = await tx.select({ id: units.id }).from(units).where(and(eq(units.shopId, shopId), eq(units.id, input.unit)))
  assert(unit, 'O‘lchov birligi noto‘g‘ri')
  const others = selfId ? ne(products.id, selfId) : undefined
  const [sameSku] = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.shopId, shopId), sql`lower(${products.sku}) = lower(${input.sku})`, others))
  assert(!sameSku, `SKU "${input.sku}" allaqachon mavjud`)
  if (input.barcode) {
    const [sameBarcode] = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.shopId, shopId), eq(products.barcode, input.barcode), others))
    assert(!sameBarcode, `Shtrix-kod "${input.barcode}" allaqachon mavjud`)
  }
}

export async function createProduct(tx: Tx, shopId: string, now: Date, input: ProductInput) {
  await validateProduct(tx, shopId, input)
  const [product] = await tx.insert(products).values({ ...input, shopId, createdAt: now, status: 'active' }).returning()
  return product!
}

export async function updateProduct(tx: Tx, shopId: string, id: string, input: ProductInput) {
  const [product] = await tx.select().from(products).where(and(eq(products.shopId, shopId), eq(products.id, id))).for('update')
  if (!product) throw notFound('Mahsulot')
  await validateProduct(tx, shopId, input, id)
  const [stocked] = await tx
    .select({ id: stockBatches.id })
    .from(stockBatches)
    .where(and(eq(stockBatches.shopId, shopId), eq(stockBatches.productId, id), sql`${stockBatches.quantity} > 0`))
    .limit(1)
  assert(!stocked || input.unit === product.unit, 'Qoldig‘i bor mahsulotning o‘lchov birligini o‘zgartirib bo‘lmaydi (hozircha konversiya yo‘q)')
  const [updated] = await tx.update(products).set(input).where(eq(products.id, id)).returning()
  return updated!
}

export async function setProductStatus(tx: Tx, shopId: string, id: string, status: 'active' | 'archived') {
  const updated = await tx
    .update(products)
    .set({ status })
    .where(and(eq(products.shopId, shopId), eq(products.id, id)))
    .returning({ id: products.id })
  if (updated.length === 0) throw notFound('Mahsulot')
}

export async function createCategory(tx: Tx, shopId: string, name: string) {
  const [same] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.shopId, shopId), sql`lower(${categories.name}) = lower(${name})`))
  assert(!same, 'Bunday kategoriya mavjud')
  const [category] = await tx.insert(categories).values({ shopId, name }).returning()
  return category!
}

export async function renameCategory(tx: Tx, shopId: string, id: string, name: string) {
  const [category] = await tx.select().from(categories).where(and(eq(categories.shopId, shopId), eq(categories.id, id)))
  if (!category) throw notFound('Kategoriya')
  const [same] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.shopId, shopId), sql`lower(${categories.name}) = lower(${name})`, ne(categories.id, id)))
  assert(!same, 'Bunday kategoriya mavjud')
  const [updated] = await tx.update(categories).set({ name }).where(eq(categories.id, id)).returning()
  return updated!
}

export async function deleteCategory(tx: Tx, shopId: string, id: string) {
  const [used] = await tx.select({ id: products.id }).from(products).where(and(eq(products.shopId, shopId), eq(products.categoryId, id))).limit(1)
  assert(!used, 'Kategoriyada mahsulotlar bor, avval ularni boshqa kategoriyaga o‘tkazing')
  const deleted = await tx.delete(categories).where(and(eq(categories.shopId, shopId), eq(categories.id, id))).returning({ id: categories.id })
  if (deleted.length === 0) throw notFound('Kategoriya')
}
