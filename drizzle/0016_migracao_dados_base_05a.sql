CREATE TABLE "legacy_entity_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source_system" text DEFAULT 'appbeleza' NOT NULL,
	"entity_type" text NOT NULL,
	"legacy_id" text NOT NULL,
	"id_kind" text DEFAULT 'official_id' NOT NULL,
	"source_dataset" text NOT NULL,
	"source_id_field" text,
	"target_entity_id" uuid,
	"target_table" text,
	"created_by_batch_id" uuid,
	"created_target_in_batch" boolean DEFAULT false NOT NULL,
	"last_seen_batch_id" uuid,
	"row_fingerprint" text NOT NULL,
	"resolution_status" text DEFAULT 'active' NOT NULL,
	"promoted_to_legacy_id" text,
	"legacy_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_mappings_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "legacy_mappings_source_chk" CHECK ("legacy_entity_mappings"."source_system" IN ('appbeleza')),
	CONSTRAINT "legacy_mappings_entity_type_chk" CHECK ("legacy_entity_mappings"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale')),
	CONSTRAINT "legacy_mappings_id_kind_chk" CHECK ("legacy_entity_mappings"."id_kind" IN ('official_id', 'provisional_row')),
	CONSTRAINT "legacy_mappings_dataset_chk" CHECK ("legacy_entity_mappings"."source_dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'packages_catalog', 'combos_catalog', 'package_sales')),
	CONSTRAINT "legacy_mappings_status_chk" CHECK ("legacy_entity_mappings"."resolution_status" IN ('active', 'linked_alias', 'provisional', 'promoted', 'rolled_back')),
	CONSTRAINT "legacy_mappings_legacy_id_chk" CHECK (length(btrim("legacy_entity_mappings"."legacy_id")) > 0 AND ("legacy_entity_mappings"."id_kind" = 'provisional_row' OR "legacy_entity_mappings"."legacy_id" NOT LIKE 'provisional:%')),
	CONSTRAINT "legacy_mappings_version_chk" CHECK ("legacy_entity_mappings"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "legacy_migration_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"source_system" text DEFAULT 'appbeleza' NOT NULL,
	"batch_kind" text DEFAULT 'base_05a' NOT NULL,
	"mode" text DEFAULT 'dry_run' NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"parser_version" text NOT NULL,
	"manifest_checksum" text NOT NULL,
	"source_files_metadata" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"captured_at" timestamp with time zone,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"options_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"applied_by_user_id" text,
	"rolled_back_user_id" text,
	"rollback_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	"rolled_back_at" timestamp with time zone,
	CONSTRAINT "legacy_batches_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "legacy_batches_source_chk" CHECK ("legacy_migration_batches"."source_system" IN ('appbeleza')),
	CONSTRAINT "legacy_batches_kind_chk" CHECK ("legacy_migration_batches"."batch_kind" IN ('base_05a', 'customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'packages_catalog', 'combos_catalog', 'package_sales')),
	CONSTRAINT "legacy_batches_mode_chk" CHECK ("legacy_migration_batches"."mode" IN ('dry_run', 'stage', 'apply')),
	CONSTRAINT "legacy_batches_status_chk" CHECK ("legacy_migration_batches"."status" IN ('staging', 'previewed', 'applying', 'applied', 'failed', 'rolled_back')),
	CONSTRAINT "legacy_batches_version_chk" CHECK ("legacy_migration_batches"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "legacy_staging_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"dataset" text NOT NULL,
	"entity_type" text NOT NULL,
	"row_number" integer NOT NULL,
	"source_sheet" text,
	"legacy_id" text,
	"source_id_field" text,
	"row_fingerprint" text NOT NULL,
	"classification" text NOT NULL,
	"action_taken" text DEFAULT 'pending' NOT NULL,
	"reason_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unmapped_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"normalized_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"conflict_candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resolution_decision" text,
	"resolution_target_id" uuid,
	"resolution_notes" text,
	"resolved_by_user_id" text,
	"resolved_at" timestamp with time zone,
	"target_entity_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_staging_batch_dataset_row_uq" UNIQUE("batch_id","dataset","row_number"),
	CONSTRAINT "legacy_staging_dataset_chk" CHECK ("legacy_staging_records"."dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'packages_catalog', 'combos_catalog', 'package_sales')),
	CONSTRAINT "legacy_staging_entity_type_chk" CHECK ("legacy_staging_records"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale')),
	CONSTRAINT "legacy_staging_row_number_chk" CHECK ("legacy_staging_records"."row_number" >= 1),
	CONSTRAINT "legacy_staging_class_chk" CHECK ("legacy_staging_records"."classification" IN ('valid_new', 'linkable_existing', 'proposed_update', 'duplicate_tuple_distinct_id', 'duplicate_in_batch', 'conflict_requires_review', 'invalid_data', 'unimportable', 'staged_preview_only')),
	CONSTRAINT "legacy_staging_action_chk" CHECK ("legacy_staging_records"."action_taken" IN ('pending', 'created', 'linked', 'updated', 'skipped_unchanged', 'skipped_review', 'skipped_invalid', 'staged_only', 'rolled_back')),
	CONSTRAINT "legacy_staging_resolution_chk" CHECK ("legacy_staging_records"."resolution_decision" IS NULL OR "legacy_staging_records"."resolution_decision" IN ('create_separate', 'link_to_existing', 'update_existing', 'ignore_row'))
);
--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_entity_mappings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_org_created_batch_fk" FOREIGN KEY ("organization_id","created_by_batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_org_seen_batch_fk" FOREIGN KEY ("organization_id","last_seen_batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_migration_batches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_migration_batches_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_migration_batches_applied_by_user_id_user_id_fk" FOREIGN KEY ("applied_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_migration_batches_rolled_back_user_id_user_id_fk" FOREIGN KEY ("rolled_back_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_batches_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_records_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_records_resolved_by_user_id_user_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_org_batch_fk" FOREIGN KEY ("organization_id","batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_mappings_org_src_entity_legacy_uidx" ON "legacy_entity_mappings" USING btree ("organization_id","source_system","entity_type","legacy_id") WHERE "legacy_entity_mappings"."resolution_status" <> 'rolled_back';--> statement-breakpoint
CREATE INDEX "legacy_mappings_org_target_idx" ON "legacy_entity_mappings" USING btree ("organization_id","entity_type","target_entity_id");--> statement-breakpoint
CREATE INDEX "legacy_mappings_org_batch_idx" ON "legacy_entity_mappings" USING btree ("organization_id","created_by_batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_batches_org_active_checksum_uidx" ON "legacy_migration_batches" USING btree ("organization_id","source_system","batch_kind","manifest_checksum") WHERE "legacy_migration_batches"."status" IN ('applying', 'applied');--> statement-breakpoint
CREATE INDEX "legacy_batches_org_status_created_idx" ON "legacy_migration_batches" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "legacy_staging_org_batch_class_idx" ON "legacy_staging_records" USING btree ("organization_id","batch_id","classification");--> statement-breakpoint
CREATE INDEX "legacy_staging_org_entity_legacy_idx" ON "legacy_staging_records" USING btree ("organization_id","entity_type","legacy_id");--> statement-breakpoint
-- Permissões administrativas de migração de dados legados (Plano 05A), restritas ao proprietário
INSERT INTO "permissions" ("code", "description")
VALUES
  ('migrations:view', 'Consultar lotes, prévias agregadas e mapeamentos de migração legada'),
  ('migrations:manage', 'Executar staging, resolução de conflitos, aplicação e rollback de migração legada')
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code")
VALUES
  ('proprietario', 'migrations:view'),
  ('proprietario', 'migrations:manage')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;