import type { ZodType } from 'zod'

/** Mijozga qaytariladigan, xavfsiz xato: `{ error: { code, message } }`. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message)
  }
}

export const unauthorized = () => new AppError(401, 'unauthorized', 'Tizimga kiring')
export const forbidden = () => new AppError(403, 'forbidden', 'Bu amal uchun ruxsat yo‘q')

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (result.success) return result.data
  const fields: Record<string, string> = {}
  for (const issue of result.error.issues) fields[issue.path.join('.') || '_'] ??= issue.message
  throw new AppError(400, 'validation', 'Ma’lumotlar noto‘g‘ri to‘ldirilgan', fields)
}

export function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } } | null)
  return code?.code === '23505' || code?.cause?.code === '23505'
}

/** Biznes qoidasi buzilganda (masalan, qoldiq yetarli emas): 422 va tushunarli xabar. */
export class DomainError extends AppError {
  constructor(message: string) {
    super(422, 'rule_violation', message)
  }
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DomainError(message)
}

export const notFound = (what: string) => new AppError(404, 'not_found', `${what} topilmadi`)
