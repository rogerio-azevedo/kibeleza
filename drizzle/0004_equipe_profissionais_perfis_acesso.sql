CREATE TABLE "membership_access_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"granted_by_user_id" text,
	"revoked_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "membership_profiles_status_chk" CHECK ("membership_access_profiles"."status" IN ('active', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "professional_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"staff_member_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"specialty" text,
	"color_token" text DEFAULT 'terracotta' NOT NULL,
	"accepts_bookings" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "professional_profiles_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "professional_profiles_org_person_uq" UNIQUE("organization_id","person_id"),
	CONSTRAINT "professional_profiles_org_staff_uq" UNIQUE("organization_id","staff_member_id"),
	CONSTRAINT "professional_profiles_color_chk" CHECK ("professional_profiles"."color_token" IN ('terracotta', 'sage', 'amber', 'plum', 'slate', 'espresso')),
	CONSTRAINT "professional_profiles_status_chk" CHECK ("professional_profiles"."status" IN ('active', 'inactive')),
	CONSTRAINT "professional_profiles_version_chk" CHECK ("professional_profiles"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "staff_location_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"staff_member_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_location_links_org_staff_loc_uq" UNIQUE("organization_id","staff_member_id","location_id"),
	CONSTRAINT "staff_location_links_status_chk" CHECK ("staff_location_links"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "staff_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"job_title" text,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "staff_members_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "staff_members_org_person_uq" UNIQUE("organization_id","person_id"),
	CONSTRAINT "staff_members_status_chk" CHECK ("staff_members"."status" IN ('active', 'inactive')),
	CONSTRAINT "staff_members_version_chk" CHECK ("staff_members"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "tenant_access_profile_permissions" (
	"organization_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"permission_code" text NOT NULL,
	CONSTRAINT "tenant_access_profile_permissions_pk" PRIMARY KEY("profile_id","permission_code")
);
--> statement-breakpoint
CREATE TABLE "tenant_access_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"scope_level" text DEFAULT 'location' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "tenant_access_profiles_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "tenant_access_profiles_org_slug_uq" UNIQUE("organization_id","slug"),
	CONSTRAINT "tenant_access_profiles_scope_chk" CHECK ("tenant_access_profiles"."scope_level" = 'location'),
	CONSTRAINT "tenant_access_profiles_status_chk" CHECK ("tenant_access_profiles"."status" IN ('active', 'inactive')),
	CONSTRAINT "tenant_access_profiles_version_chk" CHECK ("tenant_access_profiles"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "membership_access_profiles" ADD CONSTRAINT "membership_access_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_access_profiles" ADD CONSTRAINT "membership_access_profiles_granted_by_user_id_user_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_access_profiles" ADD CONSTRAINT "membership_access_profiles_revoked_by_user_id_user_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_access_profiles" ADD CONSTRAINT "membership_profiles_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_access_profiles" ADD CONSTRAINT "membership_profiles_org_membership_fk" FOREIGN KEY ("organization_id","membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_access_profiles" ADD CONSTRAINT "membership_profiles_org_profile_fk" FOREIGN KEY ("organization_id","profile_id") REFERENCES "public"."tenant_access_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_org_person_fk" FOREIGN KEY ("organization_id","person_id") REFERENCES "public"."persons"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_org_staff_fk" FOREIGN KEY ("organization_id","staff_member_id") REFERENCES "public"."staff_members"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_location_links" ADD CONSTRAINT "staff_location_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_location_links" ADD CONSTRAINT "staff_location_links_org_staff_fk" FOREIGN KEY ("organization_id","staff_member_id") REFERENCES "public"."staff_members"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_location_links" ADD CONSTRAINT "staff_location_links_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_members" ADD CONSTRAINT "staff_members_org_person_fk" FOREIGN KEY ("organization_id","person_id") REFERENCES "public"."persons"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_access_profile_permissions" ADD CONSTRAINT "tenant_access_profile_permissions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_access_profile_permissions" ADD CONSTRAINT "tenant_access_profile_permissions_permission_code_permissions_code_fk" FOREIGN KEY ("permission_code") REFERENCES "public"."permissions"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_access_profile_permissions" ADD CONSTRAINT "tenant_profile_perms_org_profile_fk" FOREIGN KEY ("organization_id","profile_id") REFERENCES "public"."tenant_access_profiles"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_access_profiles" ADD CONSTRAINT "tenant_access_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_access_profiles" ADD CONSTRAINT "tenant_access_profiles_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_access_profiles" ADD CONSTRAINT "tenant_access_profiles_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "membership_profiles_active_uidx" ON "membership_access_profiles" USING btree ("membership_id","profile_id") WHERE "membership_access_profiles"."status" = 'active';--> statement-breakpoint
CREATE INDEX "membership_profiles_org_profile_status_idx" ON "membership_access_profiles" USING btree ("organization_id","profile_id","status");--> statement-breakpoint
CREATE INDEX "membership_profiles_membership_status_idx" ON "membership_access_profiles" USING btree ("membership_id","status");--> statement-breakpoint
CREATE INDEX "professional_profiles_org_status_bookings_idx" ON "professional_profiles" USING btree ("organization_id","status","accepts_bookings");--> statement-breakpoint
CREATE INDEX "staff_location_links_org_loc_status_idx" ON "staff_location_links" USING btree ("organization_id","location_id","status");--> statement-breakpoint
CREATE INDEX "staff_members_org_status_idx" ON "staff_members" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "tenant_access_profiles_org_status_idx" ON "tenant_access_profiles" USING btree ("organization_id","status");