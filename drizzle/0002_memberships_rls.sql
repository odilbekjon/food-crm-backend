-- Kirishda foydalanuvchi o'zi a'zo bo'lgan do'konlarni ko'rishi kerak, lekin hali do'kon tanlanmagan.
-- Shuning uchun `memberships` o'qishda ikki yo'ldan ochiladi: joriy do'kon yoki joriy foydalanuvchi
-- (`app.user_id`). Yozish (qo'shish/o'zgartirish/o'chirish) faqat joriy do'kon doirasida.

DROP POLICY tenant_isolation ON memberships;
--> statement-breakpoint
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (
    shop_id = nullif(current_setting('app.shop_id', true), '')::uuid
    OR user_id = nullif(current_setting('app.user_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY memberships_insert ON memberships FOR INSERT
  WITH CHECK (shop_id = nullif(current_setting('app.shop_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (shop_id = nullif(current_setting('app.shop_id', true), '')::uuid)
  WITH CHECK (shop_id = nullif(current_setting('app.shop_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY memberships_delete ON memberships FOR DELETE
  USING (shop_id = nullif(current_setting('app.shop_id', true), '')::uuid);
