import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * Ma'lumotlar bazasi darajasidagi xavfsizlik testlari (haqiqiy PostgreSQL mantiqi, PGlite orqali).
 * Ilova kodi xato qilsa ham, do'konlar bir-birining ma'lumotini ko'ra olmasligi kerak.
 */

let pg: PGlite
const shopA = crypto.randomUUID()
const shopB = crypto.randomUUID()
const productA = crypto.randomUUID()
const productB = crypto.randomUUID()
const cashierA = crypto.randomUUID()

/** Ilova rolida (RLS ta'sirida), berilgan do'kon kontekstida tranzaksiya bajaradi. */
async function asApp<T>(shopId: string | null, fn: (tx: PGlite) => Promise<T>): Promise<T> {
  return pg.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE app_user')
    if (shopId) await tx.exec(`SET LOCAL app.shop_id = '${shopId}'`)
    return fn(tx as unknown as PGlite)
  })
}

beforeAll(async () => {
  pg = new PGlite()
  await migrate(drizzle(pg), { migrationsFolder: './drizzle' })

  // Boshlang'ich ma'lumot (superuser sifatida, RLS'siz)
  for (const [shop, product, name] of [
    [shopA, productA, 'A'],
    [shopB, productB, 'B'],
  ] as const) {
    const category = crypto.randomUUID()
    await pg.query(`insert into shops (id, name) values ($1, $2)`, [shop, `Do'kon ${name}`])
    await pg.query(`insert into units (shop_id, id, name) values ($1, 'dona', 'Dona')`, [shop])
    await pg.query(`insert into categories (id, shop_id, name) values ($1, $2, 'Non')`, [category, shop])
    await pg.query(
      `insert into products (id, shop_id, name, sku, category_id, unit, cost_price, sale_price) values ($1, $2, $3, 'SKU-1', $4, 'dona', 1000, 1500)`,
      [product, shop, `Mahsulot ${name}`, category],
    )
  }
  await pg.query(
    `insert into employees (id, shop_id, name, role, hire_date, salary_type) values ($1, $2, 'Kassir', 'cashier', '2026-01-01', 'monthly')`,
    [cashierA, shopA],
  )
})

describe('Row-Level Security', () => {
  it('faqat o‘z do‘konining qatorlarini ko‘rsatadi', async () => {
    const rows = await asApp(shopA, async (tx) => (await tx.query<{ name: string }>('select name from products')).rows)
    expect(rows.map((row) => row.name)).toEqual(['Mahsulot A'])
  })

  it('do‘kon ko‘rsatilmasa hech narsa ko‘rinmaydi', async () => {
    const rows = await asApp(null, async (tx) => (await tx.query('select * from products')).rows)
    expect(rows).toHaveLength(0)
  })

  it('boshqa do‘kon nomiga qator qo‘sha olmaydi', async () => {
    await expect(
      asApp(shopA, (tx) => tx.query(`insert into suppliers (shop_id, name) values ($1, 'Soxta')`, [shopB])),
    ).rejects.toThrow(/row-level security/i)
  })

  it('boshqa do‘kon qatorini o‘zgartira olmaydi', async () => {
    const result = await asApp(shopA, (tx) => tx.query(`update products set sale_price = 1 where id = $1`, [productB]))
    expect(result.affectedRows).toBe(0)
    const price = await pg.query<{ sale_price: string }>(`select sale_price from products where id = $1`, [productB])
    expect(Number(price.rows[0]?.sale_price)).toBe(1500)
  })

  it('boshqa do‘kon qatorini o‘chira olmaydi', async () => {
    const result = await asApp(shopA, (tx) => tx.query(`delete from products where id = $1`, [productB]))
    expect(result.affectedRows).toBe(0)
  })

  it('audit jurnalini o‘zgartirib bo‘lmaydi', async () => {
    await asApp(shopA, (tx) => tx.query(`insert into audit_log (shop_id, action, entity) values ($1, 'sale.create', 'sale')`, [shopA]))
    await expect(asApp(shopA, (tx) => tx.query(`update audit_log set action = 'x'`))).rejects.toThrow(/permission denied/i)
    await expect(asApp(shopA, (tx) => tx.query(`delete from audit_log`))).rejects.toThrow(/permission denied/i)
  })
})

describe('Bog‘lanish va biznes cheklovlari', () => {
  it('boshqa do‘kon mahsulotiga havola qilib bo‘lmaydi (tashqi kalit)', async () => {
    // Superuser sifatida ham: bu RLS emas, sxemaning o'zi to'sadi.
    await expect(
      pg.query(`insert into stock_batches (shop_id, product_id, location, batch_no, quantity) values ($1, $2, 'store', 'B-1', 5)`, [shopA, productB]),
    ).rejects.toThrow(/foreign key/i)
  })

  it('qoldiq manfiy bo‘lolmaydi', async () => {
    await expect(
      pg.query(`insert into stock_batches (shop_id, product_id, location, batch_no, quantity) values ($1, $2, 'store', 'A-1', -1)`, [shopA, productA]),
    ).rejects.toThrow(/stock_batches_qty_nonneg/)
  })

  it('savdo balansi: jami = naqd + karta + nasiya', async () => {
    const insert = (cash: number) =>
      pg.query(
        `insert into sales (shop_id, number, cashier_id, subtotal, discount, total, paid_cash, paid_card, debt_amount) values ($1, $2, $3, 1000, 0, 1000, $4, 0, 0)`,
        [shopA, `CH-${cash}`, cashierA, cash],
      )
    await expect(insert(900)).rejects.toThrow(/sales_balance/)
    await expect(insert(1000)).resolves.toBeDefined()
  })

  it('mijozsiz nasiya yozib bo‘lmaydi', async () => {
    await expect(
      pg.query(
        `insert into sales (shop_id, number, cashier_id, subtotal, discount, total, paid_cash, paid_card, debt_amount) values ($1, 'CH-DEBT', $2, 1000, 0, 1000, 0, 0, 1000)`,
        [shopA, cashierA],
      ),
    ).rejects.toThrow(/sales_debt_needs_customer/)
  })
})
