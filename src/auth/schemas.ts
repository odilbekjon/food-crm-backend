import { z } from 'zod'

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email manzilni to‘g‘ri kiriting')

export const phoneSchema = z
  .string()
  .trim()
  .refine((value) => /^\+?[\d\s()-]+$/.test(value) && value.replace(/\D/g, '').length >= 9 && value.replace(/\D/g, '').length <= 12, {
    message: 'Telefon raqamini to‘g‘ri kiriting, masalan +998 90 123 45 67',
  })

/** Kamida 8 ta belgi, kamida bitta harf va bitta raqam. */
export const newPasswordSchema = z
  .string()
  .min(8, 'Parol kamida 8 ta belgi, harf va raqamdan iborat bo‘lsin')
  .max(128, 'Parol juda uzun')
  .regex(/\p{L}/u, 'Parol kamida 8 ta belgi, harf va raqamdan iborat bo‘lsin')
  .regex(/\d/, 'Parol kamida 8 ta belgi, harf va raqamdan iborat bo‘lsin')

const nameSchema = z.string().trim().min(2, 'Kamida 2 ta belgi kiriting').max(120)

export const signupSchema = z.object({
  name: nameSchema,
  storeName: nameSchema,
  phone: phoneSchema,
  email: emailSchema,
  password: newPasswordSchema,
})

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
})

export const profileSchema = z.object({ name: nameSchema, phone: phoneSchema })

export const changePasswordSchema = z.object({
  current: z.string().min(1).max(128),
  next: newPasswordSchema,
})

export const roleSchema = z.enum(['owner', 'manager', 'cashier', 'storekeeper', 'accountant'])

export const shopSchema = z.object({
  name: nameSchema,
  phone: z.string().trim().max(40),
  address: z.string().trim().max(300),
  defaultDebtDays: z.number().int().min(1).max(365),
})

export const memberSchema = z.object({
  name: nameSchema,
  phone: phoneSchema,
  email: emailSchema,
  password: newPasswordSchema,
  role: roleSchema,
  position: z.string().trim().max(80).default(''),
})
