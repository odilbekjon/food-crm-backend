ALTER TABLE "categories" DROP CONSTRAINT "categories_shop_name_uq";--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_shop_sku_uq";--> statement-breakpoint
DROP INDEX "products_shop_barcode_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "categories_shop_lower_name_uq" ON "categories" USING btree ("shop_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "products_shop_lower_sku_uq" ON "products" USING btree ("shop_id",lower("sku"));--> statement-breakpoint
CREATE UNIQUE INDEX "products_shop_barcode_uq" ON "products" USING btree ("shop_id","barcode") WHERE "products"."barcode" <> '';--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_identity_uq" UNIQUE NULLS NOT DISTINCT("shop_id","product_id","location","batch_no","expiry_date");