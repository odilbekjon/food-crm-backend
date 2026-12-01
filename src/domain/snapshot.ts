import { asc, desc, eq } from 'drizzle-orm'
import { can, type Module, type Role } from '../auth/permissions.js'
import type { Tx } from '../db/tenant.js'
import * as t from '../db/schema.js'
import {
  mapBatch,
  mapCategory,
  mapCustomer,
  mapDebt,
  mapEmployee,
  mapExpense,
  mapMovement,
  mapPayment,
  mapPayroll,
  mapProduct,
  mapPurchase,
  mapSale,
  mapStockDoc,
  mapSupplier,
  mapTransfer,
} from './mappers.js'

/** Berilgan qatorlarni `key` bo'yicha guruhlaydi. */
function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const k = key(row)
    const list = map.get(k)
    if (list) list.push(row)
    else map.set(k, [row])
  }
  return map
}

/**
 * Frontend `Database` shaklidagi ko'rinish (loadAll). Har bir to'plam foydalanuvchi roliga qarab
 * filtrlanadi: ruxsati yo'q bo'lim ma'lumoti serverdan umuman chiqmaydi (bo'sh ro'yxat).
 *
 * Eslatma: dashboard (`dashboard` ko'rish ruxsati) savdo, tushum, qarz va xarajat yig'indilarini
 * ko'rsatadi, shuning uchun savdo/qarz/xarajat to'plamlari dashboard ko'ra oladigan rollarga ham beriladi.
 * Alohida xodimlarning oyligi esa faqat `payroll` ko'rish ruxsati bor rollarga beriladi (dashboardda
 * sof foyda ularda oylikni hisobga olmaydi) — to'liq yechim: server tomonidagi yig'indi endpointlari.
 */
export async function buildSnapshot(tx: Tx, shopId: string, role: Role) {
  const allow = (...modules: Module[]) => modules.some((module) => can(role, module, 'view'))

  const [shop] = await tx.select().from(t.shops).where(eq(t.shops.id, shopId))
  const unitRows = await tx.select().from(t.units).where(eq(t.units.shopId, shopId)).orderBy(asc(t.units.id))
  const methodRows = await tx.select().from(t.paymentMethods).where(eq(t.paymentMethods.shopId, shopId)).orderBy(asc(t.paymentMethods.id))

  const sellsOrStocks = allow('products', 'sales', 'inventory', 'dashboard')
  const categories = sellsOrStocks ? await tx.select().from(t.categories).where(eq(t.categories.shopId, shopId)).orderBy(asc(t.categories.name)) : []
  const products = sellsOrStocks ? await tx.select().from(t.products).where(eq(t.products.shopId, shopId)).orderBy(asc(t.products.name)) : []
  const batches = sellsOrStocks ? await tx.select().from(t.stockBatches).where(eq(t.stockBatches.shopId, shopId)) : []

  const inventory = allow('inventory')
  const movements = inventory ? await tx.select().from(t.stockMovements).where(eq(t.stockMovements.shopId, shopId)).orderBy(asc(t.stockMovements.date)) : []
  const transferRows = inventory ? await tx.select().from(t.transfers).where(eq(t.transfers.shopId, shopId)).orderBy(asc(t.transfers.createdAt)) : []
  const transferItemRows = inventory ? await tx.select().from(t.transferItems).where(eq(t.transferItems.shopId, shopId)) : []
  const docRows = inventory ? await tx.select().from(t.stockDocs).where(eq(t.stockDocs.shopId, shopId)).orderBy(asc(t.stockDocs.date)) : []
  const docItemRows = inventory ? await tx.select().from(t.stockDocItems).where(eq(t.stockDocItems.shopId, shopId)) : []

  const supplierRows = allow('suppliers', 'purchases', 'inventory') ? await tx.select().from(t.suppliers).where(eq(t.suppliers.shopId, shopId)).orderBy(asc(t.suppliers.name)) : []
  const buying = allow('purchases', 'dashboard')
  const purchaseRows = buying ? await tx.select().from(t.purchases).where(eq(t.purchases.shopId, shopId)).orderBy(asc(t.purchases.date)) : []
  const purchaseItemRows = buying ? await tx.select().from(t.purchaseItems).where(eq(t.purchaseItems.shopId, shopId)) : []
  const supplierPaymentRows = buying ? await tx.select().from(t.supplierPayments).where(eq(t.supplierPayments.shopId, shopId)) : []

  const customerRows = allow('customers', 'sales', 'debts') ? await tx.select().from(t.customers).where(eq(t.customers.shopId, shopId)).orderBy(asc(t.customers.name)) : []
  const noteRows = customerRows.length > 0 ? await tx.select().from(t.customerNotes).where(eq(t.customerNotes.shopId, shopId)).orderBy(desc(t.customerNotes.date)) : []

  const selling = allow('sales', 'debts', 'customers', 'dashboard', 'reports')
  const saleRows = selling ? await tx.select().from(t.sales).where(eq(t.sales.shopId, shopId)).orderBy(desc(t.sales.date)) : []
  const saleItemRows = selling ? await tx.select().from(t.saleItems).where(eq(t.saleItems.shopId, shopId)) : []
  const paymentRows = selling ? await tx.select().from(t.payments).where(eq(t.payments.shopId, shopId)).orderBy(asc(t.payments.date)) : []
  const debtRows = selling ? await tx.select().from(t.debts).where(eq(t.debts.shopId, shopId)).orderBy(asc(t.debts.date)) : []

  const expenseRows = allow('expenses', 'dashboard', 'reports') ? await tx.select().from(t.expenses).where(eq(t.expenses.shopId, shopId)).orderBy(asc(t.expenses.date)) : []
  const payrollRows = allow('payroll') ? await tx.select().from(t.payrollRecords).where(eq(t.payrollRecords.shopId, shopId)) : []

  // Xodimlar: maosh/telefon faqat ko'rish ruxsati borlarga; qolganlarga faqat ism va rol (savdo muallifini ko'rsatish uchun).
  const showSalaries = allow('employees', 'payroll')
  const employeeRows = await tx.select().from(t.employees).where(eq(t.employees.shopId, shopId)).orderBy(asc(t.employees.name))
  const accountRows = allow('employees')
    ? await tx
        .select({ employeeId: t.memberships.employeeId, email: t.users.email })
        .from(t.memberships)
        .innerJoin(t.users, eq(t.users.id, t.memberships.userId))
        .where(eq(t.memberships.shopId, shopId))
    : []
  const accounts = new Map(accountRows.flatMap((row) => (row.employeeId ? [[row.employeeId, { email: row.email }] as const] : [])))

  const transferItems = groupBy(transferItemRows, (row) => row.transferId)
  const docItems = groupBy(docItemRows, (row) => row.docId)
  const purchaseItems = groupBy(purchaseItemRows, (row) => row.purchaseId)
  const supplierPayments = groupBy(supplierPaymentRows, (row) => row.purchaseId)
  const notes = groupBy(noteRows, (row) => row.customerId)
  const saleItems = groupBy(saleItemRows, (row) => row.saleId)

  return {
    meta: { version: 1, seededAt: shop?.createdAt.toISOString() ?? new Date(0).toISOString(), modified: true },
    counters: {},
    settings: {
      storeName: shop?.name ?? '',
      storePhone: shop?.phone ?? '',
      storeAddress: shop?.address ?? '',
      currency: 'UZS' as const,
      dateFormat: 'DD.MM.YYYY' as const,
      defaultDebtDays: shop?.defaultDebtDays ?? 14,
      units: unitRows.map((unit) => ({ id: unit.id, name: unit.name, allowDecimal: unit.allowDecimal })),
      paymentMethods: methodRows.map((method) => ({ id: method.id, name: method.name, enabled: method.enabled })),
    },
    categories: categories.map(mapCategory),
    products: products.map(mapProduct),
    batches: batches.map(mapBatch),
    movements: movements.map(mapMovement),
    transfers: transferRows.map((row) => mapTransfer(row, transferItems.get(row.id) ?? [])),
    stockDocs: docRows.map((row) => mapStockDoc(row, docItems.get(row.id) ?? [])),
    suppliers: supplierRows.map(mapSupplier),
    purchases: purchaseRows.map((row) => mapPurchase(row, purchaseItems.get(row.id) ?? [], supplierPayments.get(row.id) ?? [])),
    customers: customerRows.map((row) => mapCustomer(row, notes.get(row.id) ?? [])),
    sales: saleRows.map((row) => mapSale(row, saleItems.get(row.id) ?? [])),
    payments: paymentRows.map(mapPayment),
    debts: debtRows.map(mapDebt),
    expenses: expenseRows.map(mapExpense),
    employees: employeeRows.map((row) => {
      const employee = mapEmployee(row, accounts.get(row.id) ?? null)
      return showSalaries ? employee : { ...employee, salary: 0, phone: '' }
    }),
    payroll: payrollRows.map(mapPayroll),
  }
}
