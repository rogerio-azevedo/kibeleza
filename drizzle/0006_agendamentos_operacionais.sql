CREATE TABLE "appointments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"professional_profile_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"timezone" text NOT NULL,
	"service_name_snapshot" text NOT NULL,
	"duration_minutes_snapshot" integer NOT NULL,
	"price_cents_snapshot" integer,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"notes" text,
	"cancellation_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by_user_id" text,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointments_time_order_chk" CHECK ("appointments"."ends_at" > "appointments"."starts_at"),
	CONSTRAINT "appointments_duration_snapshot_chk" CHECK ("appointments"."duration_minutes_snapshot" >= 5 AND "appointments"."duration_minutes_snapshot" <= 600),
	CONSTRAINT "appointments_price_snapshot_chk" CHECK ("appointments"."price_cents_snapshot" IS NULL OR "appointments"."price_cents_snapshot" >= 0),
	CONSTRAINT "appointments_status_chk" CHECK ("appointments"."status" IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "appointments_version_chk" CHECK ("appointments"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_cancelled_by_user_id_user_id_fk" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_org_customer_fk" FOREIGN KEY ("organization_id","customer_profile_id") REFERENCES "public"."customer_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_org_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_org_idempotency_uidx" ON "appointments" USING btree ("organization_id","idempotency_key") WHERE "appointments"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "appointments_org_prof_time_idx" ON "appointments" USING btree ("organization_id","professional_profile_id","starts_at","ends_at");--> statement-breakpoint
CREATE INDEX "appointments_org_loc_time_idx" ON "appointments" USING btree ("organization_id","location_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_org_customer_time_idx" ON "appointments" USING btree ("organization_id","customer_profile_id","starts_at");