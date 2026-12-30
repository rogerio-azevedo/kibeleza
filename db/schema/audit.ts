import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { locations, organizations } from "./tenants";

export const AUDIT_OUTCOMES = [
  "succeeded",
  "allowed",
  "denied",
  "failed",
] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export type AuditMetadata = Record<string, string | number | boolean | null>;

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    locationId: uuid("location_id").references(() => locations.id, {
      onDelete: "set null",
    }),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    outcome: text("outcome").$type<AuditOutcome>().notNull(),
    metadata: jsonb("metadata").$type<AuditMetadata>().notNull().default({}),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_events_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("audit_events_loc_created_idx").on(table.locationId, table.createdAt),
    index("audit_events_actor_created_idx").on(
      table.actorUserId,
      table.createdAt,
    ),
    index("audit_events_action_created_idx").on(table.action, table.createdAt),
    check(
      "audit_events_outcome_chk",
      sql`${table.outcome} IN ('succeeded', 'allowed', 'denied', 'failed')`,
    ),
  ],
);
