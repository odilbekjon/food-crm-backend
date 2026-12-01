import type * as s from '../db/schema.js'

/**
 * Baza qatorlarini frontend `Database` turlariga (src/types/index.ts) moslab o'giradi.
 * Frontend hozirgi shaklda ishlashda davom etishi uchun maydon nomlari saqlangan.
 */
type Row<T extends { $inferSelect: unknown }> = T['$inferSelect']

const iso = (date: Date | null): string | null => (date ? date.toISOString() : null)

export const mapCategory = (r: Row<typeof s.categories>) => ({ id: r.id, name: r.name })

export const mapProduct = (r: Row<typeof s.products>) => ({
  id: r.id,
  name: r.name,
  sku: r.sku,
  barcode: r.barcode,
  categoryId: r.categoryId,
  unit: r.unit,
  costPrice: r.costPrice,
  salePrice: r.salePrice,
  minStock: r.minStock,
  shelfLifeDays: r.shelfLifeDays,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
})

export const mapBatch = (r: Row<typeof s.stockBatches>) => ({
  id: r.id,
  productId: r.productId,
  locationId: r.location,
  batchNo: r.batchNo,
  quantity: r.quantity,
  expiryDate: r.expiryDate,
  receivedAt: r.receivedAt.toISOString(),
})

export const mapMovement = (r: Row<typeof s.stockMovements>) => ({
  id: r.id,
  date: r.date.toISOString(),
  productId: r.productId,
  locationId: r.location,
  quantity: r.quantity,
  type: r.type,
  refId: r.refId,
  refNumber: r.refNumber,
  note: r.note,
})

export const mapTransfer = (r: Row<typeof s.transfers>, items: Array<Row<typeof s.transferItems>>) => ({
  id: r.id,
  number: r.number,
  from: r.fromLocation,
  to: r.toLocation,
  status: r.status,
  items: items.map((item) => ({ productId: item.productId, quantity: item.quantity, allocations: item.allocations })),
  note: r.note,
  createdAt: r.createdAt.toISOString(),
  sentAt: iso(r.sentAt),
  receivedAt: iso(r.receivedAt),
  cancelledAt: iso(r.cancelledAt),
  createdBy: r.createdBy ?? '',
})

export const mapStockDoc = (r: Row<typeof s.stockDocs>, items: Array<Row<typeof s.stockDocItems>>) => ({
  id: r.id,
  number: r.number,
  kind: r.kind,
  date: r.date.toISOString(),
  locationId: r.location,
  supplierId: r.supplierId,
  note: r.note,
  items: items.map((item) => ({
    productId: item.productId,
    quantity: item.quantity,
    expectedQty: item.expectedQty,
    expiryDate: item.expiryDate,
  })),
  createdBy: r.createdBy ?? '',
})

export const mapSupplier = (r: Row<typeof s.suppliers>) => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  address: r.address,
  note: r.note,
  status: r.status,
})

export const mapPurchase = (
  r: Row<typeof s.purchases>,
  items: Array<Row<typeof s.purchaseItems>>,
  payments: Array<Row<typeof s.supplierPayments>>,
) => ({
  id: r.id,
  number: r.number,
  supplierId: r.supplierId,
  date: r.date.toISOString(),
  items: items.map((item) => ({
    productId: item.productId,
    quantity: item.quantity,
    costPrice: item.costPrice,
    expiryDate: item.expiryDate,
  })),
  total: r.total,
  payments: payments.map((p) => ({ id: p.id, date: p.date.toISOString(), amount: p.amount, note: p.note })),
  status: r.status,
  note: r.note,
})

export const mapCustomer = (r: Row<typeof s.customers>, notes: Array<Row<typeof s.customerNotes>>) => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  address: r.address,
  note: r.note,
  notes: notes.map((n) => ({ id: n.id, date: n.date.toISOString(), text: n.text })),
  status: r.status,
  createdAt: r.createdAt.toISOString(),
})

export const mapSale = (r: Row<typeof s.sales>, items: Array<Row<typeof s.saleItems>>) => ({
  id: r.id,
  number: r.number,
  date: r.date.toISOString(),
  customerId: r.customerId,
  cashierId: r.cashierId,
  items: items.map((item) => ({
    productId: item.productId,
    name: item.name,
    unit: item.unit,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    costPrice: item.costPrice,
    total: item.total,
    allocations: item.allocations,
  })),
  subtotal: r.subtotal,
  discount: r.discount,
  total: r.total,
  paidCash: r.paidCash,
  paidCard: r.paidCard,
  debtAmount: r.debtAmount,
  status: r.status,
  note: r.note,
  cancelledAt: iso(r.cancelledAt),
  cancelReason: r.cancelReason,
})

export const mapPayment = (r: Row<typeof s.payments>) => ({
  id: r.id,
  date: r.date.toISOString(),
  customerId: r.customerId,
  saleId: r.saleId,
  debtId: r.debtId,
  kind: r.kind,
  method: r.method,
  amount: r.amount,
  note: r.note,
})

export const mapDebt = (r: Row<typeof s.debts>) => ({
  id: r.id,
  customerId: r.customerId,
  saleId: r.saleId,
  saleNumber: r.saleNumber,
  date: r.date.toISOString(),
  dueDate: r.dueDate,
  amount: r.amount,
  paid: r.paid,
  state: r.state,
})

export const mapExpense = (r: Row<typeof s.expenses>) => ({
  id: r.id,
  date: r.date,
  category: r.category,
  amount: r.amount,
  note: r.note,
  employeeId: r.employeeId ?? '',
})

export const mapEmployee = (r: Row<typeof s.employees>, account: { email: string } | null = null) => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  position: r.position,
  role: r.role,
  hireDate: r.hireDate,
  salaryType: r.salaryType,
  salary: r.salary,
  status: r.active ? ('active' as const) : ('inactive' as const),
  /** Tizimga kirish huquqi (email); faqat xodimlarni ko'ra oladigan rollarga beriladi */
  account,
})

export const mapPayroll = (r: Row<typeof s.payrollRecords>) => ({
  id: r.id,
  employeeId: r.employeeId,
  period: r.period,
  baseSalary: r.baseSalary,
  bonus: r.bonus,
  deduction: r.deduction,
  advance: r.advance,
  paid: r.paid,
  status: r.status,
  approvedAt: iso(r.approvedAt),
  paidAt: iso(r.paidAt),
  note: r.note,
})
