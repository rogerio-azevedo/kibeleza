CREATE TABLE "customer_communication_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"purpose" text NOT NULL,
	"status" text NOT NULL,
	"collection_source" text NOT NULL,
	"recorded_by_user_id" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_consents_channel_chk" CHECK ("customer_communication_consents"."channel" IN ('whatsapp', 'sms', 'email')),
	CONSTRAINT "customer_consents_purpose_chk" CHECK ("customer_communication_consents"."purpose" IN ('transactional', 'marketing')),
	CONSTRAINT "customer_consents_status_chk" CHECK ("customer_communication_consents"."status" IN ('granted', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "customer_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"origin_location_id" uuid,
	"acquisition_origin" text,
	"referral_note" text,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"legacy_external_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "customer_profiles_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "customer_profiles_org_person_uq" UNIQUE("organization_id","person_id"),
	CONSTRAINT "customer_profiles_status_chk" CHECK ("customer_profiles"."status" IN ('active', 'inactive')),
	CONSTRAINT "customer_profiles_version_chk" CHECK ("customer_profiles"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "persons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text,
	"full_name" text NOT NULL,
	"full_name_normalized" text NOT NULL,
	"phone_raw" text NOT NULL,
	"phone_e164" text NOT NULL,
	"secondary_phone_raw" text,
	"secondary_phone_e164" text,
	"email" text,
	"cpf" text,
	"birth_date" date,
	"photo_url" text,
	"address" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "persons_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "persons_phone_e164_chk" CHECK ("persons"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "persons_secondary_phone_e164_chk" CHECK ("persons"."secondary_phone_e164" IS NULL OR "persons"."secondary_phone_e164" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "persons_email_canonical_chk" CHECK ("persons"."email" IS NULL OR "persons"."email" = lower(btrim("persons"."email"))),
	CONSTRAINT "persons_cpf_digits_chk" CHECK ("persons"."cpf" IS NULL OR "persons"."cpf" ~ '^[0-9]{11}$'),
	CONSTRAINT "persons_status_chk" CHECK ("persons"."status" IN ('active', 'inactive')),
	CONSTRAINT "persons_version_chk" CHECK ("persons"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "customer_communication_consents" ADD CONSTRAINT "customer_communication_consents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_communication_consents" ADD CONSTRAINT "customer_communication_consents_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_communication_consents" ADD CONSTRAINT "customer_consents_org_profile_fk" FOREIGN KEY ("organization_id","customer_profile_id") REFERENCES "public"."customer_profiles"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_org_person_fk" FOREIGN KEY ("organization_id","person_id") REFERENCES "public"."persons"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_org_origin_location_fk" FOREIGN KEY ("organization_id","origin_location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "persons" ADD CONSTRAINT "persons_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "persons" ADD CONSTRAINT "persons_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_consents_org_profile_recorded_idx" ON "customer_communication_consents" USING btree ("organization_id","customer_profile_id","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_profiles_org_legacy_uidx" ON "customer_profiles" USING btree ("organization_id","legacy_external_id") WHERE "customer_profiles"."legacy_external_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "customer_profiles_org_status_created_idx" ON "customer_profiles" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "persons_org_user_uidx" ON "persons" USING btree ("organization_id","user_id") WHERE "persons"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "persons_org_cpf_uidx" ON "persons" USING btree ("organization_id","cpf") WHERE "persons"."cpf" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "persons_org_status_name_idx" ON "persons" USING btree ("organization_id","status","full_name_normalized");--> statement-breakpoint
CREATE INDEX "persons_org_phone_idx" ON "persons" USING btree ("organization_id","phone_e164");--> statement-breakpoint
CREATE INDEX "persons_org_email_idx" ON "persons" USING btree ("organization_id","email");