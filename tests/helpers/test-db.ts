import { Pool } from "pg";
import { closeDb } from "@/db";
import { runMigrations } from "@/db/migrate";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { resetAuthInstanceForTests } from "@/modules/auth/auth";
import { clearSyntheticOutbox } from "@/modules/auth/email-delivery";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres@127.0.0.1:55499/kibeleza_test";

export const TEST_AUTH_SECRET =
  "test-secret-kibeleza-isolated-environment-32-chars-min-2026";

export function configureIsolatedTestEnv(databaseUrl: string = TEST_DATABASE_URL) {
  assertIsolatedLocalDatabase(databaseUrl, "vitest");
  process.env.DATABASE_URL = databaseUrl;
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  process.env.AUTH_EMAIL_DELIVERY = "synthetic";
  delete process.env.AUTH_SYNTHETIC_OUTBOX_FILE;
  resetAuthInstanceForTests();
  clearSyntheticOutbox();
}

export async function resetAndMigrateTestDatabase(
  databaseUrl: string = TEST_DATABASE_URL,
): Promise<void> {
  assertIsolatedLocalDatabase(databaseUrl, "vitest:reset");
  await closeDb();

  const pool = new Pool({ connectionString: databaseUrl, max: 1, ssl: false });
  try {
    await pool.query("DROP SCHEMA IF EXISTS public CASCADE;");
    await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE;");
    await pool.query("CREATE SCHEMA public;");
  } finally {
    await pool.end();
  }

  await runMigrations(databaseUrl, { allowRemote: false });
  configureIsolatedTestEnv(databaseUrl);
}

export async function truncateOperationalTables(
  databaseUrl: string = TEST_DATABASE_URL,
): Promise<void> {
  assertIsolatedLocalDatabase(databaseUrl, "vitest:truncate");
  const pool = new Pool({ connectionString: databaseUrl, max: 1, ssl: false });
  try {
    await pool.query(`
      TRUNCATE TABLE
        "package_session_value_snapshots",
        "package_paid_allocations",
        "package_session_ledger",
        "package_balance_eligibilities",
        "package_service_compositions",
        "legacy_fiscal_documents",
        "person_registration_pendings",
        "legacy_staging_records",
        "legacy_entity_mappings",
        "legacy_migration_batches",
        "fiscal_notifications",
        "fiscal_artifacts",
        "fiscal_events",
        "fiscal_attempts",
        "fiscal_jobs",
        "fiscal_document_items",
        "fiscal_documents",
        "fiscal_sequences",
        "fiscal_product_profiles",
        "fiscal_service_profiles",
        "fiscal_certificates",
        "fiscal_issuer_locations",
        "fiscal_issuers",
        "service_material_templates",
        "inventory_counts",
        "stock_movements",
        "product_location_stocks",
        "tip_payout_entries",
        "professional_settlement_adjustments",
        "professional_settlement_deductions",
        "professional_advance_installments",
        "professional_advances",
        "professional_consumption_debits",
        "commission_entries",
        "commission_payouts",
        "commission_rules",
        "organization_commission_settings",
        "financial_settlements",
        "ledger_entries",
        "payables",
        "receivables",
        "cash_sessions",
        "expense_categories",
        "financial_accounts",
        "command_payment_installments",
        "command_payments",
        "payment_method_rules",
        "payment_methods",
        "command_history_events",
        "command_items",
        "commands",
        "location_command_counters",
        "products",
        "product_categories",
        "appointments",
        "professional_schedule_exceptions",
        "professional_weekly_schedules",
        "location_operating_hours",
        "professional_services",
        "services",
        "service_categories",
        "membership_access_profiles",
        "tenant_access_profile_permissions",
        "tenant_access_profiles",
        "professional_profiles",
        "staff_location_links",
        "staff_members",
        "customer_communication_consents",
        "customer_profiles",
        "person_commercial_condition_revisions",
        "person_commercial_conditions",
        "persons",
        "audit_events",
        "platform_admins",
        "invitations",
        "role_assignments",
        "memberships",
        "locations",
        "organizations",
        "rate_limit",
        "verification",
        "account",
        "session",
        "user"
      RESTART IDENTITY CASCADE;
    `);
  } finally {
    await pool.end();
  }
  clearSyntheticOutbox();
}

export function extractCookieHeaderFromSetCookie(
  headers: Headers | undefined,
): string {
  if (!headers) return "";
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie") ?? ""].filter(Boolean);

  return setCookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}
