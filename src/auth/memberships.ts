import { eq } from 'drizzle-orm'
import { run, type Deps } from '../context.js'
import { employees, memberships } from '../db/schema.js'
import type { Role } from './permissions.js'

export interface ActiveMembership {
  shopId: string
  role: Role
  employeeId: string | null
}

/**
 * Foydalanuvchining kirish huquqi bor do'konlari. Nofaol (ishdan bo'shatilgan) xodimning a'zoligi kirish huquqini
 * bermaydi. Xodim yozuvi RLS tufayli faqat o'z do'koni kontekstida ko'rinadi, shuning uchun har a'zolik o'z doirasida tekshiriladi.
 */
export async function loadActiveMemberships(deps: Deps, userId: string): Promise<ActiveMembership[]> {
  const rows = await run(deps, { userId }, (tx) =>
    tx
      .select({ shopId: memberships.shopId, role: memberships.role, employeeId: memberships.employeeId })
      .from(memberships)
      .where(eq(memberships.userId, userId)),
  )
  const checked = await Promise.all(
    rows.map(async (row) => {
      if (!row.employeeId) return row
      const [employee] = await run(deps, { shopId: row.shopId }, (tx) =>
        tx.select({ active: employees.active }).from(employees).where(eq(employees.id, row.employeeId!)),
      )
      return employee?.active ? row : null
    }),
  )
  return checked.filter((row): row is ActiveMembership => row !== null)
}
