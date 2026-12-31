-- Plano 04K: Motor de condições comerciais especiais por pessoa no contexto do salão.
CREATE TABLE "person_commercial_conditions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "person_id" uuid NOT NULL,
  "permanent_discount_bps" integer DEFAULT 0 NOT NULL,
  "commission_only" boolean DEFAULT false NOT NULL,
  "notes" text,
  "version" integer DEFAULT 1 NOT NULL,
  "updated_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "person_comm_cond_org_id_uq" UNIQUE("organization_id", "id"),
  CONSTRAINT "person_comm_cond_org_person_uq" UNIQUE("organization_id", "person_id"),
  CONSTRAINT "person_comm_cond_discount_bps_chk" CHECK ("permanent_discount_bps" >= 0 AND "permanent_discount_bps" <= 10000),
  CONSTRAINT "person_comm_cond_version_chk" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "person_commercial_condition_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "condition_id" uuid NOT NULL,
  "person_id" uuid NOT NULL,
  "version" integer NOT NULL,
  "permanent_discount_bps" integer NOT NULL,
  "commission_only" boolean NOT NULL,
  "reason" text NOT NULL,
  "changed_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "person_comm_cond_rev_org_id_uq" UNIQUE("organization_id", "id"),
  CONSTRAINT "person_comm_cond_rev_cond_ver_uq" UNIQUE("condition_id", "version"),
  CONSTRAINT "person_comm_cond_rev_discount_bps_chk" CHECK ("permanent_discount_bps" >= 0 AND "permanent_discount_bps" <= 10000),
  CONSTRAINT "person_comm_cond_rev_version_chk" CHECK ("version" >= 1),
  CONSTRAINT "person_comm_cond_rev_reason_chk" CHECK (length(btrim("reason")) >= 3)
);
--> statement-breakpoint
ALTER TABLE "person_commercial_conditions"
  ADD CONSTRAINT "person_commercial_conditions_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "person_commercial_conditions"
  ADD CONSTRAINT "person_commercial_conditions_updated_by_user_id_user_id_fk"
  FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "person_commercial_conditions"
  ADD CONSTRAINT "person_comm_cond_org_person_fk"
  FOREIGN KEY ("organization_id", "person_id") REFERENCES "public"."persons"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "person_commercial_condition_revisions"
  ADD CONSTRAINT "person_commercial_condition_revisions_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "person_commercial_condition_revisions"
  ADD CONSTRAINT "person_commercial_condition_revisions_changed_by_user_id_user_id_fk"
  FOREIGN KEY ("changed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "person_commercial_condition_revisions"
  ADD CONSTRAINT "person_comm_cond_rev_org_cond_fk"
  FOREIGN KEY ("organization_id", "condition_id") REFERENCES "public"."person_commercial_conditions"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "person_commercial_condition_revisions"
  ADD CONSTRAINT "person_comm_cond_rev_org_person_fk"
  FOREIGN KEY ("organization_id", "person_id") REFERENCES "public"."persons"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "person_comm_cond_org_active_idx"
  ON "person_commercial_conditions" USING btree ("organization_id", "commission_only", "permanent_discount_bps");
--> statement-breakpoint
CREATE INDEX "person_comm_cond_rev_org_person_idx"
  ON "person_commercial_condition_revisions" USING btree ("organization_id", "person_id", "version");
--> statement-breakpoint
ALTER TABLE "command_items"
  ADD COLUMN "commercial_condition_mode" text DEFAULT 'none' NOT NULL,
  ADD COLUMN "commercial_condition_id" uuid,
  ADD COLUMN "commercial_condition_revision_id" uuid,
  ADD COLUMN "commercial_condition_version" integer,
  ADD COLUMN "commercial_discount_bps_snapshot" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "commercial_commission_only_snapshot" boolean DEFAULT false NOT NULL,
  ADD COLUMN "commercial_rule_id_snapshot" uuid,
  ADD COLUMN "commercial_rule_version_snapshot" integer,
  ADD COLUMN "commercial_original_commission_cents" integer,
  ADD COLUMN "commercial_executor_commission_cents" integer,
  ADD COLUMN "commercial_effective_commission_bps" integer,
  ADD COLUMN "commercial_salon_share_cents" integer,
  ADD COLUMN "commercial_pricing_snapshot" jsonb;
--> statement-breakpoint
ALTER TABLE "command_items"
  ADD CONSTRAINT "command_items_org_comm_cond_fk"
  FOREIGN KEY ("organization_id", "commercial_condition_id") REFERENCES "public"."person_commercial_conditions"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_items"
  ADD CONSTRAINT "command_items_org_comm_cond_rev_fk"
  FOREIGN KEY ("organization_id", "commercial_condition_revision_id") REFERENCES "public"."person_commercial_condition_revisions"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_items"
  ADD CONSTRAINT "command_items_commercial_mode_chk"
  CHECK ("commercial_condition_mode" IN ('none', 'permanent_discount', 'commission_only', 'commission_only_with_discount'));
--> statement-breakpoint
ALTER TABLE "command_items"
  ADD CONSTRAINT "command_items_commercial_bps_chk"
  CHECK ("commercial_discount_bps_snapshot" >= 0 AND "commercial_discount_bps_snapshot" <= 10000 AND ("commercial_effective_commission_bps" IS NULL OR ("commercial_effective_commission_bps" >= 0 AND "commercial_effective_commission_bps" <= 10000)));
--> statement-breakpoint
ALTER TABLE "command_items"
  ADD CONSTRAINT "command_items_commercial_amounts_chk"
  CHECK (("commercial_original_commission_cents" IS NULL OR "commercial_original_commission_cents" >= 0) AND ("commercial_executor_commission_cents" IS NULL OR "commercial_executor_commission_cents" >= 0) AND ("commercial_salon_share_cents" IS NULL OR "commercial_salon_share_cents" >= 0));
--> statement-breakpoint
ALTER TABLE "commission_entries"
  ADD COLUMN "commercial_condition_mode" text DEFAULT 'none' NOT NULL,
  ADD COLUMN "commercial_condition_revision_id" uuid,
  ADD COLUMN "commercial_discount_bps_snapshot" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "commercial_commission_only_snapshot" boolean DEFAULT false NOT NULL,
  ADD COLUMN "commercial_original_commission_cents" integer,
  ADD COLUMN "commercial_effective_commission_bps" integer,
  ADD COLUMN "commercial_salon_share_cents" integer;
--> statement-breakpoint
ALTER TABLE "commission_entries"
  ADD CONSTRAINT "commission_entries_org_comm_rev_fk"
  FOREIGN KEY ("organization_id", "commercial_condition_revision_id") REFERENCES "public"."person_commercial_condition_revisions"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "commission_entries"
  ADD CONSTRAINT "commission_entries_commercial_mode_chk"
  CHECK ("commercial_condition_mode" IN ('none', 'permanent_discount', 'commission_only', 'commission_only_with_discount'));
--> statement-breakpoint
ALTER TABLE "commission_entries"
  ADD CONSTRAINT "commission_entries_commercial_bps_chk"
  CHECK ("commercial_discount_bps_snapshot" >= 0 AND "commercial_discount_bps_snapshot" <= 10000 AND ("commercial_effective_commission_bps" IS NULL OR ("commercial_effective_commission_bps" >= 0 AND "commercial_effective_commission_bps" <= 10000)));
--> statement-breakpoint
INSERT INTO "permissions" ("code", "description")
VALUES ('commercial_conditions:manage', 'Gerenciar condições comerciais especiais (desconto permanente e somente comissão) por pessoa no salão')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code")
VALUES
  ('proprietario', 'commercial_conditions:manage'),
  ('gestor', 'commercial_conditions:manage')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;
