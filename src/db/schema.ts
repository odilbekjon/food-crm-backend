import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

/**
 * Ko'p do'konli (multi-tenant) sxema.
 *
 * Qoidalar:
 *  - Har bir biznes jadvalida `shop_id` bor; RLS siyosati (drizzle/*_rls.sql) shu ustun bo'yicha ishlaydi.
 *  - Do'konlararo bog'lanishni oldini olish uchun tashqi kalitlar (shop_id, id) juftligi bilan qo'yiladi:
 *    boshqa do'konning mahsulotiga havola qilib bo'lmaydi.
 *  - So'm butun son (bigint), miqdor 3 xonali kasr (numeric) sifatida saqlanadi.
 */

/* ----------------------------- Umumiy yordamchilar ----------------------------- */

const id = () => uuid('id').primaryKey().defaultRandom()
const shopId = () =>
  uuid('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' })
const money = (name: string) => bigint(name, { mode: 'number' }).notNull().default(0)
const qty = (name: string) => numeric(name, { precision: 14, scale: 3, mode: 'number' }).notNull()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const at = (name: string) => timestamp(name, { withTimezone: true })

export const locationEnum = pgEnum('location', ['warehouse', 'store'])
export const roleEnum = pgEnum('role', ['owner', 'manager', 'cashier', 'storekeeper', 'accountant'])
export const entityStatusEnum = pgEnum('entity_status', ['active', 'archived'])
export const movementTypeEnum = pgEnum('movement_type', [
  'purchase',
  'receipt',
  'transfer_out',
  'transfer_in',
  'transfer_cancel',
  'sale',
  'sale_return',
  'return_out',
  'audit',
])
export const transferStatusEnum = pgEnum('transfer_status', ['draft', 'sent', 'received', 'cancelled'])
export const stockDocKindEnum = pgEnum('stock_doc_kind', ['receipt', 'return', 'audit'])
export const purchaseStatusEnum = pgEnum('purchase_status', ['draft', 'confirmed', 'cancelled'])
export const saleStatusEnum = pgEnum('sale_status', ['completed', 'cancelled', 'returned'])
export const paymentKindEnum = pgEnum('payment_kind', ['sale', 'debt_payment'])
export const payMethodEnum = pgEnum('pay_method', ['cash', 'card'])
export const debtStateEnum = pgEnum('debt_state', ['active', 'cancelled'])
export const expenseCategoryEnum = pgEnum('expense_category', ['rent', 'utilities', 'transport', 'repair', 'other'])
export const salaryTypeEnum = pgEnum('salary_type', ['monthly', 'daily', 'percent'])
export const payrollStatusEnum = pgEnum('payroll_status', ['draft', 'approved', 'paid'])

/** Partiyadan olingan miqdor snapshot'i (qaytarish va o'tkazma uchun). */
export type AllocationJson = Array<{ batchNo: string; expiryDate: string | null; quantity: number }>

/* ----------------------------- Do'kon, foydalanuvchi, sessiya ----------------------------- */

export const shops = pgTable('shops', {
  id: id(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  address: text('address').notNull().default(''),
  /** Nasiya uchun standart muddat (kun) */
  defaultDebtDays: integer('default_debt_days').notNull().default(14),
  createdAt: createdAt(),
}, (t) => [check('shops_debt_days', sql`${t.defaultDebtDays} between 1 and 365`)])

/** Tizim foydalanuvchisi: bitta odam bir nechta do'konga a'zo bo'lishi mumkin. */
export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  createdAt: createdAt(),
})

export const sessions = pgTable('sessions', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Cookie'dagi token'ning SHA-256 xeshi; token o'zi bazada saqlanmaydi */
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: at('expires_at').notNull(),
  userAgent: text('user_agent').notNull().default(''),
  createdAt: createdAt(),
}, (t) => [index('sessions_user_idx').on(t.userId)])

export const employees = pgTable('employees', {
  id: id(),
  shopId: shopId(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  position: text('position').notNull().default(''),
  role: roleEnum('role').notNull(),
  hireDate: date('hire_date', { mode: 'string' }).notNull(),
  salaryType: salaryTypeEnum('salary_type').notNull(),
  salary: money('salary'),
  active: boolean('active').notNull().default(true),
}, (t) => [
  unique('employees_shop_id_uq').on(t.shopId, t.id),
  check('employees_salary_nonneg', sql`${t.salary} >= 0`),
])

/** Foydalanuvchining do'kondagi roli. Ruxsat tekshiruvi shu jadval bo'yicha serverda bajariladi. */
export const memberships = pgTable('memberships', {
  shopId: shopId(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: roleEnum('role').notNull(),
  employeeId: uuid('employee_id'),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.shopId, t.userId] }),
  foreignKey({ columns: [t.shopId, t.employeeId], foreignColumns: [employees.shopId, employees.id] }),
  index('memberships_user_idx').on(t.userId),
])

/** Do'kon ichida ketma-ket raqam beruvchi hisoblagich (CH-000001 va h.k.). */
export const counters = pgTable('counters', {
  shopId: shopId(),
  name: text('name').notNull(),
  value: integer('value').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.shopId, t.name] })])

export const auditLog = pgTable('audit_log', {
  id: id(),
  shopId: shopId(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id').notNull().default(''),
  data: jsonb('data').notNull().default({}),
  createdAt: createdAt(),
}, (t) => [index('audit_shop_time_idx').on(t.shopId, t.createdAt)])

/* ----------------------------- Sozlamalar ----------------------------- */

export const units = pgTable('units', {
  shopId: shopId(),
  id: text('id').notNull(),
  name: text('name').notNull(),
  allowDecimal: boolean('allow_decimal').notNull().default(false),
}, (t) => [primaryKey({ columns: [t.shopId, t.id] })])

export const paymentMethods = pgTable('payment_methods', {
  shopId: shopId(),
  id: text('id').notNull(),
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.shopId, t.id] })])

/* ----------------------------- Mahsulotlar va ombor ----------------------------- */

export const categories = pgTable('categories', {
  id: id(),
  shopId: shopId(),
  name: text('name').notNull(),
}, (t) => [
  unique('categories_shop_id_uq').on(t.shopId, t.id),
  uniqueIndex('categories_shop_lower_name_uq').on(t.shopId, sql`lower(${t.name})`),
])

export const products = pgTable('products', {
  id: id(),
  shopId: shopId(),
  name: text('name').notNull(),
  sku: text('sku').notNull(),
  barcode: text('barcode').notNull().default(''),
  categoryId: uuid('category_id').notNull(),
  unit: text('unit').notNull(),
  costPrice: money('cost_price'),
  salePrice: money('sale_price'),
  minStock: qty('min_stock').default(0),
  /** Yaroqlilik muddati (kun); null — muddatsiz */
  shelfLifeDays: integer('shelf_life_days'),
  status: entityStatusEnum('status').notNull().default('active'),
  createdAt: createdAt(),
}, (t) => [
  unique('products_shop_id_uq').on(t.shopId, t.id),
  uniqueIndex('products_shop_lower_sku_uq').on(t.shopId, sql`lower(${t.sku})`),
  uniqueIndex('products_shop_barcode_uq').on(t.shopId, t.barcode).where(sql`${t.barcode} <> ''`),
  foreignKey({ columns: [t.shopId, t.categoryId], foreignColumns: [categories.shopId, categories.id] }),
  foreignKey({ columns: [t.shopId, t.unit], foreignColumns: [units.shopId, units.id] }),
  check('products_prices_nonneg', sql`${t.costPrice} >= 0 and ${t.salePrice} >= 0`),
])

/** Qoldiq partiyalar bo'yicha yuritiladi (yaroqlilik muddati, FEFO). */
export const stockBatches = pgTable('stock_batches', {
  id: id(),
  shopId: shopId(),
  productId: uuid('product_id').notNull(),
  location: locationEnum('location').notNull(),
  batchNo: text('batch_no').notNull(),
  quantity: qty('quantity'),
  expiryDate: date('expiry_date', { mode: 'string' }),
  receivedAt: at('received_at').notNull().defaultNow(),
}, (t) => [
  unique('stock_batches_shop_id_uq').on(t.shopId, t.id),
  foreignKey({ columns: [t.shopId, t.productId], foreignColumns: [products.shopId, products.id] }),
  index('stock_batches_lookup_idx').on(t.shopId, t.productId, t.location),
  // Bir xil partiya va muddat — bitta qator (qo'shilganda miqdor oshadi). null muddatlar ham bir xil hisoblanadi.
  unique('stock_batches_identity_uq').on(t.shopId, t.productId, t.location, t.batchNo, t.expiryDate).nullsNotDistinct(),
  // Qoldiq hech qachon manfiy bo'la olmaydi: parallel savdolarda ham baza o'zi himoya qiladi.
  check('stock_batches_qty_nonneg', sql`${t.quantity} >= 0`),
])

export const stockMovements = pgTable('stock_movements', {
  id: id(),
  shopId: shopId(),
  date: at('date').notNull().defaultNow(),
  productId: uuid('product_id').notNull(),
  location: locationEnum('location').notNull(),
  /** Ishorali miqdor: kirim (+), chiqim (−) */
  quantity: qty('quantity'),
  type: movementTypeEnum('type').notNull(),
  refId: text('ref_id').notNull().default(''),
  refNumber: text('ref_number').notNull().default(''),
  note: text('note').notNull().default(''),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.productId], foreignColumns: [products.shopId, products.id] }),
  index('stock_movements_product_idx').on(t.shopId, t.productId, t.date),
])

/* ----------------------------- Ombor hujjatlari ----------------------------- */

export const transfers = pgTable('transfers', {
  id: id(),
  shopId: shopId(),
  number: text('number').notNull(),
  fromLocation: locationEnum('from_location').notNull(),
  toLocation: locationEnum('to_location').notNull(),
  status: transferStatusEnum('status').notNull().default('draft'),
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
  sentAt: at('sent_at'),
  receivedAt: at('received_at'),
  cancelledAt: at('cancelled_at'),
  createdBy: uuid('created_by'),
}, (t) => [
  unique('transfers_shop_id_uq').on(t.shopId, t.id),
  unique('transfers_shop_number_uq').on(t.shopId, t.number),
  foreignKey({ columns: [t.shopId, t.createdBy], foreignColumns: [employees.shopId, employees.id] }),
  check('transfers_distinct_locations', sql`${t.fromLocation} <> ${t.toLocation}`),
])

export const transferItems = pgTable('transfer_items', {
  id: id(),
  shopId: shopId(),
  transferId: uuid('transfer_id').notNull(),
  productId: uuid('product_id').notNull(),
  quantity: qty('quantity'),
  allocations: jsonb('allocations').$type<AllocationJson>().notNull().default([]),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.transferId], foreignColumns: [transfers.shopId, transfers.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.shopId, t.productId], foreignColumns: [products.shopId, products.id] }),
  check('transfer_items_qty_pos', sql`${t.quantity} > 0`),
])

export const suppliers = pgTable('suppliers', {
  id: id(),
  shopId: shopId(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  address: text('address').notNull().default(''),
  note: text('note').notNull().default(''),
  status: entityStatusEnum('status').notNull().default('active'),
}, (t) => [
  unique('suppliers_shop_id_uq').on(t.shopId, t.id),
  uniqueIndex('suppliers_shop_lower_name_uq').on(t.shopId, sql`lower(${t.name})`),
])

export const stockDocs = pgTable('stock_docs', {
  id: id(),
  shopId: shopId(),
  number: text('number').notNull(),
  kind: stockDocKindEnum('kind').notNull(),
  date: at('date').notNull().defaultNow(),
  location: locationEnum('location').notNull(),
  supplierId: uuid('supplier_id'),
  note: text('note').notNull().default(''),
  createdBy: uuid('created_by'),
}, (t) => [
  unique('stock_docs_shop_id_uq').on(t.shopId, t.id),
  unique('stock_docs_shop_number_uq').on(t.shopId, t.number),
  foreignKey({ columns: [t.shopId, t.supplierId], foreignColumns: [suppliers.shopId, suppliers.id] }),
  foreignKey({ columns: [t.shopId, t.createdBy], foreignColumns: [employees.shopId, employees.id] }),
])

export const stockDocItems = pgTable('stock_doc_items', {
  id: id(),
  shopId: shopId(),
  docId: uuid('doc_id').notNull(),
  productId: uuid('product_id').notNull(),
  /** Kirim/qaytarish miqdori yoki inventarizatsiyada sanalgan miqdor */
  quantity: qty('quantity'),
  /** Inventarizatsiyada tizimdagi miqdor */
  expectedQty: numeric('expected_qty', { precision: 14, scale: 3, mode: 'number' }),
  expiryDate: date('expiry_date', { mode: 'string' }),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.docId], foreignColumns: [stockDocs.shopId, stockDocs.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.shopId, t.productId], foreignColumns: [products.shopId, products.id] }),
])

/* ----------------------------- Xaridlar ----------------------------- */

export const purchases = pgTable('purchases', {
  id: id(),
  shopId: shopId(),
  number: text('number').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  date: at('date').notNull().defaultNow(),
  total: money('total'),
  status: purchaseStatusEnum('status').notNull().default('draft'),
  note: text('note').notNull().default(''),
}, (t) => [
  unique('purchases_shop_id_uq').on(t.shopId, t.id),
  unique('purchases_shop_number_uq').on(t.shopId, t.number),
  foreignKey({ columns: [t.shopId, t.supplierId], foreignColumns: [suppliers.shopId, suppliers.id] }),
  check('purchases_total_nonneg', sql`${t.total} >= 0`),
])

export const purchaseItems = pgTable('purchase_items', {
  id: id(),
  shopId: shopId(),
  purchaseId: uuid('purchase_id').notNull(),
  productId: uuid('product_id').notNull(),
  quantity: qty('quantity'),
  costPrice: money('cost_price'),
  expiryDate: date('expiry_date', { mode: 'string' }),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.purchaseId], foreignColumns: [purchases.shopId, purchases.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.shopId, t.productId], foreignColumns: [products.shopId, products.id] }),
  check('purchase_items_qty_pos', sql`${t.quantity} > 0`),
])

export const supplierPayments = pgTable('supplier_payments', {
  id: id(),
  shopId: shopId(),
  purchaseId: uuid('purchase_id').notNull(),
  date: at('date').notNull().defaultNow(),
  amount: money('amount'),
  note: text('note').notNull().default(''),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.purchaseId], foreignColumns: [purchases.shopId, purchases.id] }).onDelete('cascade'),
  check('supplier_payments_amount_pos', sql`${t.amount} > 0`),
])

/* ----------------------------- Mijozlar va savdo ----------------------------- */

export const customers = pgTable('customers', {
  id: id(),
  shopId: shopId(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  address: text('address').notNull().default(''),
  note: text('note').notNull().default(''),
  status: entityStatusEnum('status').notNull().default('active'),
  createdAt: createdAt(),
}, (t) => [
  unique('customers_shop_id_uq').on(t.shopId, t.id),
  // Telefon raqami (faqat raqamlar bo'yicha) do'kon ichida takrorlanmaydi
  uniqueIndex('customers_shop_phone_digits_uq').on(t.shopId, sql`regexp_replace(${t.phone}, '[^0-9]', '', 'g')`),
])

export const customerNotes = pgTable('customer_notes', {
  id: id(),
  shopId: shopId(),
  customerId: uuid('customer_id').notNull(),
  date: at('date').notNull().defaultNow(),
  text: text('text').notNull(),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.customerId], foreignColumns: [customers.shopId, customers.id] }).onDelete('cascade'),
])

export const sales = pgTable('sales', {
  id: id(),
  shopId: shopId(),
  number: text('number').notNull(),
  date: at('date').notNull().defaultNow(),
  customerId: uuid('customer_id'),
  cashierId: uuid('cashier_id').notNull(),
  subtotal: money('subtotal'),
  discount: money('discount'),
  /** Savdo summasi (chegirmadan keyin) */
  total: money('total'),
  paidCash: money('paid_cash'),
  paidCard: money('paid_card'),
  /** Nasiyaga qoldirilgan summa */
  debtAmount: money('debt_amount'),
  status: saleStatusEnum('status').notNull().default('completed'),
  note: text('note').notNull().default(''),
  cancelledAt: at('cancelled_at'),
  cancelReason: text('cancel_reason').notNull().default(''),
}, (t) => [
  unique('sales_shop_id_uq').on(t.shopId, t.id),
  unique('sales_shop_number_uq').on(t.shopId, t.number),
  foreignKey({ columns: [t.shopId, t.customerId], foreignColumns: [customers.shopId, customers.id] }),
  foreignKey({ columns: [t.shopId, t.cashierId], foreignColumns: [employees.shopId, employees.id] }),
  index('sales_shop_date_idx').on(t.shopId, t.date),
  index('sales_shop_customer_idx').on(t.shopId, t.customerId),
  // Pul balansi baza darajasida ham tekshiriladi: jami = naqd + karta + nasiya.
  check('sales_balance', sql`${t.total} = ${t.paidCash} + ${t.paidCard} + ${t.debtAmount} and ${t.total} = ${t.subtotal} - ${t.discount}`),
  check('sales_nonneg', sql`${t.subtotal} >= 0 and ${t.discount} >= 0 and ${t.paidCash} >= 0 and ${t.paidCard} >= 0 and ${t.debtAmount} >= 0`),
  // Nasiya faqat mijozga yoziladi
  check('sales_debt_needs_customer', sql`${t.debtAmount} = 0 or ${t.customerId} is not null`),
])

export const saleItems = pgTable('sale_items', {
  id: id(),
  shopId: shopId(),
  saleId: uuid('sale_id').notNull(),
  productId: uuid('product_id').notNull(),
  /** Savdo paytidagi nom va birlik (keyin o'zgarsa ham chek o'zgarmaydi) */
  name: text('name').notNull(),
  unit: text('unit').notNull(),
  quantity: qty('quantity'),
  unitPrice: money('unit_price'),
  /** Savdo paytidagi tannarx (yalpi foyda hisobi uchun) */
  costPrice: money('cost_price'),
  total: money('total'),
  allocations: jsonb('allocations').$type<AllocationJson>().notNull().default([]),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.saleId], foreignColumns: [sales.shopId, sales.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.shopId, t.productId], foreignColumns: [products.shopId, products.id] }),
  index('sale_items_sale_idx').on(t.shopId, t.saleId),
  check('sale_items_qty_pos', sql`${t.quantity} > 0`),
])

export const debts = pgTable('debts', {
  id: id(),
  shopId: shopId(),
  customerId: uuid('customer_id').notNull(),
  saleId: uuid('sale_id').notNull(),
  saleNumber: text('sale_number').notNull(),
  date: at('date').notNull().defaultNow(),
  dueDate: date('due_date', { mode: 'string' }).notNull(),
  amount: money('amount'),
  paid: money('paid'),
  state: debtStateEnum('state').notNull().default('active'),
}, (t) => [
  unique('debts_shop_id_uq').on(t.shopId, t.id),
  foreignKey({ columns: [t.shopId, t.customerId], foreignColumns: [customers.shopId, customers.id] }),
  foreignKey({ columns: [t.shopId, t.saleId], foreignColumns: [sales.shopId, sales.id] }),
  index('debts_shop_customer_idx').on(t.shopId, t.customerId),
  check('debts_amounts', sql`${t.amount} > 0 and ${t.paid} >= 0 and ${t.paid} <= ${t.amount}`),
])

/** Mijozdan amalda kelib tushgan pul. Tushum hisobi shu jadvaldan olinadi. */
export const payments = pgTable('payments', {
  id: id(),
  shopId: shopId(),
  date: at('date').notNull().defaultNow(),
  customerId: uuid('customer_id'),
  saleId: uuid('sale_id').notNull(),
  debtId: uuid('debt_id'),
  kind: paymentKindEnum('kind').notNull(),
  method: payMethodEnum('method').notNull(),
  amount: money('amount'),
  note: text('note').notNull().default(''),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.customerId], foreignColumns: [customers.shopId, customers.id] }),
  foreignKey({ columns: [t.shopId, t.saleId], foreignColumns: [sales.shopId, sales.id] }),
  foreignKey({ columns: [t.shopId, t.debtId], foreignColumns: [debts.shopId, debts.id] }),
  index('payments_shop_date_idx').on(t.shopId, t.date),
  check('payments_amount_pos', sql`${t.amount} > 0`),
])

/* ----------------------------- Xarajat va oylik ----------------------------- */

export const expenses = pgTable('expenses', {
  id: id(),
  shopId: shopId(),
  date: date('date', { mode: 'string' }).notNull(),
  category: expenseCategoryEnum('category').notNull(),
  amount: money('amount'),
  note: text('note').notNull().default(''),
  employeeId: uuid('employee_id'),
}, (t) => [
  foreignKey({ columns: [t.shopId, t.employeeId], foreignColumns: [employees.shopId, employees.id] }),
  index('expenses_shop_date_idx').on(t.shopId, t.date),
  check('expenses_amount_pos', sql`${t.amount} > 0`),
])

export const payrollRecords = pgTable('payroll_records', {
  id: id(),
  shopId: shopId(),
  employeeId: uuid('employee_id').notNull(),
  /** YYYY-MM */
  period: text('period').notNull(),
  baseSalary: money('base_salary'),
  bonus: money('bonus'),
  deduction: money('deduction'),
  advance: money('advance'),
  /** Tasdiqlangandan keyin amalda to'langan summa */
  paid: money('paid'),
  status: payrollStatusEnum('status').notNull().default('draft'),
  approvedAt: at('approved_at'),
  paidAt: at('paid_at'),
  note: text('note').notNull().default(''),
}, (t) => [
  unique('payroll_shop_employee_period_uq').on(t.shopId, t.employeeId, t.period),
  foreignKey({ columns: [t.shopId, t.employeeId], foreignColumns: [employees.shopId, employees.id] }),
  check('payroll_period_format', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  check('payroll_nonneg', sql`${t.baseSalary} >= 0 and ${t.bonus} >= 0 and ${t.deduction} >= 0 and ${t.advance} >= 0 and ${t.paid} >= 0`),
])

/** RLS yoqiladigan, `shop_id` ustunli barcha jadvallar. Yangi jadval qo'shsangiz — shu ro'yxatga ham qo'shing. */
export const TENANT_TABLES = [
  'employees',
  'memberships',
  'counters',
  'audit_log',
  'units',
  'payment_methods',
  'categories',
  'products',
  'stock_batches',
  'stock_movements',
  'transfers',
  'transfer_items',
  'suppliers',
  'stock_docs',
  'stock_doc_items',
  'purchases',
  'purchase_items',
  'supplier_payments',
  'customers',
  'customer_notes',
  'sales',
  'sale_items',
  'debts',
  'payments',
  'expenses',
  'payroll_records',
] as const
