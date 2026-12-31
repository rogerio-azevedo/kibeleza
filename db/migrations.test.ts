import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { runMigrations } from "@/db/migrate";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { TEST_DATABASE_URL } from "@/tests/helpers/test-db";

const MIGRATION_TEST_DB_URL = TEST_DATABASE_URL;

describe("Migrações Drizzle e rollback em PostgreSQL descartável", () => {
  afterAll(async () => {
    // Deixa o banco de teste migrado e limpo para as próximas suítes.
    await runMigrations(MIGRATION_TEST_DB_URL, { allowRemote: false });
  });

  it("aplica migrações, valida constraints multi-tenant, executa rollback limpo e reaplica", async () => {
    assertIsolatedLocalDatabase(MIGRATION_TEST_DB_URL, "migrations.test");

    const pool = new Pool({
      connectionString: MIGRATION_TEST_DB_URL,
      max: 1,
      ssl: false,
    });

    try {
      await pool.query("DROP SCHEMA IF EXISTS public CASCADE;");
      await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE;");
      await pool.query("CREATE SCHEMA public;");

      // 1) Aplica migrações versionadas
      await runMigrations(MIGRATION_TEST_DB_URL, { allowRemote: false });

      const tablesResult = await pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;",
      );
      expect(tablesResult.rows.map((r) => r.tablename)).toEqual([
        "account",
        "appointments",
        "audit_events",
        "cash_sessions",
        "command_history_events",
        "command_items",
        "command_payment_installments",
        "command_payments",
        "commands",
        "commission_entries",
        "commission_payouts",
        "commission_rules",
        "customer_communication_consents",
        "customer_profiles",
        "expense_categories",
        "financial_accounts",
        "financial_settlements",
        "fiscal_artifacts",
        "fiscal_attempts",
        "fiscal_certificates",
        "fiscal_document_items",
        "fiscal_documents",
        "fiscal_events",
        "fiscal_issuer_locations",
        "fiscal_issuers",
        "fiscal_jobs",
        "fiscal_notifications",
        "fiscal_product_profiles",
        "fiscal_sequences",
        "fiscal_service_profiles",
        "inventory_counts",
        "invitations",
        "ledger_entries",
        "legacy_entity_mappings",
        "legacy_fiscal_documents",
        "legacy_migration_batches",
        "legacy_package_balances",
        "legacy_package_catalog",
        "legacy_staging_records",
        "location_command_counters",
        "location_operating_hours",
        "locations",
        "membership_access_profiles",
        "memberships",
        "organization_commission_settings",
        "organizations",
        "package_balance_eligibilities",
        "package_contract_openings",
        "package_paid_allocations",
        "package_service_compositions",
        "package_session_ledger",
        "package_session_value_snapshots",
        "payables",
        "payment_method_rules",
        "payment_methods",
        "permissions",
        "person_commercial_condition_revisions",
        "person_commercial_conditions",
        "person_registration_pendings",
        "persons",
        "platform_admins",
        "product_categories",
        "product_location_stocks",
        "products",
        "professional_advance_installments",
        "professional_advances",
        "professional_consumption_debits",
        "professional_profiles",
        "professional_schedule_exceptions",
        "professional_services",
        "professional_settlement_adjustments",
        "professional_settlement_deductions",
        "professional_weekly_schedules",
        "rate_limit",
        "receivables",
        "role_assignments",
        "role_permissions",
        "roles",
        "service_categories",
        "service_material_templates",
        "services",
        "session",
        "staff_location_links",
        "staff_members",
        "stock_movements",
        "tenant_access_profile_permissions",
        "tenant_access_profiles",
        "tip_payout_entries",
        "user",
        "verification",
      ]);

      // 2) Verifica catálogo RBAC semeado pela migration 0001
      const rolesCount = await pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM roles;",
      );
      expect(Number(rolesCount.rows[0]?.count)).toBe(4);
      const ownRole = await pool.query<{permission_code:string}>("SELECT permission_code FROM role_permissions WHERE role_code='profissional' ORDER BY permission_code");
      expect(ownRole.rows.map(row=>row.permission_code)).toEqual(["commissions:view_own","operations:view","profile:view_own","schedule:book_own","schedule:view_own"]);


      // 3) Valida constraint de e-mail canônico no banco (rejeita maiúsculas/espaços)
      await expect(
        pool.query(
          `INSERT INTO "user" (id, name, email) VALUES ('u-bad-email', 'Teste', 'UPPER@EXEMPLO.LOCAL');`,
        ),
      ).rejects.toThrow(/user_email_canonical_chk/);

      // 4) Valida FK composta multi-tenant: não permite vincular location da Org B em membership da Org A
      await pool.query(
        `INSERT INTO "user" (id, name, email) VALUES ('u-fk-test', 'Teste FK', 'fk@exemplo.local');`,
      );
      const orgA = await pool.query<{ id: string }>(
        `INSERT INTO organizations (slug, name) VALUES ('org-fk-a', 'Org A') RETURNING id;`,
      );
      const orgB = await pool.query<{ id: string }>(
        `INSERT INTO organizations (slug, name) VALUES ('org-fk-b', 'Org B') RETURNING id;`,
      );
      const locB = await pool.query<{ id: string }>(
        `INSERT INTO locations (organization_id, slug, name) VALUES ($1, 'loc-b', 'Loc B') RETURNING id;`,
        [orgB.rows[0]!.id],
      );

      await expect(
        pool.query(
          `INSERT INTO memberships (user_id, organization_id, location_id, scope_type) VALUES ('u-fk-test', $1, $2, 'location');`,
          [orgA.rows[0]!.id, locB.rows[0]!.id],
        ),
      ).rejects.toThrow(/memberships_org_location_fk/);

      // Valida status 'suspended' em organizations e constraint de platform_admins
      await pool.query(
        `UPDATE organizations SET status = 'suspended', suspended_at = now() WHERE id = $1;`,
        [orgA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO platform_admins (user_id, role, granted_by) VALUES ('u-fk-test', 'admin_invalido', 'test');`,
        ),
      ).rejects.toThrow(/platform_admins_role_chk/);

      // Valida constraints da Fatia 02A (pessoas/clientes):
      // 1) Telefone precisa ser E.164 válido
      await expect(
        pool.query(
          `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164) VALUES ($1, 'Teste Tel', 'teste tel', '65999', '65999');`,
          [orgA.rows[0]!.id],
        ),
      ).rejects.toThrow(/persons_phone_e164_chk/);

      // 2) Pessoa da Org A não pode ser vinculada a customer_profile da Org B (FK composta)
      const personA = await pool.query<{ id: string }>(
        `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164, cpf) VALUES ($1, 'Maria Teste', 'maria teste', '(65) 99999-1111', '+5565999991111', '01234567890') RETURNING id;`,
        [orgA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO customer_profiles (organization_id, person_id) VALUES ($1, $2);`,
          [orgB.rows[0]!.id, personA.rows[0]!.id],
        ),
      ).rejects.toThrow(/customer_profiles_org_person_fk/);

      // 3) CPF único por organização, mas permitido repetir em outra organização
      await expect(
        pool.query(
          `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164, cpf) VALUES ($1, 'Maria Dup', 'maria dup', '(65) 99999-2222', '+5565999992222', '01234567890');`,
          [orgA.rows[0]!.id],
        ),
      ).rejects.toThrow(/persons_org_cpf_uidx/);
      await pool.query(
        `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164, cpf) VALUES ($1, 'Maria Org B', 'maria org b', '(65) 99999-1111', '+5565999991111', '01234567890');`,
        [orgB.rows[0]!.id],
      );

      // Valida FK composta da Fatia 02B: staff_members e perfis de acesso não cruzam tenants
      await expect(
        pool.query(
          `INSERT INTO staff_members (organization_id, person_id, job_title) VALUES ($1, $2, 'Teste');`,
          [orgB.rows[0]!.id, personA.rows[0]!.id],
        ),
      ).rejects.toThrow(/staff_members_org_person_fk/);

      // Valida constraints multi-tenant da Fatia 05A (migração de dados base)
      await expect(
        pool.query(
          `INSERT INTO legacy_migration_batches (organization_id, location_id, parser_version, manifest_checksum) VALUES ($1, $2, '05a-v1', 'abc123');`,
          [orgA.rows[0]!.id, locB.rows[0]!.id],
        ),
      ).rejects.toThrow(/legacy_batches_org_loc_fk/);

      await expect(
        pool.query(
          `INSERT INTO legacy_entity_mappings (organization_id, entity_type, legacy_id, id_kind, source_dataset, row_fingerprint) VALUES ($1, 'customer_profile', 'provisional:bad', 'official_id', 'customers_active', 'fp1');`,
          [orgA.rows[0]!.id],
        ),
      ).rejects.toThrow(/legacy_mappings_legacy_id_chk/);

      await pool.query(
        `INSERT INTO legacy_entity_mappings (organization_id, entity_type, legacy_id, id_kind, source_dataset, row_fingerprint) VALUES ($1, 'customer_profile', '1001', 'official_id', 'customers_active', 'fp1');`,
        [orgA.rows[0]!.id],
      );
      // Mesmo legacy_id duplicado no mesmo tenant deve ser rejeitado; em outro tenant deve ser permitido
      await expect(
        pool.query(
          `INSERT INTO legacy_entity_mappings (organization_id, entity_type, legacy_id, id_kind, source_dataset, row_fingerprint) VALUES ($1, 'customer_profile', '1001', 'official_id', 'customers_active', 'fp2');`,
          [orgA.rows[0]!.id],
        ),
      ).rejects.toThrow(/legacy_mappings_org_src_entity_legacy_uidx/);
      await pool.query(
        `INSERT INTO legacy_entity_mappings (organization_id, entity_type, legacy_id, id_kind, source_dataset, row_fingerprint) VALUES ($1, 'customer_profile', '1001', 'official_id', 'customers_active', 'fp1');`,
        [orgB.rows[0]!.id],
      );

      // Valida constraints da Fatia 05A (migration 0017): telefone pendente e pendências auditáveis
      // 1) Não permite `contact_status = 'valid'` com telefone nulo
      await expect(
        pool.query(
          `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164, contact_status) VALUES ($1, 'Teste Nulo Valido', 'teste nulo valido', NULL, NULL, 'valid');`,
          [orgA.rows[0]!.id],
        ),
      ).rejects.toThrow(/persons_phone_contact_consistency_chk/);

      // 2) Não permite `contact_status = 'pending_phone'` com telefone preenchido
      await expect(
        pool.query(
          `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164, contact_status) VALUES ($1, 'Teste Pendente Com Tel', 'teste pendente com tel', '(65) 99999-3333', '+5565999993333', 'pending_phone');`,
          [orgA.rows[0]!.id],
        ),
      ).rejects.toThrow(/persons_phone_contact_consistency_chk/);

      // 3) Permite cadastro legado incompleto com `contact_status = 'pending_phone'` e telefone nulo, e impõe FK multi-tenant em person_registration_pendings
      const pendingPersonA = await pool.query<{ id: string }>(
        `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164, contact_status) VALUES ($1, 'Cliente Sem Celular', 'cliente sem celular', NULL, NULL, 'pending_phone') RETURNING id;`,
        [orgA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO person_registration_pendings (organization_id, person_id, entity_scope, reason_code, description) VALUES ($1, $2, 'customer', 'missing_valid_phone', 'Teste cross-tenant');`,
          [orgB.rows[0]!.id, pendingPersonA.rows[0]!.id],
        ),
      ).rejects.toThrow(/person_pendings_org_person_fk/);

      await pool.query(
        `INSERT INTO person_registration_pendings (organization_id, person_id, entity_scope, reason_code, description) VALUES ($1, $2, 'customer', 'missing_valid_phone', 'Celular legado ausente');`,
        [orgA.rows[0]!.id, pendingPersonA.rows[0]!.id],
      );

      // Valida constraints da Fatia 05B (migration 0018):
      // 1) Comanda operacional nova (is_legacy_import=false) exige customer_profile_id
      const locA = await pool.query<{ id: string }>(
        `INSERT INTO locations (organization_id, slug, name) VALUES ($1, 'loc-a', 'Loc A') RETURNING id;`,
        [orgA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO commands (organization_id, location_id, command_number, origin_type, customer_profile_id, is_legacy_import) VALUES ($1, $2, 1, 'walk_in', NULL, false);`,
          [orgA.rows[0]!.id, locA.rows[0]!.id],
        ),
      ).rejects.toThrow(/commands_owner_consistency_chk/);

      // 2) Comanda legada avulsa (is_legacy_import=true) permite customer_profile_id NULL e acréscimo global com motivo
      const legacyCmdA = await pool.query<{ id: string }>(
        `INSERT INTO commands (organization_id, location_id, command_number, origin_type, customer_profile_id, is_legacy_import, legacy_command_code, subtotal_services_cents, gross_subtotal_cents, global_surcharge_cents, global_surcharge_reason, net_total_cents, status) VALUES ($1, $2, 1, 'walk_in', NULL, true, '170000001', 10000, 10000, 500, 'Ajuste legado', 10500, 'closed') RETURNING id;`,
        [orgA.rows[0]!.id, locA.rows[0]!.id],
      );

      // 3) Tabela fiscal histórica isolada (legacy_fiscal_documents): FK multi-tenant e chave única por tenant
      await expect(
        pool.query(
          `INSERT INTO legacy_fiscal_documents (organization_id, location_id, legacy_document_key, legacy_status, amount_cents) VALUES ($1, $2, 'nf:1', 'authorized', 10500);`,
          [orgA.rows[0]!.id, locB.rows[0]!.id],
        ),
      ).rejects.toThrow(/legacy_fiscal_docs_org_loc_fk/);

      await pool.query(
        `INSERT INTO legacy_fiscal_documents (organization_id, location_id, command_id, legacy_document_key, legacy_document_number, legacy_command_code, legacy_status, amount_cents) VALUES ($1, $2, $3, 'nf:100', '100', '170000001', 'authorized', 10500);`,
        [orgA.rows[0]!.id, locA.rows[0]!.id, legacyCmdA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO legacy_fiscal_documents (organization_id, location_id, legacy_document_key, legacy_status, amount_cents) VALUES ($1, $2, 'nf:100', 'authorized', 10500);`,
          [orgA.rows[0]!.id, locA.rows[0]!.id],
        ),
      ).rejects.toThrow(/legacy_fiscal_docs_org_src_key_uidx/);

      // Valida constraints da Fatia 05C (migration 0019):
      // 1) Agendamento operacional novo (is_legacy_import=false) não pode carregar legacy_appointment_id/legacy_command_code
      const custA = await pool.query<{ id: string }>(
        `INSERT INTO customer_profiles (organization_id, person_id) VALUES ($1, $2) RETURNING id;`,
        [orgA.rows[0]!.id, personA.rows[0]!.id],
      );
      const staffA = await pool.query<{ id: string }>(
        `INSERT INTO staff_members (organization_id, person_id, job_title) VALUES ($1, $2, 'Profissional') RETURNING id;`,
        [orgA.rows[0]!.id, personA.rows[0]!.id],
      );
      const profA = await pool.query<{ id: string }>(
        `INSERT INTO professional_profiles (organization_id, person_id, staff_member_id, display_name) VALUES ($1, $2, $3, 'Prof A') RETURNING id;`,
        [orgA.rows[0]!.id, personA.rows[0]!.id, staffA.rows[0]!.id],
      );
      const svcA = await pool.query<{ id: string }>(
        `INSERT INTO services (organization_id, name, name_normalized, duration_minutes, price_cents) VALUES ($1, 'Escova', 'escova', 60, 8000) RETURNING id;`,
        [orgA.rows[0]!.id],
      );

      await expect(
        pool.query(
          `INSERT INTO appointments (organization_id, location_id, customer_profile_id, professional_profile_id, service_id, starts_at, ends_at, timezone, service_name_snapshot, duration_minutes_snapshot, is_legacy_import, legacy_appointment_id) VALUES ($1, $2, $3, $4, $5, '2026-12-31T13:00:00Z', '2026-12-31T14:00:00Z', 'America/Cuiaba', 'Escova', 60, false, 'age-999');`,
          [
            orgA.rows[0]!.id,
            locA.rows[0]!.id,
            custA.rows[0]!.id,
            profA.rows[0]!.id,
            svcA.rows[0]!.id,
          ],
        ),
      ).rejects.toThrow(/appointments_legacy_consistency_chk/);

      // 2) Agendamento legado 05C impõe unicidade por (organization_id, legacy_appointment_id)
      await pool.query(
        `INSERT INTO appointments (organization_id, location_id, customer_profile_id, professional_profile_id, service_id, starts_at, ends_at, timezone, service_name_snapshot, duration_minutes_snapshot, is_legacy_import, legacy_appointment_id, legacy_command_code, legacy_exception_flags) VALUES ($1, $2, $3, $4, $5, '2026-12-31T13:00:00Z', '2026-12-31T14:00:00Z', 'America/Cuiaba', 'Escova', 60, true, 'age-1001', '1700999', '["outside_weekly_schedule"]'::jsonb);`,
        [
          orgA.rows[0]!.id,
          locA.rows[0]!.id,
          custA.rows[0]!.id,
          profA.rows[0]!.id,
          svcA.rows[0]!.id,
        ],
      );
      await expect(
        pool.query(
          `INSERT INTO appointments (organization_id, location_id, customer_profile_id, professional_profile_id, service_id, starts_at, ends_at, timezone, service_name_snapshot, duration_minutes_snapshot, is_legacy_import, legacy_appointment_id) VALUES ($1, $2, $3, $4, $5, '2026-12-31T14:00:00Z', '2026-12-31T15:00:00Z', 'America/Cuiaba', 'Escova', 60, true, 'age-1001');`,
          [
            orgA.rows[0]!.id,
            locA.rows[0]!.id,
            custA.rows[0]!.id,
            profA.rows[0]!.id,
            svcA.rows[0]!.id,
          ],
        ),
      ).rejects.toThrow(/appointments_org_legacy_id_uidx/);

      // 3) Bloqueio legado 05C exige is_legacy_import=true quando legacy_exception_id presente e impõe unicidade
      await expect(
        pool.query(
          `INSERT INTO professional_schedule_exceptions (organization_id, location_id, professional_profile_id, exception_date, kind, start_minute, end_minute, is_legacy_import, legacy_exception_id) VALUES ($1, $2, $3, '2026-12-31', 'block', 720, 780, false, 'blk-1');`,
          [orgA.rows[0]!.id, locA.rows[0]!.id, profA.rows[0]!.id],
        ),
      ).rejects.toThrow(/prof_exceptions_legacy_consistency_chk/);

      await pool.query(
        `INSERT INTO professional_schedule_exceptions (organization_id, location_id, professional_profile_id, exception_date, kind, start_minute, end_minute, reason, is_legacy_import, legacy_exception_id) VALUES ($1, $2, $3, '2026-12-31', 'block', 720, 780, 'Almoço', true, 'blk-1');`,
        [orgA.rows[0]!.id, locA.rows[0]!.id, profA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO professional_schedule_exceptions (organization_id, location_id, professional_profile_id, exception_date, kind, start_minute, end_minute, is_legacy_import, legacy_exception_id) VALUES ($1, $2, $3, '2026-12-31', 'block', 840, 900, true, 'blk-1');`,
          [orgA.rows[0]!.id, locA.rows[0]!.id, profA.rows[0]!.id],
        ),
      ).rejects.toThrow(/prof_exceptions_org_legacy_id_uidx/);

      // 4) Novos tipos/datasets 05C aceitos em legacy_migration_batches e legacy_entity_mappings
      await pool.query(
        `INSERT INTO legacy_migration_batches (organization_id, location_id, batch_kind, parser_version, manifest_checksum) VALUES ($1, $2, 'operational_05c', '05c-v1', 'chk05c');`,
        [orgA.rows[0]!.id, locA.rows[0]!.id],
      );
      await pool.query(
        `INSERT INTO legacy_entity_mappings (organization_id, entity_type, legacy_id, id_kind, source_dataset, row_fingerprint) VALUES ($1, 'appointment', 'age-1001', 'official_id', 'agenda_appointments_05c', 'fp05c');`,
        [orgA.rows[0]!.id],
      );

      // 0020: pacote não pode apontar para unidade de outro tenant e saldo deve ser exato.
      const pkgBatch = await pool.query<{id:string}>(
        `INSERT INTO legacy_migration_batches (organization_id, location_id, batch_kind, parser_version, manifest_checksum) VALUES ($1,$2,'package_sales','package-balances-1','pkg-test') RETURNING id;`,
        [orgA.rows[0]!.id,locA.rows[0]!.id],
      );
      await expect(pool.query(
        `INSERT INTO legacy_package_catalog (organization_id, location_id, batch_id, kind, legacy_id, description, source_payload) VALUES ($1,$2,$3,'package','999','Sintético','{}');`,
        [orgA.rows[0]!.id,locB.rows[0]!.id,pkgBatch.rows[0]!.id],
      )).rejects.toThrow(/legacy_pkg_catalog_loc_fk/);
      const pkg = await pool.query<{id:string}>(
        `INSERT INTO legacy_package_catalog (organization_id, location_id, batch_id, kind, legacy_id, description, source_payload) VALUES ($1,$2,$3,'package','999','Sintético','{}') RETURNING id;`,
        [orgA.rows[0]!.id,locA.rows[0]!.id,pkgBatch.rows[0]!.id],
      );
      const custPkg=await pool.query<{id:string}>(
        `INSERT INTO customer_profiles (organization_id,person_id) VALUES ($1,$2) ON CONFLICT (organization_id,person_id) DO UPDATE SET person_id=excluded.person_id RETURNING id;`,
        [orgA.rows[0]!.id,personA.rows[0]!.id],
      );
      await expect(pool.query(
        `INSERT INTO legacy_package_balances (organization_id,location_id,batch_id,catalog_id,customer_profile_id,legacy_sale_id,description,total_sessions,used_sessions,remaining_sessions,expiry_status,source_payload) VALUES ($1,$2,$3,$4,$5,'1','Sintético',10,9,9,'not_reported','{}');`,
        [orgA.rows[0]!.id,locA.rows[0]!.id,pkgBatch.rows[0]!.id,pkg.rows[0]!.id,custPkg.rows[0]!.id],
      )).rejects.toThrow(/legacy_pkg_bal_sessions_chk/);
      const down0020 = await readFile(path.resolve(process.cwd(),"drizzle/rollback/0020_saldos_pacotes_legado_down.sql"),"utf8");
      await expect(pool.query(down0020)).rejects.toThrow(/Rollback 0020 bloqueado/);

      // 0025 (04K): condições comerciais multi-tenant + versão + motivo + proteção de rollback
      await expect(
        pool.query(
          `INSERT INTO person_commercial_conditions (organization_id, person_id, permanent_discount_bps, commission_only) VALUES ($1, $2, 2000, false);`,
          [orgB.rows[0]!.id, personA.rows[0]!.id],
        ),
      ).rejects.toThrow(/person_comm_cond_org_person_fk/);
      await expect(
        pool.query(
          `INSERT INTO person_commercial_conditions (organization_id, person_id, permanent_discount_bps, commission_only) VALUES ($1, $2, 12000, false);`,
          [orgA.rows[0]!.id, personA.rows[0]!.id],
        ),
      ).rejects.toThrow(/person_comm_cond_discount_bps_chk/);
      const condA = await pool.query<{ id: string }>(
        `INSERT INTO person_commercial_conditions (organization_id, person_id, permanent_discount_bps, commission_only) VALUES ($1, $2, 2000, true) RETURNING id;`,
        [orgA.rows[0]!.id, personA.rows[0]!.id],
      );
      await expect(
        pool.query(
          `INSERT INTO person_commercial_condition_revisions (organization_id, condition_id, person_id, version, permanent_discount_bps, commission_only, reason) VALUES ($1, $2, $3, 1, 2000, true, 'ok');`,
          [orgA.rows[0]!.id, condA.rows[0]!.id, personA.rows[0]!.id],
        ),
      ).rejects.toThrow(/person_comm_cond_rev_reason_chk/);
      await pool.query(
        `INSERT INTO person_commercial_condition_revisions (organization_id, condition_id, person_id, version, permanent_discount_bps, commission_only, reason) VALUES ($1, $2, $3, 1, 2000, true, 'Condição sintética de teste');`,
        [orgA.rows[0]!.id, condA.rows[0]!.id, personA.rows[0]!.id],
      );
      const down0025 = await readFile(
        path.resolve(process.cwd(), "drizzle/rollback/0025_commercial_conditions_04k_down.sql"),
        "utf8",
      );
      await expect(pool.query(down0025)).rejects.toThrow(/Rollback 0025 bloqueado/);

      // 0026 (04J): agendamento de consumo profissional sem auto-atendimento, débito único por comanda, adiantamento e proteção de rollback
      const personA2 = await pool.query<{ id: string }>(
        `INSERT INTO persons (organization_id, full_name, full_name_normalized, phone_raw, phone_e164) VALUES ($1, 'Colega Teste', 'colega teste', '(65) 99999-4444', '+5565999994444') RETURNING id;`,
        [orgA.rows[0]!.id],
      );
      const staffA2 = await pool.query<{ id: string }>(
        `INSERT INTO staff_members (organization_id, person_id, job_title) VALUES ($1, $2, 'Profissional') RETURNING id;`,
        [orgA.rows[0]!.id, personA2.rows[0]!.id],
      );
      const profA2 = await pool.query<{ id: string }>(
        `INSERT INTO professional_profiles (organization_id, person_id, staff_member_id, display_name) VALUES ($1, $2, $3, 'Prof B') RETURNING id;`,
        [orgA.rows[0]!.id, personA2.rows[0]!.id, staffA2.rows[0]!.id],
      );

      // Bloqueia consumidor igual ao executor
      await expect(
        pool.query(
          `INSERT INTO appointments (organization_id, location_id, appointment_kind, customer_profile_id, consumer_professional_profile_id, professional_profile_id, service_id, starts_at, ends_at, timezone, service_name_snapshot, duration_minutes_snapshot) VALUES ($1, $2, 'professional_consumption', NULL, $3, $3, $4, '2026-12-31T15:00:00Z', '2026-12-31T16:00:00Z', 'America/Cuiaba', 'Escova', 60);`,
          [orgA.rows[0]!.id, locA.rows[0]!.id, profA.rows[0]!.id, svcA.rows[0]!.id],
        ),
      ).rejects.toThrow(/appointments_consumer_ne_executor_chk/);

      // Permite agendamento de consumo profissional com consumidor != executor
      await pool.query(
        `INSERT INTO appointments (organization_id, location_id, appointment_kind, customer_profile_id, consumer_professional_profile_id, professional_profile_id, service_id, starts_at, ends_at, timezone, service_name_snapshot, duration_minutes_snapshot) VALUES ($1, $2, 'professional_consumption', NULL, $3, $4, $5, '2026-12-31T15:00:00Z', '2026-12-31T16:00:00Z', 'America/Cuiaba', 'Escova', 60);`,
        [orgA.rows[0]!.id, locA.rows[0]!.id, profA2.rows[0]!.id, profA.rows[0]!.id, svcA.rows[0]!.id],
      );

      // Comanda de consumo profissional + débito único por comanda
      const consCmdA = await pool.query<{ id: string }>(
        `INSERT INTO commands (organization_id, location_id, command_number, command_kind, origin_type, customer_profile_id, consumer_professional_profile_id, consumption_settlement_mode, subtotal_services_cents, gross_subtotal_cents, net_total_cents, status, financial_status) VALUES ($1, $2, 2, 'professional_consumption', 'walk_in', NULL, $3, 'commission_deduction', 5000, 5000, 5000, 'closed', 'settled') RETURNING id;`,
        [orgA.rows[0]!.id, locA.rows[0]!.id, profA2.rows[0]!.id],
      );
      await pool.query(
        `INSERT INTO professional_consumption_debits (organization_id, location_id, professional_profile_id, professional_name_snapshot, command_id, command_number_snapshot, occurred_date, original_amount_cents, deducted_amount_cents, remaining_amount_cents) VALUES ($1, $2, $3, 'Prof B', $4, 2, '2026-12-31', 5000, 0, 5000);`,
        [orgA.rows[0]!.id, locA.rows[0]!.id, profA2.rows[0]!.id, consCmdA.rows[0]!.id],
      );
      // Bloqueia débito duplicado na mesma comanda
      await expect(
        pool.query(
          `INSERT INTO professional_consumption_debits (organization_id, location_id, professional_profile_id, professional_name_snapshot, command_id, command_number_snapshot, occurred_date, original_amount_cents, deducted_amount_cents, remaining_amount_cents) VALUES ($1, $2, $3, 'Prof B', $4, 2, '2026-12-31', 5000, 0, 5000);`,
          [orgA.rows[0]!.id, locA.rows[0]!.id, profA2.rows[0]!.id, consCmdA.rows[0]!.id],
        ),
      ).rejects.toThrow(/prof_cons_debits_org_cmd_uq/);

      // Bloqueia adiantamento com formato de quinzena inválido
      await expect(
        pool.query(
          `INSERT INTO professional_advances (organization_id, location_id, professional_profile_id, professional_name_snapshot, total_amount_cents, installments_count, first_fortnight_key, disbursement_date, reason) VALUES ($1, $2, $3, 'Prof B', 10000, 2, '2026-13-Q1', '2026-12-20', 'Adiantamento teste');`,
          [orgA.rows[0]!.id, locA.rows[0]!.id, profA2.rows[0]!.id],
        ),
      ).rejects.toThrow(/prof_advances_fortnight_chk/);

      // Bloqueia rollback 0026 quando há dados ativos
      const down0026 = await readFile(
        path.resolve(process.cwd(), "drizzle/rollback/0026_professional_consumption_settlement_04j_down.sql"),
        "utf8",
      );
      await expect(pool.query(down0026)).rejects.toThrow(/Rollback 0026 bloqueado/);
      // Associações de convites profissionais: FK composta, papel correto,
      // reserva única pendente e compatibilidade com convite pré-migração.
      const invitationSql = `INSERT INTO invitations
        (organization_id,location_id,professional_profile_id,scope_type,email,role_code,token_hash,invited_by_user_id,expires_at)
        VALUES ($1,$2,$3,'location',$4,$5,$6,'u-fk-test',now()+interval '1 day')`;
      await expect(pool.query(invitationSql,
        [orgB.rows[0]!.id,locB.rows[0]!.id,profA.rows[0]!.id,"foreign-invite@example.test","profissional","foreign-token"]
      )).rejects.toThrow(/invitations_org_professional_fk/);
      await expect(pool.query(invitationSql,
        [orgA.rows[0]!.id,locA.rows[0]!.id,profA.rows[0]!.id,"wrong-role@example.test","recepcionista","wrong-role-token"]
      )).rejects.toThrow(/invitations_professional_scope_chk/);
      await pool.query(invitationSql,
        [orgA.rows[0]!.id,locA.rows[0]!.id,profA.rows[0]!.id,"linked-invite@example.test","profissional","linked-token"]);
      await expect(pool.query(invitationSql,
        [orgA.rows[0]!.id,locA.rows[0]!.id,profA.rows[0]!.id,"another-invite@example.test","profissional","another-token"]
      )).rejects.toThrow(/invitations_pending_professional_uidx/);
      await pool.query(invitationSql,
        [orgA.rows[0]!.id,locA.rows[0]!.id,null,"legacy-invite@example.test","profissional","legacy-token"]);
      const rollbackDir = path.resolve(process.cwd(),"drizzle/rollback");
      const invitationDownFiles = (await readdir(rollbackDir)).filter(name=>name.endsWith("_professional_invitation_link_down.sql"));
      expect(invitationDownFiles).toHaveLength(1);
      const downProfessionalInvitation = await readFile(path.join(rollbackDir,invitationDownFiles[0]!),"utf8");
      await expect(pool.query(downProfessionalInvitation)).rejects.toThrow(/Existem convites profissionais associados/);
      await pool.query("DELETE FROM invitations;");

      // Remove dados de teste para validar rollback limpo
      await pool.query(
        "DELETE FROM professional_settlement_adjustments; DELETE FROM professional_settlement_deductions; DELETE FROM professional_advance_installments; DELETE FROM professional_advances; DELETE FROM professional_consumption_debits; DELETE FROM person_commercial_condition_revisions; DELETE FROM person_commercial_conditions; DELETE FROM legacy_package_balances; DELETE FROM legacy_package_catalog; DELETE FROM legacy_fiscal_documents; DELETE FROM person_registration_pendings; DELETE FROM legacy_staging_records; DELETE FROM legacy_entity_mappings; DELETE FROM legacy_migration_batches; DELETE FROM fiscal_notifications; DELETE FROM fiscal_artifacts; DELETE FROM fiscal_events; DELETE FROM fiscal_attempts; DELETE FROM fiscal_jobs; DELETE FROM fiscal_document_items; DELETE FROM fiscal_documents; DELETE FROM fiscal_sequences; DELETE FROM fiscal_product_profiles; DELETE FROM fiscal_service_profiles; DELETE FROM fiscal_certificates; DELETE FROM fiscal_issuer_locations; DELETE FROM fiscal_issuers; DELETE FROM service_material_templates; DELETE FROM inventory_counts; DELETE FROM stock_movements; DELETE FROM product_location_stocks; DELETE FROM tip_payout_entries; DELETE FROM commission_entries; DELETE FROM commission_payouts; DELETE FROM commission_rules; DELETE FROM organization_commission_settings; DELETE FROM financial_settlements; DELETE FROM ledger_entries; DELETE FROM payables; DELETE FROM receivables; DELETE FROM cash_sessions; DELETE FROM expense_categories; DELETE FROM command_payment_installments; DELETE FROM command_payments; DELETE FROM payment_method_rules; DELETE FROM payment_methods; DELETE FROM financial_accounts; DELETE FROM command_history_events; DELETE FROM command_items; DELETE FROM commands; DELETE FROM location_command_counters; DELETE FROM products; DELETE FROM product_categories; DELETE FROM appointments; DELETE FROM professional_schedule_exceptions; DELETE FROM professional_weekly_schedules; DELETE FROM location_operating_hours; DELETE FROM professional_services; DELETE FROM services; DELETE FROM service_categories; DELETE FROM membership_access_profiles; DELETE FROM tenant_access_profile_permissions; DELETE FROM tenant_access_profiles; DELETE FROM professional_profiles; DELETE FROM staff_location_links; DELETE FROM staff_members; DELETE FROM customer_communication_consents; DELETE FROM customer_profiles; DELETE FROM persons; DELETE FROM locations; DELETE FROM organizations; DELETE FROM \"user\";",
      );

      // 5) Executa rollback SQL revisado na ordem reversa (convite -> anteriores).
      await pool.query(downProfessionalInvitation);
      const down0019 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0019_virada_operacional_05c_down.sql",
        ),
        "utf8",
      );
      const down0018 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0018_migracao_historico_comandas_05b_down.sql",
        ),
        "utf8",
      );
      const down0017 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0017_pendencias_cadastro_legado_05a_down.sql",
        ),
        "utf8",
      );
      const down0016 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0016_migracao_dados_base_05a_down.sql",
        ),
        "utf8",
      );
      const down0015 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0015_emissores_faturamento_fiscal_down.sql",
        ),
        "utf8",
      );
      const down0014 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0014_produtos_estoque_down.sql",
        ),
        "utf8",
      );
      const down0013 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0013_retorno_servicos_painel_down.sql",
        ),
        "utf8",
      );
      const down0012 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0012_comissoes_servicos_down.sql",
        ),
        "utf8",
      );
      const down0011 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0011_caixa_contas_fechamento_down.sql",
        ),
        "utf8",
      );
      const down0010 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0010_configuracao_pagamentos_down.sql",
        ),
        "utf8",
      );
      const down0009 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0009_comandas_atendimento_down.sql",
        ),
        "utf8",
      );
      const down0008 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0008_encaixe_agendamento_down.sql",
        ),
        "utf8",
      );
      const down0007 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0007_origem_agendamento_down.sql",
        ),
        "utf8",
      );
      const down0006 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0006_agendamentos_operacionais_down.sql",
        ),
        "utf8",
      );
      const down0005 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0005_servicos_e_disponibilidade_down.sql",
        ),
        "utf8",
      );
      const down0004 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0004_equipe_profissionais_perfis_acesso_down.sql",
        ),
        "utf8",
      );
      const down0003 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0003_cadastros_pessoas_clientes_down.sql",
        ),
        "utf8",
      );
      const down0002 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0002_plataforma_superadmin_provisionamento_down.sql",
        ),
        "utf8",
      );
      const down0001 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0001_seed_rbac_catalog_down.sql",
        ),
        "utf8",
      );
      const down0000 = await readFile(
        path.resolve(
          process.cwd(),
          "drizzle/rollback/0000_fundacao_autenticacao_contextos_down.sql",
        ),
        "utf8",
      );

      const down0021=await readFile(path.resolve(process.cwd(),"drizzle/rollback/0021_package_session_redemption_down.sql"),"utf8");
      const down0022=await readFile(path.resolve(process.cwd(),"drizzle/rollback/0022_package_paid_allocation_down.sql"),"utf8");
      await pool.query(down0026);
      await pool.query(down0025);
      await pool.query(await readFile(path.resolve(process.cwd(),"drizzle/rollback/0024_professional_portal_permissions_down.sql"),"utf8"));
      const priorRole = await pool.query<{permission_code:string}>("SELECT permission_code FROM role_permissions WHERE role_code='profissional' ORDER BY permission_code");
      expect(priorRole.rows.map(row=>row.permission_code)).toEqual(["operations:view","profile:view_own","schedule:view_own"]);
      await pool.query(await readFile(path.resolve(process.cwd(),"drizzle/rollback/0023_package_contract_opening_down.sql"),"utf8"));
      await pool.query(down0022);
      await pool.query(down0021);
      await pool.query(down0020);
      await pool.query(down0019);
      await pool.query(down0018);
      await pool.query(down0017);
      await pool.query(down0016);
      await pool.query(down0015);
      await pool.query(down0014);
      await pool.query(down0013);
      await pool.query(down0012);
      await pool.query(down0011);
      await pool.query(down0010);
      await pool.query(down0009);
      await pool.query(down0008);
      await pool.query(down0007);
      await pool.query(down0006);
      await pool.query(down0005);
      await pool.query(down0004);
      await pool.query(down0003);
      await pool.query(down0002);
      await pool.query(down0001);
      await pool.query(down0000);

      const afterRollback = await pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public';",
      );
      expect(afterRollback.rows).toHaveLength(0);

      // 6) Reaplica migrações e confirma integridade
      await runMigrations(MIGRATION_TEST_DB_URL, { allowRemote: false });
      const afterReapply = await pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM roles;",
      );
      expect(Number(afterReapply.rows[0]?.count)).toBe(4);
    } finally {
      await pool.end();
    }
  });
});
