import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { protect, requireAuth } from '../auth/guard.js'
import { createMutate } from './mutate.js'
import type { Module } from '../auth/permissions.js'
import { eq } from 'drizzle-orm'
import { run, type Deps } from '../context.js'
import { saleItems, sales } from '../db/schema.js'
import { createCategory, createProduct, categoryInput, deleteCategory, productInput, renameCategory, setProductStatus, updateProduct } from '../domain/catalog.js'
import {
  auditInput,
  cancelTransfer,
  createAudit,
  createStockReceipt,
  createStockReturn,
  createTransfer,
  receiveTransfer,
  sendTransfer,
  stockReceiptInput,
  stockReturnInput,
  transferInput,
} from '../domain/inventory.js'
import { mapCategory, mapCustomer, mapProduct, mapSale } from '../domain/mappers.js'
import {
  addCustomerNote,
  cancelSale,
  cancelSaleInput,
  createCustomer,
  createSale,
  customerInput,
  debtPaymentInput,
  payCustomerDebts,
  payDebt,
  saleInput,
  setCustomerStatus,
  updateCustomer,
} from '../domain/sales.js'
import { buildSnapshot } from '../domain/snapshot.js'
import { parse } from '../errors.js'

const idParams = z.object({ id: z.uuid('Identifikator noto‘g‘ri') })
const statusBody = z.object({ status: z.enum(['active', 'archived']) })
const noteBody = z.object({ text: z.string().trim().min(1, 'Izoh matnini kiriting').max(1000) })

export function operationRoutes(app: FastifyInstance, deps: Deps) {
  const mutate = createMutate(deps)

  const guard = (module: Module) => ({ preHandler: protect(deps, { module, need: 'full' }) })

  /* ----- O'qish: rolga qarab filtrlangan butun holat (hozircha frontend `loadAll` o'rniga) ----- */
  app.get('/snapshot', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request)
    return run(deps, { shopId: auth.shopId }, (tx) => buildSnapshot(tx, auth.shopId, auth.role))
  })

  /* ----- Kategoriyalar va mahsulotlar ----- */
  app.post('/categories', guard('products'), async (request, reply) => {
    const { name } = parse(categoryInput, request.body)
    const category = await mutate(request, { action: 'category.create', entity: 'category' }, (tx, a) => createCategory(tx, a.shopId, name))
    reply.code(201)
    return { category: mapCategory(category) }
  })
  app.patch('/categories/:id', guard('products'), async (request) => {
    const { id } = parse(idParams, request.params)
    const { name } = parse(categoryInput, request.body)
    return { category: mapCategory(await mutate(request, { action: 'category.rename', entity: 'category' }, (tx, a) => renameCategory(tx, a.shopId, id, name))) }
  })
  app.delete('/categories/:id', guard('products'), async (request) => {
    const { id } = parse(idParams, request.params)
    await mutate(request, { action: 'category.delete', entity: 'category' }, (tx, a) => deleteCategory(tx, a.shopId, id))
    return { ok: true }
  })

  app.post('/products', guard('products'), async (request, reply) => {
    const input = parse(productInput, request.body)
    const product = await mutate(request, { action: 'product.create', entity: 'product' }, (tx, a) => createProduct(tx, a.shopId, a.now, input))
    reply.code(201)
    return { product: mapProduct(product) }
  })
  app.put('/products/:id', guard('products'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(productInput, request.body)
    return { product: mapProduct(await mutate(request, { action: 'product.update', entity: 'product' }, (tx, a) => updateProduct(tx, a.shopId, id, input))) }
  })
  app.patch('/products/:id/status', guard('products'), async (request) => {
    const { id } = parse(idParams, request.params)
    const { status } = parse(statusBody, request.body)
    await mutate(request, { action: `product.${status}`, entity: 'product' }, (tx, a) => setProductStatus(tx, a.shopId, id, status))
    return { ok: true }
  })

  /* ----- Ombor: o'tkazma va hujjatlar ----- */
  app.post('/transfers', guard('inventory'), async (request, reply) => {
    const input = parse(transferInput, request.body)
    const id = await mutate(request, { action: 'transfer.create', entity: 'transfer' }, (tx, a) => createTransfer(tx, a, input))
    reply.code(201)
    return { id }
  })
  for (const [path, action, fn] of [
    ['send', 'transfer.send', sendTransfer],
    ['receive', 'transfer.receive', receiveTransfer],
    ['cancel', 'transfer.cancel', cancelTransfer],
  ] as const) {
    app.post(`/transfers/:id/${path}`, guard('inventory'), async (request) => {
      const { id } = parse(idParams, request.params)
      await mutate(request, { action, entity: 'transfer' }, (tx, a) => fn(tx, a, id))
      return { ok: true }
    })
  }
  app.post('/stock/receipts', guard('inventory'), async (request, reply) => {
    const input = parse(stockReceiptInput, request.body)
    const id = await mutate(request, { action: 'stock.receipt', entity: 'stock_doc' }, (tx, a) => createStockReceipt(tx, a, input))
    reply.code(201)
    return { id }
  })
  app.post('/stock/returns', guard('inventory'), async (request, reply) => {
    const input = parse(stockReturnInput, request.body)
    const id = await mutate(request, { action: 'stock.return', entity: 'stock_doc' }, (tx, a) => createStockReturn(tx, a, input))
    reply.code(201)
    return { id }
  })
  app.post('/stock/audits', guard('inventory'), async (request, reply) => {
    const input = parse(auditInput, request.body)
    const id = await mutate(request, { action: 'stock.audit', entity: 'stock_doc' }, (tx, a) => createAudit(tx, a, input))
    reply.code(201)
    return { id }
  })

  /* ----- Mijozlar ----- */
  app.post('/customers', guard('customers'), async (request, reply) => {
    const input = parse(customerInput, request.body)
    const customer = await mutate(request, { action: 'customer.create', entity: 'customer' }, (tx, a) => createCustomer(tx, a.shopId, a.now, input))
    reply.code(201)
    return { customer: mapCustomer(customer, []) }
  })
  app.put('/customers/:id', guard('customers'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(customerInput, request.body)
    const customer = await mutate(request, { action: 'customer.update', entity: 'customer' }, (tx, a) => updateCustomer(tx, a.shopId, id, input))
    return { customer: mapCustomer(customer, []) }
  })
  app.patch('/customers/:id/status', guard('customers'), async (request) => {
    const { id } = parse(idParams, request.params)
    const { status } = parse(statusBody, request.body)
    await mutate(request, { action: `customer.${status}`, entity: 'customer' }, (tx, a) => setCustomerStatus(tx, a.shopId, id, status))
    return { ok: true }
  })
  app.post('/customers/:id/notes', guard('customers'), async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const { text } = parse(noteBody, request.body)
    await mutate(request, { action: 'customer.note', entity: 'customer' }, (tx, a) => addCustomerNote(tx, a.shopId, a.now, id, text))
    reply.code(201)
    return { ok: true }
  })

  /* ----- Savdo va nasiya ----- */
  app.post('/sales', guard('sales'), async (request, reply) => {
    const input = parse(saleInput, request.body)
    const id = await mutate(request, { action: 'sale.create', entity: 'sale' }, (tx, a) => createSale(tx, a, input))
    reply.code(201)
    // Chek (kvitansiya) ko'rsatish uchun to'liq savdo qaytariladi
    const sale = await run(deps, { shopId: requireAuth(request).shopId }, async (tx) => {
      const [row] = await tx.select().from(sales).where(eq(sales.id, id))
      const items = await tx.select().from(saleItems).where(eq(saleItems.saleId, id))
      return mapSale(row!, items)
    })
    return { id, sale }
  })
  app.post('/sales/:id/cancel', guard('sales'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(cancelSaleInput, request.body)
    await mutate(request, { action: `sale.${input.kind}`, entity: 'sale' }, (tx, a) => cancelSale(tx, a, id, input))
    return { ok: true }
  })
  app.post('/debts/:id/payments', guard('debts'), async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const input = parse(debtPaymentInput, request.body)
    await mutate(request, { action: 'debt.payment', entity: 'debt' }, (tx, a) => payDebt(tx, a, id, input))
    reply.code(201)
    return { ok: true }
  })
  app.post('/customers/:id/payments', guard('debts'), async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const input = parse(debtPaymentInput, request.body)
    await mutate(request, { action: 'customer.payment', entity: 'customer' }, (tx, a) => payCustomerDebts(tx, a, id, input))
    reply.code(201)
    return { ok: true }
  })
}
