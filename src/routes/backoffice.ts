import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { protect } from '../auth/guard.js'
import { hashPassword } from '../auth/password.js'
import type { Module } from '../auth/permissions.js'
import type { Deps } from '../context.js'
import { mapEmployee, mapExpense, mapPayroll, mapSupplier } from '../domain/mappers.js'
import {
  createEmployeeLogin,
  employeeInput,
  employeeLoginInput,
  employeePasswordInput,
  resetEmployeePassword,
  revokeEmployeeLogin,
  expenseInput,
  generatePayrollInput,
  payrollPaymentInput,
  payrollUpdateInput,
  settingsInput,
  approvePayroll,
  createEmployee,
  createExpense,
  deleteExpense,
  generatePayroll,
  payPayroll,
  updateEmployee,
  updateExpense,
  updatePayroll,
  updateSettings,
} from '../domain/people.js'
import {
  cancelPurchase,
  confirmPurchase,
  createPurchase,
  createSupplier,
  paySupplier,
  purchaseInput,
  setSupplierStatus,
  supplierInput,
  supplierPaymentInput,
  updateSupplier,
} from '../domain/purchases.js'
import { AppError, isUniqueViolation, parse } from '../errors.js'
import { createMutate } from './mutate.js'

const idParams = z.object({ id: z.uuid('Identifikator noto‘g‘ri') })
const statusBody = z.object({ status: z.enum(['active', 'archived']) })

/** Xaridlar, yetkazib beruvchilar, xarajat, xodim, oylik va sozlamalar. */
export function backofficeRoutes(app: FastifyInstance, deps: Deps) {
  const mutate = createMutate(deps)
  const guard = (module: Module) => ({ preHandler: protect(deps, { module, need: 'full' }) })

  /* ----- Yetkazib beruvchilar ----- */
  app.post('/suppliers', guard('suppliers'), async (request, reply) => {
    const input = parse(supplierInput, request.body)
    const supplier = await mutate(request, { action: 'supplier.create', entity: 'supplier' }, (tx, a) => createSupplier(tx, a.shopId, input))
    reply.code(201)
    return { supplier: mapSupplier(supplier) }
  })
  app.put('/suppliers/:id', guard('suppliers'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(supplierInput, request.body)
    return { supplier: mapSupplier(await mutate(request, { action: 'supplier.update', entity: 'supplier' }, (tx, a) => updateSupplier(tx, a.shopId, id, input))) }
  })
  app.patch('/suppliers/:id/status', guard('suppliers'), async (request) => {
    const { id } = parse(idParams, request.params)
    const { status } = parse(statusBody, request.body)
    await mutate(request, { action: `supplier.${status}`, entity: 'supplier' }, (tx, a) => setSupplierStatus(tx, a.shopId, id, status))
    return { ok: true }
  })

  /* ----- Xaridlar ----- */
  app.post('/purchases', guard('purchases'), async (request, reply) => {
    const input = parse(purchaseInput, request.body)
    const id = await mutate(request, { action: 'purchase.create', entity: 'purchase' }, (tx, a) => createPurchase(tx, a, deps.config.timezone, input))
    reply.code(201)
    return { id }
  })
  app.post('/purchases/:id/confirm', guard('purchases'), async (request) => {
    const { id } = parse(idParams, request.params)
    await mutate(request, { action: 'purchase.confirm', entity: 'purchase' }, (tx, a) => confirmPurchase(tx, a, id))
    return { ok: true }
  })
  app.post('/purchases/:id/cancel', guard('purchases'), async (request) => {
    const { id } = parse(idParams, request.params)
    await mutate(request, { action: 'purchase.cancel', entity: 'purchase' }, (tx, a) => cancelPurchase(tx, a, id))
    return { ok: true }
  })
  app.post('/purchases/:id/payments', guard('purchases'), async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const input = parse(supplierPaymentInput, request.body)
    await mutate(request, { action: 'purchase.payment', entity: 'purchase' }, (tx, a) => paySupplier(tx, a, id, input))
    reply.code(201)
    return { ok: true }
  })

  /* ----- Xarajatlar ----- */
  app.post('/expenses', guard('expenses'), async (request, reply) => {
    const input = parse(expenseInput, request.body)
    const expense = await mutate(request, { action: 'expense.create', entity: 'expense' }, (tx, a) => createExpense(tx, a.shopId, input))
    reply.code(201)
    return { expense: mapExpense(expense) }
  })
  app.put('/expenses/:id', guard('expenses'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(expenseInput, request.body)
    return { expense: mapExpense(await mutate(request, { action: 'expense.update', entity: 'expense' }, (tx, a) => updateExpense(tx, a.shopId, id, input))) }
  })
  app.delete('/expenses/:id', guard('expenses'), async (request) => {
    const { id } = parse(idParams, request.params)
    await mutate(request, { action: 'expense.delete', entity: 'expense', keep: true }, (tx, a) => deleteExpense(tx, a.shopId, id))
    return { ok: true }
  })

  /* ----- Xodimlar va oylik ----- */
  app.post('/employees', guard('employees'), async (request, reply) => {
    const input = parse(employeeInput, request.body)
    const employee = await mutate(request, { action: 'employee.create', entity: 'employee' }, (tx, a) => createEmployee(tx, a.shopId, input))
    reply.code(201)
    return { employee: mapEmployee(employee) }
  })
  app.put('/employees/:id', guard('employees'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(employeeInput, request.body)
    const employee = await mutate(request, { action: 'employee.update', entity: 'employee' }, (tx, a) => updateEmployee(tx, a.shopId, a.employeeId, id, input))
    return { employee: mapEmployee(employee) }
  })

  /* Xodimning tizimga kirish huquqi: egasi email/parol beradi, parolni yangilaydi yoki huquqni olib tashlaydi. */
  app.post('/employees/:id/login', guard('employees'), async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const input = parse(employeeLoginInput, request.body)
    const passwordHash = await hashPassword(input.password)
    try {
      await mutate(request, { action: 'employee.login.create', entity: 'employee' }, (tx, a) => createEmployeeLogin(tx, a.shopId, id, input.email, passwordHash))
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError(409, 'email_taken', 'Bu email bilan hisob allaqachon mavjud')
      throw error
    }
    reply.code(201)
    return { ok: true }
  })
  app.put('/employees/:id/login', guard('employees'), async (request) => {
    const { id } = parse(idParams, request.params)
    const { password } = parse(employeePasswordInput, request.body)
    const passwordHash = await hashPassword(password)
    await mutate(request, { action: 'employee.login.password', entity: 'employee' }, (tx, a) => resetEmployeePassword(tx, a, id, passwordHash))
    return { ok: true }
  })
  app.delete('/employees/:id/login', guard('employees'), async (request) => {
    const { id } = parse(idParams, request.params)
    await mutate(request, { action: 'employee.login.revoke', entity: 'employee' }, (tx, a) => revokeEmployeeLogin(tx, a, id))
    return { ok: true }
  })

  app.post('/payroll/generate', guard('payroll'), async (request, reply) => {
    const { period } = parse(generatePayrollInput, request.body)
    const created = await mutate(request, { action: 'payroll.generate', entity: 'payroll' }, (tx, a) => generatePayroll(tx, a.shopId, period))
    reply.code(201)
    return { created }
  })
  app.patch('/payroll/:id', guard('payroll'), async (request) => {
    const { id } = parse(idParams, request.params)
    const input = parse(payrollUpdateInput, request.body)
    return { record: mapPayroll(await mutate(request, { action: 'payroll.update', entity: 'payroll' }, (tx, a) => updatePayroll(tx, a.shopId, id, input))) }
  })
  app.post('/payroll/:id/approve', guard('payroll'), async (request) => {
    const { id } = parse(idParams, request.params)
    await mutate(request, { action: 'payroll.approve', entity: 'payroll' }, (tx, a) => approvePayroll(tx, a, id))
    return { ok: true }
  })
  app.post('/payroll/:id/payments', guard('payroll'), async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const input = parse(payrollPaymentInput, request.body)
    await mutate(request, { action: 'payroll.payment', entity: 'payroll' }, (tx, a) => payPayroll(tx, a, id, input))
    reply.code(201)
    return { ok: true }
  })

  /* ----- Sozlamalar (do'kon, o'lchov birliklari, to'lov turlari) ----- */
  app.patch('/settings', guard('settings'), async (request) => {
    const input = parse(settingsInput, request.body)
    await mutate(request, { action: 'settings.update', entity: 'settings' }, (tx, a) => updateSettings(tx, a.shopId, input))
    return { ok: true }
  })
}
