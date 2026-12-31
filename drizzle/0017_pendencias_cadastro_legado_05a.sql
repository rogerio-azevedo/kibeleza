CREATE TABLE "person_registration_pendings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"entity_scope" text NOT NULL,
	"reason_code" text NOT NULL,
	"source_dataset" text,
	"legacy_id" text,
	"batch_id" uuid,
	"description" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution_notes" text,
	"created_by_user_id" text,
	"resolved_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "person_pendings_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "person_pendings_scope_chk" CHECK ("person_registration_pendings"."entity_scope" IN ('customer', 'professional')),
	CONSTRAINT "person_pendings_reason_chk" CHECK ("person_registration_pendings"."reason_code" IN ('missing_valid_phone', 'duplicate_cpf_cleared', 'invalid_cpf_cleared', 'invalid_email_cleared', 'invalid_birth_date_cleared', 'invalid_secondary_phone_cleared', 'invalid_address_cleared', 'shared_contact_separate_identity', 'duplicate_tuple_distinct_id', 'legacy_manager_review', 'other_legacy_review')),
	CONSTRAINT "person_pendings_status_chk" CHECK ("person_registration_pendings"."status" IN ('open', 'resolved'))
);
--> statement-breakpoint
ALTER TABLE "persons" DROP CONSTRAINT "persons_phone_e164_chk";--> statement-breakpoint
ALTER TABLE "persons" ALTER COLUMN "phone_raw" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "persons" ALTER COLUMN "phone_e164" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "persons" ADD COLUMN "contact_status" text DEFAULT 'valid' NOT NULL;--> statement-breakpoint
ALTER TABLE "person_registration_pendings" ADD CONSTRAINT "person_registration_pendings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_registration_pendings" ADD CONSTRAINT "person_registration_pendings_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_registration_pendings" ADD CONSTRAINT "person_registration_pendings_resolved_by_user_id_user_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_registration_pendings" ADD CONSTRAINT "person_pendings_org_person_fk" FOREIGN KEY ("organization_id","person_id") REFERENCES "public"."persons"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_registration_pendings" ADD CONSTRAINT "person_pendings_org_batch_fk" FOREIGN KEY ("organization_id","batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "person_pendings_org_open_uq" ON "person_registration_pendings" USING btree ("organization_id","person_id","entity_scope","reason_code") WHERE "person_registration_pendings"."status" = 'open';--> statement-breakpoint
CREATE INDEX "person_pendings_org_scope_status_idx" ON "person_registration_pendings" USING btree ("organization_id","entity_scope","status","person_id");--> statement-breakpoint
CREATE INDEX "person_pendings_org_batch_idx" ON "person_registration_pendings" USING btree ("organization_id","batch_id");--> statement-breakpoint
ALTER TABLE "persons" ADD CONSTRAINT "persons_contact_status_chk" CHECK ("persons"."contact_status" IN ('valid', 'pending_phone'));--> statement-breakpoint
ALTER TABLE "persons" ADD CONSTRAINT "persons_phone_contact_consistency_chk" CHECK (("persons"."contact_status" = 'valid' AND "persons"."phone_raw" IS NOT NULL AND "persons"."phone_e164" IS NOT NULL) OR ("persons"."contact_status" = 'pending_phone' AND "persons"."phone_raw" IS NULL AND "persons"."phone_e164" IS NULL));--> statement-breakpoint
ALTER TABLE "persons" ADD CONSTRAINT "persons_phone_e164_chk" CHECK ("persons"."phone_e164" IS NULL OR "persons"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$');