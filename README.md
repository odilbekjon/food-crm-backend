# food-crm server

Node.js + TypeScript + Fastify + PostgreSQL (Drizzle). Ko‘p do‘konli (multi-tenant) backend.

> Joylashtirish: `docs/DEPLOY.md` (Neon + Render + Vercel). Frontend alohida repozitoriyda: `food-crm-frontend`.

## Buyruqlar

```bash
npm install
npm test                 # xotiradagi PostgreSQL (PGlite) bilan: xavfsizlik, auth va biznes jarayonlari testlari
npm run test:pg          # HAQIQIY PostgreSQL (embedded) bilan: rollar, RLS, parallel so'rovlar
npm run build && npm start   # ishlab chiqarish rejimi (MIGRATION_DATABASE_URL berilsa, ishga tushganda migratsiya)
npm run typecheck
npm run db:generate      # sxema o'zgarsa yangi migratsiya yaratadi
npm run db:migrate       # migratsiyalarni bajaradi (MIGRATION_DATABASE_URL)
npm run dev              # serverni ishga tushiradi (DATABASE_URL kerak)
```

## Baza rollari (muhim)

Migratsiya `app_user` rolini yaratadi. Ilova **shu rol** bilan ulanishi kerak — baza egasi yoki superuser bilan emas,
aks holda Row-Level Security aylanib o'tiladi.

```sql
CREATE ROLE foodcrm_app LOGIN PASSWORD '...';
GRANT app_user TO foodcrm_app;
```

`DATABASE_URL` — `foodcrm_app`, `MIGRATION_DATABASE_URL` — baza egasi.

## Muhit o'zgaruvchilari

| Nomi | Izoh |
|---|---|
| `DATABASE_URL` | ilova ulanishi (RLS ta'sirida) |
| `MIGRATION_DATABASE_URL` | migratsiyalar uchun (egasi) |
| `ALLOWED_ORIGINS` | frontend manzillari, vergul bilan (CORS va CSRF tekshiruvi). Ishlab chiqarishda faqat `https://` |
| `CROSS_SITE_COOKIES` | frontend va API turli domenda bo'lsa `true` (SameSite=None; Secure) |
| `SESSION_DAYS` | sessiya muddati, standart 14 |
| `PORT` | standart 3000 |
| `NODE_ENV=production` | cookie `Secure` bo'ladi |

## Xavfsizlik qoidalari

- Har bir biznes jadvalida `shop_id` + RLS; kontekst `withContext()` / `run()` orqali tranzaksiya ichida o'rnatiladi.
- Do'konlararo tashqi kalitlar `(shop_id, id)` juftligi bilan.
- Parol: scrypt (OWASP parametrlari). Sessiya tokeni bazada faqat SHA-256 xesh sifatida.
- Ruxsat: `src/auth/permissions.ts` (frontend jadvali bilan bir xil) — marshrutda `protect(deps, { module, need })`.
- CSRF: o'zgartiruvchi so'rovlarda `Origin` ruxsat ro'yxatidan bo'lishi shart. Login/signup uchun rate limit.
- Yangi biznes jadvali qo'shsangiz: `shop_id`, RLS siyosati (yangi migratsiya) va `TENANT_TABLES` ro'yxatini unutmang.

## Endpointlar (3-bosqich)

Hammasi kirgan foydalanuvchi talab qiladi; bo'lim ruxsati `src/auth/permissions.ts` bo'yicha tekshiriladi.

| Endpoint | Bo'lim (to'liq ruxsat) |
|---|---|
| `GET /snapshot` — rolga qarab filtrlangan butun holat (frontend `loadAll` o'rniga) | — |
| `POST/PATCH/DELETE /categories`, `POST/PUT /products`, `PATCH /products/:id/status` | products |
| `POST /transfers`, `POST /transfers/:id/send\|receive\|cancel` | inventory |
| `POST /stock/receipts`, `/stock/returns`, `/stock/audits` | inventory |
| `POST/PUT /customers`, `PATCH /customers/:id/status`, `POST /customers/:id/notes` | customers |
| `POST /sales`, `POST /sales/:id/cancel` | sales |
| `POST /debts/:id/payments`, `POST /customers/:id/payments` | debts |

Qoidalar: savdo muallifi, vaqt, tannarx va summalar serverda aniqlanadi; "bugun" `TIMEZONE` (standart `Asia/Tashkent`) bo'yicha;
qoldiq partiya qatorlari `FOR UPDATE` bilan qulflanadi; har bir amal audit jurnaliga yoziladi.

### Orqa ofis (4-bosqich)

| Endpoint | Bo'lim (to'liq ruxsat) |
|---|---|
| `POST/PUT /suppliers`, `PATCH /suppliers/:id/status` | suppliers |
| `POST /purchases`, `/purchases/:id/confirm\|cancel\|payments` | purchases |
| `POST/PUT/DELETE /expenses` (o'chirilgan nusxa auditda saqlanadi) | expenses |
| `POST/PUT /employees` (nofaol xodim tizimga kira olmaydi; rol o'zgarsa kirish huquqi ham o'zgaradi) | employees |
| `POST/PUT/DELETE /employees/:id/login` — xodimga email/parol bilan kirish huquqi berish, parolni yangilash, huquqni olib tashlash | employees |
| `POST /payroll/generate`, `PATCH /payroll/:id`, `POST /payroll/:id/approve\|payments` | payroll |
| `PATCH /settings` (do'kon, o'lchov birliklari, to'lov turlari) | settings |

Hisobotlar hozircha frontendda `GET /snapshot` ma'lumotidan hisoblanadi; alohida xodimlarning oyligi faqat `payroll` ko'rish ruxsati bor
rollarga beriladi. Server tomonidagi yig'indi (dashboard/hisobot) endpointlari — keyingi bosqich.
