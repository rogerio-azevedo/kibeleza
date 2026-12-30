CREATE TABLE "location_operating_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"start_minute" integer NOT NULL,
	"end_minute" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loc_operating_hours_weekday_chk" CHECK ("location_operating_hours"."weekday" >= 0 AND "location_operating_hours"."weekday" <= 6),
	CONSTRAINT "loc_operating_hours_range_chk" CHECK ("location_operating_hours"."start_minute" >= 0 AND "location_operating_hours"."end_minute" <= 1440 AND "location_operating_hours"."end_minute" > "location_operating_hours"."start_minute")
);
--> statement-breakpoint
CREATE TABLE "professional_schedule_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid,
	"professional_profile_id" uuid NOT NULL,
	"exception_date" date NOT NULL,
	"kind" text NOT NULL,
	"start_minute" integer,
	"end_minute" integer,
	"reason" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prof_exceptions_kind_chk" CHECK ("professional_schedule_exceptions"."kind" IN ('block', 'day_off', 'extension')),
	CONSTRAINT "prof_exceptions_range_chk" CHECK (("professional_schedule_exceptions"."kind" = 'day_off' AND "professional_schedule_exceptions"."start_minute" IS NULL AND "professional_schedule_exceptions"."end_minute" IS NULL) OR ("professional_schedule_exceptions"."kind" IN ('block', 'extension') AND "professional_schedule_exceptions"."start_minute" IS NOT NULL AND "professional_schedule_exceptions"."end_minute" IS NOT NULL AND "professional_schedule_exceptions"."start_minute" >= 0 AND "professional_schedule_exceptions"."end_minute" <= 1440 AND "professional_schedule_exceptions"."end_minute" > "professional_schedule_exceptions"."start_minute"))
);
--> statement-breakpoint
CREATE TABLE "professional_services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"professional_profile_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"custom_duration_minutes" integer,
	"custom_price_cents" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prof_services_org_loc_prof_svc_uq" UNIQUE("organization_id","location_id","professional_profile_id","service_id"),
	CONSTRAINT "prof_services_custom_duration_chk" CHECK ("professional_services"."custom_duration_minutes" IS NULL OR ("professional_services"."custom_duration_minutes" >= 5 AND "professional_services"."custom_duration_minutes" <= 600)),
	CONSTRAINT "prof_services_custom_price_chk" CHECK ("professional_services"."custom_price_cents" IS NULL OR "professional_services"."custom_price_cents" >= 0),
	CONSTRAINT "prof_services_status_chk" CHECK ("professional_services"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "professional_weekly_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"professional_profile_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"start_minute" integer NOT NULL,
	"end_minute" integer NOT NULL,
	"effective_from" date,
	"effective_until" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prof_weekly_weekday_chk" CHECK ("professional_weekly_schedules"."weekday" >= 0 AND "professional_weekly_schedules"."weekday" <= 6),
	CONSTRAINT "prof_weekly_range_chk" CHECK ("professional_weekly_schedules"."start_minute" >= 0 AND "professional_weekly_schedules"."end_minute" <= 1440 AND "professional_weekly_schedules"."end_minute" > "professional_weekly_schedules"."start_minute"),
	CONSTRAINT "prof_weekly_effective_dates_chk" CHECK ("professional_weekly_schedules"."effective_until" IS NULL OR "professional_weekly_schedules"."effective_from" IS NULL OR "professional_weekly_schedules"."effective_until" >= "professional_weekly_schedules"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "service_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_normalized" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_categories_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "service_categories_org_name_uq" UNIQUE("organization_id","name_normalized"),
	CONSTRAINT "service_categories_status_chk" CHECK ("service_categories"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"category_id" uuid,
	"name" text NOT NULL,
	"name_normalized" text NOT NULL,
	"description" text,
	"duration_minutes" integer NOT NULL,
	"price_cents" integer,
	"bookable" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "services_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "services_duration_chk" CHECK ("services"."duration_minutes" >= 5 AND "services"."duration_minutes" <= 600),
	CONSTRAINT "services_price_cents_chk" CHECK ("services"."price_cents" IS NULL OR "services"."price_cents" >= 0),
	CONSTRAINT "services_status_chk" CHECK ("services"."status" IN ('active', 'inactive')),
	CONSTRAINT "services_version_chk" CHECK ("services"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "location_operating_hours" ADD CONSTRAINT "location_operating_hours_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_operating_hours" ADD CONSTRAINT "loc_operating_hours_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedule_exceptions" ADD CONSTRAINT "professional_schedule_exceptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedule_exceptions" ADD CONSTRAINT "professional_schedule_exceptions_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedule_exceptions" ADD CONSTRAINT "prof_exceptions_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedule_exceptions" ADD CONSTRAINT "prof_exceptions_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_services" ADD CONSTRAINT "professional_services_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_services" ADD CONSTRAINT "prof_services_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_services" ADD CONSTRAINT "prof_services_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_services" ADD CONSTRAINT "prof_services_org_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_weekly_schedules" ADD CONSTRAINT "professional_weekly_schedules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_weekly_schedules" ADD CONSTRAINT "prof_weekly_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_weekly_schedules" ADD CONSTRAINT "prof_weekly_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_categories" ADD CONSTRAINT "service_categories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_org_category_fk" FOREIGN KEY ("organization_id","category_id") REFERENCES "public"."service_categories"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loc_operating_hours_org_loc_weekday_idx" ON "location_operating_hours" USING btree ("organization_id","location_id","weekday");--> statement-breakpoint
CREATE INDEX "prof_exceptions_org_prof_date_idx" ON "professional_schedule_exceptions" USING btree ("organization_id","professional_profile_id","exception_date");--> statement-breakpoint
CREATE INDEX "prof_services_org_loc_svc_status_idx" ON "professional_services" USING btree ("organization_id","location_id","service_id","status");--> statement-breakpoint
CREATE INDEX "prof_weekly_org_prof_weekday_idx" ON "professional_weekly_schedules" USING btree ("organization_id","professional_profile_id","weekday");--> statement-breakpoint
CREATE INDEX "services_org_status_name_idx" ON "services" USING btree ("organization_id","status","name_normalized");

--> statement-breakpoint
INSERT INTO "permissions" ("code", "description") VALUES
  ('services:view', 'Consultar catálogo de serviços, habilitações e disponibilidade da unidade'),
  ('services:manage', 'Gerenciar catálogo de serviços, habilitações e grades de horários')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code") VALUES
  ('proprietario', 'services:view'),
  ('proprietario', 'services:manage'),
  ('gestor', 'services:view'),
  ('gestor', 'services:manage'),
  ('recepcionista', 'services:view')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;
