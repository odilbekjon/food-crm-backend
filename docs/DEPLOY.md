# Joylashtirish (deploy) qo‘llanmasi

Sxema: **brauzer → Vercel (frontend + `/api` rewrite) → Render (backend) → Neon (PostgreSQL)**.
Hammasini bepul rejada boshlash mumkin; sinov oyi uchun yetadi. Pulli mijozlar uchun pastdagi "Bepul reja cheklovlari" bo‘limini o‘qing.

Frontend alohida repozitoriyda (`food-crm-frontend`), bu repozitoriyda faqat backend.

## 1. Baza (Neon)

1. Yangi loyiha yarating (region — Yevropa, masalan Frankfurt).
2. Neon SQL Editor'da rollarni yarating (**parolni o‘zgartiring**, uzun va tasodifiy bo‘lsin):
   ```sql
   CREATE ROLE app_user NOLOGIN;
   CREATE ROLE foodcrm_app LOGIN PASSWORD 'UZUN_TASODIFIY_PAROL' IN ROLE app_user;
   ```
3. Ikkita ulanish manzili kerak (Connect oynasida **Connection pooling** o‘chirilgan — to‘g‘ridan-to‘g‘ri manzil):
   - **MIGRATION_DATABASE_URL** — baza egasi (`neondb_owner`).
   - **DATABASE_URL** — `foodcrm_app` foydalanuvchisi, xuddi shu baza. Parol — 2-qadamdagi.
   Ikkalasida ham `?sslmode=require` bo‘lsin.

> Nega ikki rol: ilova faqat `foodcrm_app` bilan ishlaydi — u Row-Level Security ta’sirida va audit jurnalini o‘zgartira olmaydi.
> Baza egasi bilan ulangan ilova do‘konlar ajratilishini aylanib o‘tadi — hech qachon `DATABASE_URL` ga egasi parolini qo‘ymang.

## 2. Backend (Render)

1. Render → **New → Blueprint** → shu repozitoriyni tanlang (`render.yaml` o‘qiladi) yoki qo‘lda: Web Service,
   Build: `npm ci --include=dev && npm run build` (`--omit=optional` ishlatmang: TypeScript 7 ning platforma binari optional paketda), Start: `npm start`, Health check: `/health`.
2. Environment o‘zgaruvchilari:

   | Nomi | Qiymat |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | 1-qadamdagi `foodcrm_app` manzili |
   | `MIGRATION_DATABASE_URL` | 1-qadamdagi egasi manzili (server ishga tushganda migratsiyani o‘zi bajaradi) |
   | `ALLOWED_ORIGINS` | frontend manzili, masalan `https://food-crm-frontend.vercel.app` (faqat `https://`, oxirida `/` yo‘q) |
   | `TIMEZONE` | `Asia/Tashkent` |

3. Deploy tugagach: `https://<xizmat>.onrender.com/health` → `{"status":"ok"}`.

## 3. Frontend (Vercel) — backendga ulash

Frontend repozitoriyida (`food-crm-frontend`) `vercel.json` dagi `rewrites` ning **boshiga** qo‘shing:

```json
{ "source": "/api/:path*", "destination": "https://<xizmat>.onrender.com/:path*" }
```

Vercel → Settings → Environment Variables: `VITE_API_URL` = `/api`, so‘ng qayta deploy qiling.
Brauzer faqat Vercel manzili bilan gaplashadi, shuning uchun sessiya cookie'si birinchi tomon cookie bo‘ladi (Safari/iPhone'da ham ishlaydi).
Render'dagi `ALLOWED_ORIGINS` Vercel manziliga (yoki keyin ulangan o‘z domeningizga) aynan mos bo‘lishi shart.

## 4. Birinchi ishga tushirish

1. Frontend manzilini oching → **Ro‘yxatdan o‘tish** → do‘kon egasi hisobi.
2. Sozlamalar (do‘kon ma’lumoti, birliklar) → Mahsulotlar → Kirim → Savdo.
3. Xodimlar → xodim qo‘shish → amallar menyusidan **Login ochish** (kassir/omborchi).

## 5. Uxlab qolishdan saqlash (bepul Render)

Bepul Render xizmati 15 daqiqa so‘rov bo‘lmasa uxlaydi; uyg‘onishi taxminan 1 daqiqa. Kassir uchun bu qabul qilib bo‘lmaydi:
UptimeRobot'da `https://<xizmat>.onrender.com/health` ga **har 5 daqiqada** HTTP monitor qo‘ying. (Doimiy yechim — pulli instans.)

## 6. Zaxira nusxa

- `.github/workflows/backup.yml` — har kuni `pg_dump`. GitHub Secrets'ga `BACKUP_DATABASE_URL` (egasi, to‘g‘ridan-to‘g‘ri) qo‘shing. Nusxa Actions artifact'ida 14 kun turadi.
- **Tiklashni sinab ko‘ring** (zaxira sinalmaguncha zaxira emas): bo‘sh bazada `pg_restore --no-owner -d <url> backup.dump`.
- Neon o‘zining tarix/tiklash imkoniyatiga ega (muddati rejaga bog‘liq) — rasmiy sahifadan tekshiring.

## 7. Xavfsizlik ro‘yxati

- [ ] Ikkala repozitoriy ham **private**.
- [ ] `DATABASE_URL` da `foodcrm_app` (egasi emas); parollar uzun va noyob.
- [ ] `ALLOWED_ORIGINS` faqat o‘z frontend manzilingiz.
- [ ] Egasi hisobi uchun kuchli parol; xodimlarga alohida login (umumiy parol emas).
- [ ] Zaxira ishlayotganini va tiklanishini tekshirdingiz.
- [ ] Mijoz telefon raqamlari saqlanadi: shaxsiy ma’lumotlarni saqlash joyiga oid mahalliy talablarni yurist bilan tekshiring.

## Bepul reja cheklovlari

- Render bepul: uxlaydi (5-bo‘lim); oylik soat limiti bor.
- Neon bepul: saqlash hajmi cheklangan (~1 GB), faolsiz bo‘lsa uxlaydi (birinchi so‘rov biroz sekin).
- Vercel Hobby: tijoriy foydalanish uchun mo‘ljallanmagan — mijozlarga sotilgach Pro rejaga o‘ting.
- Raqamlar o‘zgarib turadi — rasmiy sahifalardan tekshiring.

## Mahalliy sinov (joylashtirishsiz)

```bash
npm install
npm run dev:pglite                       # PGlite bilan tez dev server (http://127.0.0.1:3000)
node scripts/pg-real-dev.mjs             # yoki HAQIQIY PostgreSQL (embedded), ishlab chiqarishdagi rollar bilan
npm test && npm run test:pg              # 84 test (PGlite) + 10 test (haqiqiy PostgreSQL, parallel so‘rovlar)
```
