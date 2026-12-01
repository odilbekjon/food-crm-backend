-- Do'konlararo ma'lumot himoyasi: Row-Level Security.
-- Har bir so'rov tranzaksiya ichida `SET LOCAL app.shop_id = '<uuid>'` qiladi; shu qiymat
-- o'rnatilmagan bo'lsa, hech qanday qator ko'rinmaydi (standart — rad etish).

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN
    -- Ilova shu rol bilan ishlaydi (LOGIN rolini operator yaratib, `GRANT app_user TO ...` qiladi).
    CREATE ROLE app_user NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint

GRANT USAGE ON SCHEMA public TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
--> statement-breakpoint
-- Audit jurnali faqat qo'shiladi: ilova uni o'zgartira yoki o'chira olmaydi.
REVOKE UPDATE, DELETE ON audit_log FROM app_user;
--> statement-breakpoint

DO $$
DECLARE
  t text;
  tenant_tables text[] := ARRAY[
    'employees', 'memberships', 'counters', 'audit_log', 'units', 'payment_methods',
    'categories', 'products', 'stock_batches', 'stock_movements', 'transfers', 'transfer_items',
    'suppliers', 'stock_docs', 'stock_doc_items', 'purchases', 'purchase_items', 'supplier_payments',
    'customers', 'customer_notes', 'sales', 'sale_items', 'debts', 'payments', 'expenses', 'payroll_records'
  ];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (shop_id = nullif(current_setting(''app.shop_id'', true), '''')::uuid) WITH CHECK (shop_id = nullif(current_setting(''app.shop_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END
$$;
--> statement-breakpoint

-- `shops` jadvalida do'kon identifikatori `id` ustunining o'zi.
ALTER TABLE shops ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shops FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shops
  USING (id = nullif(current_setting('app.shop_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.shop_id', true), '')::uuid);
