DROP INDEX "customers_shop_phone_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "customers_shop_phone_digits_uq" ON "customers" USING btree ("shop_id",regexp_replace("phone", '[^0-9]', '', 'g'));--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_shop_lower_name_uq" ON "suppliers" USING btree ("shop_id",lower("name"));