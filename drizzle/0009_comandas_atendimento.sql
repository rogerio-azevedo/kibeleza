CREATE TABLE "command_history_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_user_id" text,
	"reason" text,
	"summary" text NOT NULL,
	"before_snapshot" jsonb,
	"after_snapshot" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_history_event_type_chk" CHECK ("command_history_events"."event_type" IN ('opened', 'appointment_linked', 'item_added', 'item_updated', 'item_removed', 'global_discount_updated', 'marked_ready', 'reopened', 'cancelled', 'closed', 'refunded'))
);
--> statement-breakpoint
CREATE TABLE "command_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"item_type" text NOT NULL,
	"origin_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"appointment_id" uuid,
	"appointment_link_active" boolean DEFAULT false NOT NULL,
	"service_id" uuid,
	"product_id" uuid,
	"professional_profile_id" uuid,
	"description_snapshot" text NOT NULL,
	"professional_name_snapshot" text,
	"quantity" integer DEFAULT 1 NOT NULL,
	"catalog_unit_price_cents" integer,
	"unit_price_cents" integer NOT NULL,
	"price_override_reason" text,
	"gross_amount_cents" integer NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"discount_reason" text,
	"net_amount_cents" integer NOT NULL,
	"service_performed" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"removed_by_user_id" text,
	"removal_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "command_items_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "command_items_type_chk" CHECK ("command_items"."item_type" IN ('service', 'product', 'tip')),
	CONSTRAINT "command_items_origin_chk" CHECK ("command_items"."origin_type" IN ('appointment', 'manual')),
	CONSTRAINT "command_items_status_chk" CHECK ("command_items"."status" IN ('active', 'removed')),
	CONSTRAINT "command_items_link_active_chk" CHECK ("command_items"."appointment_link_active" = false OR ("command_items"."appointment_id" IS NOT NULL AND "command_items"."status" = 'active')),
	CONSTRAINT "command_items_type_refs_chk" CHECK (("command_items"."item_type" = 'service' AND "command_items"."service_id" IS NOT NULL AND "command_items"."product_id" IS NULL AND "command_items"."professional_profile_id" IS NOT NULL) OR ("command_items"."item_type" = 'product' AND "command_items"."product_id" IS NOT NULL AND "command_items"."service_id" IS NULL AND "command_items"."appointment_id" IS NULL) OR ("command_items"."item_type" = 'tip' AND "command_items"."service_id" IS NULL AND "command_items"."product_id" IS NULL AND "command_items"."appointment_id" IS NULL AND "command_items"."professional_profile_id" IS NOT NULL AND "command_items"."discount_cents" = 0)),
	CONSTRAINT "command_items_qty_price_chk" CHECK ("command_items"."quantity" >= 1 AND "command_items"."quantity" <= 100 AND "command_items"."unit_price_cents" >= 0 AND ("command_items"."catalog_unit_price_cents" IS NULL OR "command_items"."catalog_unit_price_cents" >= 0)),
	CONSTRAINT "command_items_totals_chk" CHECK ("command_items"."gross_amount_cents" = "command_items"."unit_price_cents" * "command_items"."quantity" AND "command_items"."discount_cents" >= 0 AND "command_items"."discount_cents" <= "command_items"."gross_amount_cents" AND "command_items"."net_amount_cents" = "command_items"."gross_amount_cents" - "command_items"."discount_cents"),
	CONSTRAINT "command_items_discount_reason_chk" CHECK ("command_items"."discount_cents" = 0 OR ("command_items"."discount_reason" IS NOT NULL AND length(btrim("command_items"."discount_reason")) >= 3))
);
--> statement-breakpoint
CREATE TABLE "commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_number" integer NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"origin_type" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"opened_by_user_id" text,
	"attendant_user_id" text,
	"closed_by_user_id" text,
	"cancelled_by_user_id" text,
	"cancellation_reason" text,
	"global_discount_cents" integer DEFAULT 0 NOT NULL,
	"global_discount_reason" text,
	"subtotal_services_cents" integer DEFAULT 0 NOT NULL,
	"subtotal_products_cents" integer DEFAULT 0 NOT NULL,
	"subtotal_tips_cents" integer DEFAULT 0 NOT NULL,
	"item_discounts_cents" integer DEFAULT 0 NOT NULL,
	"gross_subtotal_cents" integer DEFAULT 0 NOT NULL,
	"total_discount_cents" integer DEFAULT 0 NOT NULL,
	"net_total_cents" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commands_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "commands_org_loc_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "commands_org_loc_number_uq" UNIQUE("organization_id","location_id","command_number"),
	CONSTRAINT "commands_number_chk" CHECK ("commands"."command_number" >= 1),
	CONSTRAINT "commands_origin_chk" CHECK ("commands"."origin_type" IN ('appointment', 'walk_in')),
	CONSTRAINT "commands_status_chk" CHECK ("commands"."status" IN ('open', 'ready_for_payment', 'closed', 'cancelled')),
	CONSTRAINT "commands_amounts_non_negative_chk" CHECK ("commands"."global_discount_cents" >= 0 AND "commands"."subtotal_services_cents" >= 0 AND "commands"."subtotal_products_cents" >= 0 AND "commands"."subtotal_tips_cents" >= 0 AND "commands"."item_discounts_cents" >= 0 AND "commands"."gross_subtotal_cents" >= 0 AND "commands"."total_discount_cents" >= 0 AND "commands"."net_total_cents" >= 0),
	CONSTRAINT "commands_totals_equation_chk" CHECK ("commands"."gross_subtotal_cents" = "commands"."subtotal_services_cents" + "commands"."subtotal_products_cents" + "commands"."subtotal_tips_cents" AND "commands"."total_discount_cents" = "commands"."item_discounts_cents" + "commands"."global_discount_cents" AND "commands"."net_total_cents" = "commands"."gross_subtotal_cents" - "commands"."total_discount_cents"),
	CONSTRAINT "commands_global_discount_reason_chk" CHECK ("commands"."global_discount_cents" = 0 OR ("commands"."global_discount_reason" IS NOT NULL AND length(btrim("commands"."global_discount_reason")) >= 3)),
	CONSTRAINT "commands_cancellation_reason_chk" CHECK ("commands"."status" <> 'cancelled' OR ("commands"."cancellation_reason" IS NOT NULL AND length(btrim("commands"."cancellation_reason")) >= 3)),
	CONSTRAINT "commands_version_chk" CHECK ("commands"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "location_command_counters" (
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "location_command_counters_pk" PRIMARY KEY("organization_id","location_id"),
	CONSTRAINT "loc_command_counters_last_number_chk" CHECK ("location_command_counters"."last_number" >= 0)
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sku" text,
	"name" text NOT NULL,
	"name_normalized" text NOT NULL,
	"description" text,
	"price_cents" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "products_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "products_price_cents_chk" CHECK ("products"."price_cents" >= 0),
	CONSTRAINT "products_status_chk" CHECK ("products"."status" IN ('active', 'inactive')),
	CONSTRAINT "products_version_chk" CHECK ("products"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "command_history_events" ADD CONSTRAINT "command_history_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_history_events" ADD CONSTRAINT "command_history_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_history_events" ADD CONSTRAINT "command_history_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_removed_by_user_id_user_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_org_appointment_fk" FOREIGN KEY ("organization_id","appointment_id") REFERENCES "public"."appointments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_org_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_org_product_fk" FOREIGN KEY ("organization_id","product_id") REFERENCES "public"."products"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_opened_by_user_id_user_id_fk" FOREIGN KEY ("opened_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_attendant_user_id_user_id_fk" FOREIGN KEY ("attendant_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_closed_by_user_id_user_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_cancelled_by_user_id_user_id_fk" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_org_customer_fk" FOREIGN KEY ("organization_id","customer_profile_id") REFERENCES "public"."customer_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_command_counters" ADD CONSTRAINT "location_command_counters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_command_counters" ADD CONSTRAINT "loc_command_counters_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_history_cmd_created_idx" ON "command_history_events" USING btree ("command_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "command_items_active_appointment_uidx" ON "command_items" USING btree ("organization_id","appointment_id") WHERE "command_items"."appointment_link_active" = true;--> statement-breakpoint
CREATE INDEX "command_items_cmd_status_idx" ON "command_items" USING btree ("command_id","status");--> statement-breakpoint
CREATE INDEX "command_items_org_prof_status_idx" ON "command_items" USING btree ("organization_id","professional_profile_id","status");--> statement-breakpoint
CREATE INDEX "command_items_org_appt_idx" ON "command_items" USING btree ("organization_id","appointment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commands_org_loc_idempotency_uidx" ON "commands" USING btree ("organization_id","location_id","idempotency_key") WHERE "commands"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "commands_org_loc_status_opened_idx" ON "commands" USING btree ("organization_id","location_id","status","opened_at");--> statement-breakpoint
CREATE INDEX "commands_org_customer_opened_idx" ON "commands" USING btree ("organization_id","customer_profile_id","opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "products_org_sku_uidx" ON "products" USING btree ("organization_id",lower(btrim("sku"))) WHERE "products"."sku" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "products_org_status_name_idx" ON "products" USING btree ("organization_id","status","name_normalized");--> statement-breakpoint
INSERT INTO "permissions" ("code", "description") VALUES
  ('commands:view', 'Visualizar comandas e histórico de atendimento da unidade'),
  ('commands:view_own', 'Visualizar apenas itens próprios realizados em comandas'),
  ('commands:manage', 'Abrir e editar comandas, itens, agrupamentos e prontidão'),
  ('commands:discount', 'Aplicar descontos e ajustes de preço autorizados com motivo'),
  ('commands:cancel', 'Cancelar comandas abertas com motivo obrigatório'),
  ('products:view', 'Visualizar catálogo de produtos vendidos ao cliente'),
  ('products:manage', 'Gerenciar catálogo de produtos vendidos ao cliente')
ON CONFLICT ("code") DO UPDATE SET
  "description" = EXCLUDED."description";--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code") VALUES
  ('proprietario', 'commands:view'),
  ('proprietario', 'commands:manage'),
  ('proprietario', 'commands:discount'),
  ('proprietario', 'commands:cancel'),
  ('proprietario', 'products:view'),
  ('proprietario', 'products:manage'),
  ('gestor', 'commands:view'),
  ('gestor', 'commands:manage'),
  ('gestor', 'commands:discount'),
  ('gestor', 'commands:cancel'),
  ('gestor', 'products:view'),
  ('gestor', 'products:manage'),
  ('recepcionista', 'commands:view'),
  ('recepcionista', 'commands:manage'),
  ('recepcionista', 'commands:discount'),
  ('recepcionista', 'commands:cancel'),
  ('recepcionista', 'products:view')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;