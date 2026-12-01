/**
 * Rol ruxsatlari. Frontend'dagi `src/lib/permissions.ts` bilan bir xil jadval; farqi — bu yerda
 * ruxsatni SERVER tekshiradi (tugmani yashirish xavfsizlik emas).
 */
export type Role = 'owner' | 'manager' | 'cashier' | 'storekeeper' | 'accountant'

export const MODULES = [
  'dashboard', 'sales', 'products', 'inventory', 'purchases', 'suppliers', 'customers',
  'debts', 'expenses', 'employees', 'payroll', 'reports', 'settings',
] as const
export type Module = (typeof MODULES)[number]
export type Access = 'full' | 'view' | 'none'

const ALL_FULL = Object.fromEntries(MODULES.map((module) => [module, 'full'])) as Record<Module, Access>

export const ROLE_ACCESS: Record<Role, Record<Module, Access>> = {
  owner: ALL_FULL,
  manager: { ...ALL_FULL, employees: 'view', payroll: 'view', settings: 'view' },
  cashier: {
    dashboard: 'none', sales: 'full', products: 'view', inventory: 'none', purchases: 'none', suppliers: 'none',
    customers: 'full', debts: 'full', expenses: 'none', employees: 'none', payroll: 'none', reports: 'none', settings: 'none',
  },
  storekeeper: {
    dashboard: 'view', sales: 'none', products: 'full', inventory: 'full', purchases: 'full', suppliers: 'full',
    customers: 'none', debts: 'none', expenses: 'none', employees: 'none', payroll: 'none', reports: 'view', settings: 'none',
  },
  accountant: {
    dashboard: 'view', sales: 'view', products: 'view', inventory: 'view', purchases: 'view', suppliers: 'view',
    customers: 'view', debts: 'full', expenses: 'full', employees: 'view', payroll: 'full', reports: 'full', settings: 'none',
  },
}

export function can(role: Role, module: Module, need: Exclude<Access, 'none'>): boolean {
  const level = ROLE_ACCESS[role][module]
  return need === 'view' ? level !== 'none' : level === 'full'
}
