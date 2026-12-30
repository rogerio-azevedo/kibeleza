import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

export const PLATFORM_ADMIN_ROLES = ["superadmin"] as const;
export type PlatformAdminRole = (typeof PLATFORM_ADMIN_ROLES)[number];

export const PLATFORM_ADMIN_STATUSES = ["active", "revoked"] as const;
export type PlatformAdminStatus = (typeof PLATFORM_ADMIN_STATUSES)[number];

/**
 * Autoridade administrativa global da plataforma SaaS.
 * Totalmente separada de vínculos operacionais de salões (memberships):
 * - Concedida somente via bootstrap administrativo controlado.
 * - Não é editável por campos de perfil do cliente.
 * - Não concede acesso implícito a dados operacionais de nenhum salão.
 */
export const platformAdmins = pgTable(
  "platform_admins",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role")
      .$type<PlatformAdminRole>()
      .notNull()
      .default("superadmin"),
    status: text("status")
      .$type<PlatformAdminStatus>()
      .notNull()
      .default("active"),
    grantedBy: text("granted_by").notNull(),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("platform_admins_status_idx").on(table.status),
    check("platform_admins_role_chk", sql`${table.role} IN ('superadmin')`),
    check(
      "platform_admins_status_chk",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
  ],
);
