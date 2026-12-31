-- Rollback revisado da migration 0013_produtos_estoque.sql
-- Reverte exclusivamente as tabelas, colunas, constraints e permissões aditivas do Plano 04F.
DROP TABLE IF EXISTS "service_material_templates";
DROP TABLE IF EXISTS "inventory_counts";
DROP TABLE IF EXISTS "stock_movements";
DROP TABLE IF EXISTS "product_location_stocks";

ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_org_category_fk";
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_reference_cost_cents_chk";
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_purpose_chk";
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_stock_unit_chk";
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_consumption_unit_chk";
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_conversion_factor_chk";
DROP INDEX IF EXISTS "products_org_barcode_uidx";
DROP INDEX IF EXISTS "products_org_purpose_status_idx";

ALTER TABLE "products"
  DROP COLUMN IF EXISTS "category_id",
  DROP COLUMN IF EXISTS "barcode",
  DROP COLUMN IF EXISTS "brand",
  DROP COLUMN IF EXISTS "purpose",
  DROP COLUMN IF EXISTS "stock_unit",
  DROP COLUMN IF EXISTS "consumption_unit",
  DROP COLUMN IF EXISTS "conversion_factor_milli",
  DROP COLUMN IF EXISTS "reference_cost_cents",
  DROP COLUMN IF EXISTS "tracks_expiration",
  DROP COLUMN IF EXISTS "expiration_notes";

DROP TABLE IF EXISTS "product_categories";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'products:cost_view',
  'inventory:view',
  'inventory:manage',
  'inventory:consume'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'products:cost_view',
  'inventory:view',
  'inventory:manage',
  'inventory:consume'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'products:cost_view',
  'inventory:view',
  'inventory:manage',
  'inventory:consume'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 14;
