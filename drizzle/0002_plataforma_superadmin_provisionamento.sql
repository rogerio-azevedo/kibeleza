CREATE TABLE "platform_admins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'superadmin' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"granted_by" text NOT NULL,
	"revoked_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "platform_admins_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "platform_admins_role_chk" CHECK ("platform_admins"."role" IN ('superadmin')),
	CONSTRAINT "platform_admins_status_chk" CHECK ("platform_admins"."status" IN ('active', 'revoked'))
);
--> statement-breakpoint
ALTER TABLE "organizations" DROP CONSTRAINT "organizations_status_chk";--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "initial_location_id" uuid;--> statement-breakpoint
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_revoked_by_user_id_user_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_admins_status_idx" ON "platform_admins" USING btree ("status");--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_org_initial_location_fk" FOREIGN KEY ("organization_id","initial_location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_status_chk" CHECK ("organizations"."status" IN ('active', 'suspended', 'inactive', 'archived'));--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_initial_location_scope_chk" CHECK ("invitations"."scope_type" = 'organization' OR "invitations"."initial_location_id" IS NULL);