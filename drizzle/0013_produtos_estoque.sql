CREATE TABLE "product_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_normalized" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_categories_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "product_categories_org_name_uq" UNIQUE("organization_id","name_normalized"),
	CONSTRAINT "product_categories_status_chk" CHECK ("product_categories"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "inventory_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"system_qty_milli" bigint NOT NULL,
	"counted_qty_milli" bigint NOT NULL,
	"difference_qty_milli" bigint NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"reason" text NOT NULL,
	"approval_notes" text,
	"adjustment_movement_id" uuid,
	"counted_by_user_id" text,
	"approved_by_user_id" text,
	"counted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_counts_status_chk" CHECK ("inventory_counts"."status" IN ('pending_approval', 'approved', 'rejected')),
	CONSTRAINT "inventory_counts_qty_chk" CHECK ("inventory_counts"."system_qty_milli" >= 0 AND "inventory_counts"."counted_qty_milli" >= 0 AND "inventory_counts"."difference_qty_milli" = "inventory_counts"."counted_qty_milli" - "inventory_counts"."system_qty_milli"),
	CONSTRAINT "inventory_counts_reason_chk" CHECK (length(btrim("inventory_counts"."reason")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "product_location_stocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"available_qty_milli" bigint DEFAULT 0 NOT NULL,
	"minimum_qty_milli" bigint DEFAULT 0 NOT NULL,
	"weighted_avg_cost_cents" integer DEFAULT 0 NOT NULL,
	"last_movement_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_loc_stocks_org_loc_prod_uq" UNIQUE("organization_id","location_id","product_id"),
	CONSTRAINT "product_loc_stocks_available_non_neg_chk" CHECK ("product_location_stocks"."available_qty_milli" >= 0),
	CONSTRAINT "product_loc_stocks_minimum_non_neg_chk" CHECK ("product_location_stocks"."minimum_qty_milli" >= 0),
	CONSTRAINT "product_loc_stocks_avg_cost_non_neg_chk" CHECK ("product_location_stocks"."weighted_avg_cost_cents" >= 0),
	CONSTRAINT "product_loc_stocks_version_chk" CHECK ("product_location_stocks"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "service_material_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"suggested_qty_milli" bigint NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "svc_mat_templates_org_svc_prod_uq" UNIQUE("organization_id","service_id","product_id"),
	CONSTRAINT "svc_mat_templates_qty_chk" CHECK ("service_material_templates"."suggested_qty_milli" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"movement_type" text NOT NULL,
	"direction" text NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"signed_quantity_milli" bigint NOT NULL,
	"balance_after_milli" bigint NOT NULL,
	"entered_unit" text NOT NULL,
	"entered_qty_milli" bigint NOT NULL,
	"unit_cost_cents" integer DEFAULT 0 NOT NULL,
	"total_cost_cents" integer DEFAULT 0 NOT NULL,
	"weighted_avg_cost_after_cents" integer DEFAULT 0 NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"command_id" uuid,
	"command_item_id" uuid,
	"service_id" uuid,
	"professional_profile_id" uuid,
	"counterpart_location_id" uuid,
	"transfer_group_id" uuid,
	"reference_movement_id" uuid,
	"payable_id" uuid,
	"document_reference" text,
	"reason" text NOT NULL,
	"idempotency_key" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "stock_movements_type_chk" CHECK ("stock_movements"."movement_type" IN ('opening_balance', 'purchase_entry', 'transfer_out', 'transfer_in', 'sale_out', 'internal_consumption', 'physical_return', 'loss_discard', 'inventory_adjustment', 'reversal_compensation')),
	CONSTRAINT "stock_movements_direction_chk" CHECK ("stock_movements"."direction" IN ('in', 'out')),
	CONSTRAINT "stock_movements_source_chk" CHECK ("stock_movements"."source_type" IN ('manual', 'command_checkout', 'command_consumption', 'command_return', 'transfer', 'inventory_count', 'compensation')),
	CONSTRAINT "stock_movements_qty_signed_chk" CHECK ("stock_movements"."quantity_milli" > 0 AND "stock_movements"."entered_qty_milli" > 0 AND "stock_movements"."balance_after_milli" >= 0 AND (("stock_movements"."direction" = 'in' AND "stock_movements"."signed_quantity_milli" = "stock_movements"."quantity_milli") OR ("stock_movements"."direction" = 'out' AND "stock_movements"."signed_quantity_milli" = -"stock_movements"."quantity_milli"))),
	CONSTRAINT "stock_movements_costs_non_neg_chk" CHECK ("stock_movements"."unit_cost_cents" >= 0 AND "stock_movements"."total_cost_cents" >= 0 AND "stock_movements"."weighted_avg_cost_after_cents" >= 0),
	CONSTRAINT "stock_movements_reason_chk" CHECK (length(btrim("stock_movements"."reason")) >= 3)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "barcode" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "purpose" text DEFAULT 'resale' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "stock_unit" text DEFAULT 'un' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "consumption_unit" text DEFAULT 'un' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "conversion_factor_milli" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "reference_cost_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "tracks_expiration" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "expiration_notes" text;--> statement-breakpoint
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_counted_by_user_id_user_id_fk" FOREIGN KEY ("counted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_approved_by_user_id_user_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_org_prod_fk" FOREIGN KEY ("organization_id","product_id") REFERENCES "public"."products"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_org_mov_fk" FOREIGN KEY ("organization_id","adjustment_movement_id") REFERENCES "public"."stock_movements"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_location_stocks" ADD CONSTRAINT "product_location_stocks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_location_stocks" ADD CONSTRAINT "product_loc_stocks_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_location_stocks" ADD CONSTRAINT "product_loc_stocks_org_prod_fk" FOREIGN KEY ("organization_id","product_id") REFERENCES "public"."products"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_material_templates" ADD CONSTRAINT "service_material_templates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_material_templates" ADD CONSTRAINT "svc_mat_templates_org_svc_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_material_templates" ADD CONSTRAINT "svc_mat_templates_org_prod_fk" FOREIGN KEY ("organization_id","product_id") REFERENCES "public"."products"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_prod_fk" FOREIGN KEY ("organization_id","product_id") REFERENCES "public"."products"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_cmd_item_fk" FOREIGN KEY ("organization_id","command_item_id") REFERENCES "public"."command_items"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_counterpart_loc_fk" FOREIGN KEY ("organization_id","counterpart_location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_loc_payable_fk" FOREIGN KEY ("organization_id","location_id","payable_id") REFERENCES "public"."payables"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventory_counts_org_loc_status_idx" ON "inventory_counts" USING btree ("organization_id","location_id","status","counted_at");--> statement-breakpoint
CREATE INDEX "product_loc_stocks_org_loc_idx" ON "product_location_stocks" USING btree ("organization_id","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_org_idem_uidx" ON "stock_movements" USING btree ("organization_id","idempotency_key") WHERE "stock_movements"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_sale_command_item_uidx" ON "stock_movements" USING btree ("organization_id","command_item_id") WHERE "stock_movements"."movement_type" = 'sale_out' AND "stock_movements"."command_item_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "stock_movements_org_loc_prod_occ_idx" ON "stock_movements" USING btree ("organization_id","location_id","product_id","occurred_at");--> statement-breakpoint
CREATE INDEX "stock_movements_org_loc_type_occ_idx" ON "stock_movements" USING btree ("organization_id","location_id","movement_type","occurred_at");--> statement-breakpoint
CREATE INDEX "stock_movements_org_cmd_idx" ON "stock_movements" USING btree ("organization_id","command_id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_org_category_fk" FOREIGN KEY ("organization_id","category_id") REFERENCES "public"."product_categories"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "products_org_barcode_uidx" ON "products" USING btree ("organization_id",lower(btrim("barcode"))) WHERE "products"."barcode" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "products_org_purpose_status_idx" ON "products" USING btree ("organization_id","purpose","status");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_reference_cost_cents_chk" CHECK ("products"."reference_cost_cents" >= 0);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_purpose_chk" CHECK ("products"."purpose" IN ('resale', 'internal_consumption', 'both'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_stock_unit_chk" CHECK ("products"."stock_unit" IN ('un', 'fr', 'cx', 'ml', 'l', 'g', 'kg'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_consumption_unit_chk" CHECK ("products"."consumption_unit" IN ('un', 'fr', 'cx', 'ml', 'l', 'g', 'kg'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_conversion_factor_chk" CHECK ("products"."conversion_factor_milli" >= 1);
--> statement-breakpoint
-- Permissões granulares de produtos, custos e estoque (Plano 04F)
INSERT INTO "permissions" ("code", "description")
VALUES
  ('products:cost_view', 'Visualizar custo de referência, custo médio e margem de produtos'),
  ('inventory:view', 'Visualizar saldos, alertas de mínimo e histórico de movimentos de estoque'),
  ('inventory:manage', 'Administrar estoque: entradas, transferências, devoluções físicas, perdas e inventário'),
  ('inventory:consume', 'Registrar consumo interno de material em atendimentos sem faturar ao cliente')
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code")
VALUES
  ('proprietario', 'products:cost_view'),
  ('proprietario', 'inventory:view'),
  ('proprietario', 'inventory:manage'),
  ('proprietario', 'inventory:consume'),
  ('gestor', 'products:cost_view'),
  ('gestor', 'inventory:view'),
  ('gestor', 'inventory:manage'),
  ('gestor', 'inventory:consume'),
  ('recepcionista', 'inventory:consume')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;
