export interface Config {
  /** Brauzerdan so'rov yuborishga ruxsat etilgan frontend manzillari (CORS va CSRF tekshiruvi) */
  allowedOrigins: string[]
  /** Cookie faqat HTTPS orqali (ishlab chiqarishda majburiy) */
  secureCookies: boolean
  /** Frontend va API turli domenlarda bo'lsa true (SameSite=None; Secure) */
  crossSiteCookies: boolean
  sessionDays: number
  /** Sinovlarda: har tranzaksiyada `app_user` roliga o'tish */
  enforceRole: boolean
  /** Kirish/ro'yxatdan o'tish urinishlarini cheklash (sinovlarda o'chirilishi mumkin) */
  rateLimits: boolean
  /** Do'kon vaqt mintaqasi: "bugun", muddat va yaroqlilik shu mintaqa bo'yicha hisoblanadi */
  timezone: string
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production'
  const crossSiteCookies = env.CROSS_SITE_COOKIES === 'true'
  const config: Config = {
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    secureCookies: production || crossSiteCookies,
    crossSiteCookies,
    sessionDays: Number(env.SESSION_DAYS ?? 14),
    enforceRole: false,
    rateLimits: true,
    timezone: env.TIMEZONE ?? 'Asia/Tashkent',
  }
  if (production && !env.ALLOWED_ORIGINS) throw new Error('Ishlab chiqarishda ALLOWED_ORIGINS o‘rnatilishi shart (frontend manzili)')
  if (production && config.allowedOrigins.some((origin) => origin.startsWith('http://'))) {
    throw new Error('Ishlab chiqarishda ALLOWED_ORIGINS faqat https:// bo‘lishi kerak')
  }
  return config
}
