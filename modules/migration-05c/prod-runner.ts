import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { executeApply05C, loadExistingTenantStateFor05C, resolveTenantScopeFor05C, type Migration05CDb } from "./engine-db";
import { analyzeCutover05CFromDisk } from "./parser";
import type { Apply05CResult, InputPaths05C, Preview05CAggregatedSummary } from "./types";

const VERSION = "05c-prod-v1";
const sha = (value: unknown) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (message: string): never => { throw new DomainError("CONFLICT", message); };
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const hex = /^[\da-f]{64}$/i;
const DAY = 24 * 60 * 60 * 1000;

export function verify05CProdUrl(raw: string, host: string, database: string, localTest = false) {
  let url: URL;
  try { url = new URL(raw); } catch { return fail("DATABASE_URL inválida ou ausente."); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== host || url.pathname !== `/${database}` ||
    !url.username || url.hash || (url.port && url.port !== "5432" && !localTest)) {
    return fail("Conexão diverge do host/banco esperado.");
  }
  if (localTest && url.hostname === "127.0.0.1") return { connectionString: raw, ssl: false as const };
  if (!/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(host) || host.includes("-pooler") ||
    url.searchParams.getAll("sslmode").length !== 1 || url.searchParams.get("sslmode") !== "verify-full" ||
    [...url.searchParams.keys()].some(k => k !== "sslmode")) {
    return fail("Exige endpoint direto Neon, TLS verify-full e nenhum parâmetro adicional.");
  }
  // node-postgres interpreta parâmetros SSL da URL com precedência sobre ssl;
  // retire sslmode após validação e configure verificação TLS explicitamente.
  url.search = "";
  return { connectionString: url.toString(), ssl: { rejectUnauthorized: true as const, servername: host } };
}

const string = { type: "string" as const };
const boolean = { type: "boolean" as const };
export function parse05CProdArgs(argv: readonly string[]) {
  const { values: v } = parseArgs({ args: [...argv], strict: true, allowPositionals: false, options: {
    mode: string, org: string, location: string, "org-id": string, "location-id": string,
    "expected-db-host": string, "expected-db-name": string, "neon-project-id": string,
    "expected-dates": string, "proposal-effective-from": string,
    "payment-types": string, schedules: string, habilitacoes: string, agenda: string,
    "services-commissions": string, "preflight-ref": string,
    "approval-file": string, "approve-checksum": string, "confirm-prod-write": boolean,
    "derive-location-hours-if-empty": boolean, "retain-unresolved-commercial-refs": boolean,
    "backup-file": string, "backup-sha256": string, "backup-ref": string, "backup-verified-at": string,
    help: boolean,
  } });
  if (v.help) return null;
  const required = (key: keyof typeof v): string => {
    const s = v[key];
    if (typeof s !== "string" || !s.trim()) return fail(`Parâmetro obrigatório --${key}.`);
    return s;
  };
  const mode = required("mode");
  if (mode !== "preflight" && mode !== "apply") return fail("Modo deve ser preflight ou apply.");
  if (mode === "apply" && (!v["confirm-prod-write"] || !hex.test(required("approve-checksum")))) return fail("Apply exige --confirm-prod-write e --approve-checksum.");
  if (mode === "preflight" && (v["confirm-prod-write"] || v["approve-checksum"])) return fail("Preflight não aceita flags de escrita.");
  const organizationId = required("org-id").toLowerCase(), locationId = required("location-id").toLowerCase();
  if (!uuid.test(organizationId) || !uuid.test(locationId)) return fail("UUID de organização/unidade inválido.");
  const dates = required("expected-dates").split(",").sort();
  const effectiveFrom = required("proposal-effective-from");
  if (!dates.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) || new Set(dates).size !== dates.length || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) return fail("Datas explícitas inválidas.");
  const backupSha256 = required("backup-sha256").toLowerCase();
  if (!hex.test(backupSha256)) return fail("SHA-256 de backup inválido.");
  return {
    mode, organizationId, locationId, org: required("org"), location: required("location"),
    host: required("expected-db-host").toLowerCase(), database: required("expected-db-name"),
    project: required("neon-project-id"), dates, effectiveFrom,
    approvalPath: required("approval-file"), approveChecksum: v["approve-checksum"],
    deriveHours: v["derive-location-hours-if-empty"] === true,
    retainUnresolved: v["retain-unresolved-commercial-refs"] === true,
    backupPath: required("backup-file"), backupSha256, backupRef: required("backup-ref"), backupVerifiedAt: required("backup-verified-at"),
    paths: {
      paymentTypesJsonPath: required("payment-types"), schedulesJsonPath: required("schedules"),
      habilitacoesJsonPath: required("habilitacoes"), agendaJsonPath: required("agenda"),
      servicesCommissionsJsonPath: required("services-commissions"), preflightReferenceJsonPath: required("preflight-ref"),
    } satisfies InputPaths05C,
  };
}
type Args = NonNullable<ReturnType<typeof parse05CProdArgs>>;

async function fileSha(path: string) {
  const st = await stat(path);
  if (!st.isFile() || !st.size) return fail("Arquivo obrigatório ausente/vazio.");
  const digest = crypto.createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}
async function verifyBackup(args: Args, now: Date) {
  const verifiedAt = new Date(args.backupVerifiedAt);
  const age = now.getTime() - verifiedAt.getTime();
  if (!Number.isFinite(age) || age > DAY || age < -300000) return fail("Backup deve ter verificação recente (até 24h).");
  if (await fileSha(args.backupPath) !== args.backupSha256) return fail("SHA-256 do backup diverge.");
  return { sha256: args.backupSha256, ref: args.backupRef, verifiedAt: verifiedAt.toISOString() };
}

// Tabelas cuja existência e conteúdo da organização são protegidos. Não coletar
// linhas nem valores no processo Node: o PostgreSQL retorna somente count/hash.
const PROTECTED = [
  "commands", "command_items", "command_payments", "command_payment_installments", "command_history_events",
  "financial_accounts", "cash_sessions", "receivables", "payables", "ledger_entries", "financial_settlements",
  "products", "product_location_stocks", "stock_movements", "inventory_counts", "service_material_templates",
  "commission_entries", "commission_payouts", "tip_payout_entries", "organization_commission_settings",
  "fiscal_documents", "fiscal_document_items", "fiscal_jobs", "fiscal_attempts", "fiscal_events", "fiscal_artifacts", "fiscal_notifications",
  "legacy_fiscal_documents", "fiscal_sequences", "fiscal_service_profiles", "fiscal_product_profiles", "fiscal_issuers",
  "memberships", "role_assignments", "invitations", "payment_method_rules", "professional_profiles", "services", "staff_members", "staff_location_links", "customer_profiles", "persons",
] as const;
const MUTABLE = [
  "payment_methods", "location_operating_hours", "professional_weekly_schedules", "professional_services",
  "commission_rules", "professional_schedule_exceptions", "appointments",
  "legacy_migration_batches", "legacy_entity_mappings", "legacy_staging_records", "audit_events",
] as const;
const LOCK_TABLES = [...PROTECTED, ...MUTABLE, "organizations", "locations", "user", "account", "fiscal_certificates"].sort();
type Snapshot = Record<string, { count: number; digest: string }>;

async function snapshot(db: Migration05CDb, tables: readonly string[], orgId: string): Promise<Snapshot> {
  const result: Snapshot = {};
  for (const table of tables) {
    // Apenas nomes fixos acima, nunca nomes de tabela fornecidos pelo operador.
    const rows = await db.execute<{ count: number; digest: string }>(sql`
      SELECT count(*)::int AS count,
        encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h), ''), 'UTF8')), 'hex') AS digest
      FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex') h
        FROM ${sql.identifier(table)} t WHERE organization_id = ${orgId}::uuid) s
    `);
    result[table] = rows.rows[0]!;
  }
  return result;
}
async function sensitiveCounts(db: Migration05CDb, orgId: string) {
  const result = await db.execute<{ users: number; accounts: number; certificates: number }>(sql`
    SELECT (SELECT count(*)::int FROM "user") users,
      (SELECT count(*)::int FROM account) accounts,
      (SELECT count(*)::int FROM fiscal_certificates WHERE organization_id = ${orgId}::uuid) certificates
  `);
  return result.rows[0]!;
}

async function assertTarget(db: Migration05CDb, args: Args) {
  const target = await resolveTenantScopeFor05C({ db, orgSlug: args.org, locationSlug: args.location });
  if (target.organizationId !== args.organizationId || target.locationId !== args.locationId) return fail("UUID de organização/unidade diverge.");
  const query = await db.execute<{ name: string; project: string | null }>(sql`
    SELECT current_database() AS name, nullif(current_setting('neon.project_id', true), '') AS project
  `);
  const actual = query.rows[0]!;
  if (actual.name !== args.database || (actual.project && actual.project !== args.project)) return fail("Identidade do banco/projeto diverge.");
  const migrations = await db.execute<{ hash: string }>(sql`SELECT hash FROM drizzle.__drizzle_migrations`);
  const expected = await fileSha("drizzle/0019_virada_operacional_05c.sql");
  if (!migrations.rows.some(row => row.hash === expected)) return fail("Migração 0019 exata não aplicada.");
  const history = await db.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM legacy_migration_batches WHERE organization_id = ${args.organizationId}::uuid AND location_id = ${args.locationId}::uuid AND batch_kind = 'history_05b' AND status = 'applied'`);
  if (!history.rows[0]?.count) return fail("Histórico 05B aplicado não comprovado.");
  return { ...target, host: args.host, database: args.database, project: args.project, projectVerifiedByServer: Boolean(actual.project), migration0019Sha256: expected };
}

async function prepare(db: Migration05CDb, args: Args) {
  const target = await assertTarget(db, args);
  const state = await loadExistingTenantStateFor05C({ db, organizationId: args.organizationId, locationId: args.locationId });
  const refHash = await fileSha(args.paths.preflightReferenceJsonPath);
  const plan = await analyzeCutover05CFromDisk({
    ...args.paths, timezone: target.timezone, proposalEffectiveFrom: args.effectiveFrom,
    knownCustomerLegacyIds: new Set(state.customerByLegacyId.keys()),
    knownProfessionalLegacyIds: new Set(state.professionalByLegacyId.keys()),
    knownServiceLegacyIds: new Set(state.serviceByLegacyId.keys()),
    existingWeeklyIntervalsByProfWeekday: state.existingWeeklyIntervalsByProfWeekday,
    existingServiceLinksByPair: state.existingServiceLinksByPair,
  });
  if (refHash !== await fileSha(args.paths.preflightReferenceJsonPath)) return fail("Arquivo de referência mudou durante preflight.");
  const blockers = [...plan.summary.blockingErrors];
  if (plan.paymentTypes.length !== 5 || !plan.scheduleGroups.length || !plan.professionalServiceLinks.length ||
      !plan.summary.commissionProposals.baseServicesEvaluated) blockers.push("Payload operacional obrigatório incompleto.");
  const mandatoryChecks = ["totalUniqueRecords", "appointmentsCount", "blocksCount", "appointmentsOutsideWeeklyScheduleCount", "overlappingPairsCount", "overlappingRecordsCount"];
  if (!plan.summary.preflightReferenceComparison.matchesAllExpected ||
      mandatoryChecks.some(metric => !plan.summary.preflightReferenceComparison.checks.some(c => c.metric === metric && c.matched))) blockers.push("Paridade de agenda não comprovada.");
  const custRows = await db.execute<{ id: string }>(sql`SELECT id FROM customer_profiles WHERE organization_id = ${args.organizationId}::uuid`);
  const profRows = await db.execute<{ id: string }>(sql`SELECT p.id FROM professional_profiles p JOIN staff_location_links l ON l.staff_member_id = p.staff_member_id AND l.organization_id = p.organization_id WHERE p.organization_id = ${args.organizationId}::uuid AND l.location_id = ${args.locationId}::uuid`);
  const svcRows = await db.execute<{ id: string }>(sql`SELECT id FROM services WHERE organization_id = ${args.organizationId}::uuid`);
  const covered = (rows: {id: string}[], mapped: Map<string,string>, ids: Iterable<string>) => {
    const scope = new Set(rows.map(r => r.id));
    return [...new Set(ids)].filter(id => !scope.has(mapped.get(id) ?? "")).length;
  };
  const missingPhysical = {
    customers: covered(custRows.rows, state.customerByLegacyId, plan.appointments.map(a => a.legacyCustomerId)),
    professionals: covered(profRows.rows, state.professionalByLegacyId, [
      ...plan.scheduleGroups.map(s => s.legacyProfessionalId), ...plan.appointments.map(a => a.legacyProfessionalId),
      ...plan.blocks.map(b => b.legacyProfessionalId), ...plan.professionalServiceLinks.map(l => l.legacyProfessionalId),
    ]),
    services: covered(svcRows.rows, state.serviceByLegacyId, [
      ...plan.appointments.map(a => a.legacyServiceId), ...plan.professionalServiceLinks.map(l => l.legacyServiceId),
      ...plan.commissionProposals.map(c => c.legacyServiceId),
    ]),
  };
  if (Object.values(missingPhysical).some(n => n > 0)) blockers.push("IDs mapeados sem registro físico no tenant/unidade.");
  const commandRows = await db.execute<{ legacy_id: string }>(sql`
    SELECT m.legacy_id FROM legacy_entity_mappings m JOIN commands c ON c.id = m.target_entity_id
      AND c.organization_id = m.organization_id WHERE m.organization_id = ${args.organizationId}::uuid
      AND c.location_id = ${args.locationId}::uuid AND m.source_system = 'appbeleza' AND m.entity_type = 'command'
      AND m.resolution_status <> 'rolled_back'
  `);
  const itemRows = await db.execute<{ legacy_id: string }>(sql`
    SELECT m.legacy_id FROM legacy_entity_mappings m JOIN command_items c ON c.id = m.target_entity_id
      AND c.organization_id = m.organization_id WHERE m.organization_id = ${args.organizationId}::uuid
      AND c.location_id = ${args.locationId}::uuid AND m.source_system = 'appbeleza' AND m.entity_type = 'command_item'
      AND m.resolution_status <> 'rolled_back'
  `);
  const commandIds = new Set(commandRows.rows.map(r => r.legacy_id));
  const itemIds = new Set(itemRows.rows.map(r => r.legacy_id));
  const unresolvedCommercialRefs = {
    commands: new Set(plan.appointments.flatMap(a => a.legacyCommandCode && !commandIds.has(a.legacyCommandCode) ? [a.legacyCommandCode] : [])).size,
    commandItems: new Set(plan.appointments.flatMap(a => a.legacyCommandItemId && !itemIds.has(a.legacyCommandItemId) ? [a.legacyCommandItemId] : [])).size,
    packagesAsMetadataOnly: plan.appointments.filter(a => a.hasLegacyPackage).length,
  };
  if (!args.retainUnresolved && Object.values(unresolvedCommercialRefs).some(n => n > 0)) blockers.push("Referências comerciais sem vínculo operacional: exige decisão explícita de preservá-las como metadados.");
  if (JSON.stringify(plan.summary.agenda.targetDates) !== JSON.stringify(args.dates)) blockers.push("Datas de agenda diferentes das datas de corte aprovadas.");
  if (plan.commissionProposals.some(prop => !state.serviceByLegacyId.has(prop.legacyServiceId))) blockers.push("Comissões sem mapeamento de serviço.");
  if (plan.summary.agenda.unprovenServiceLinkCount) blockers.push("Agenda sem habilitação comprovada.");
  // Executor inicial, não um delta/sincronizador: não reutilizar ID de agenda
  // preexistente (poderia mascarar remarcação ou divergência).
  if (plan.appointments.some(a => state.existingAppointmentByLegacyId.has(a.legacyAppointmentId)) ||
      plan.blocks.some(b => state.existingExceptionByLegacyId.has(b.legacyExceptionId))) blockers.push("Agenda/bloqueios já existentes: requer reconciliar delta separado.");
  const protectedRows = await snapshot(db, PROTECTED, args.organizationId);
  const writableRows = await snapshot(db, MUTABLE, args.organizationId);
  const sensitive = await sensitiveCounts(db, args.organizationId);
  const summary: Preview05CAggregatedSummary = plan.summary;
  return { target, plan, blockers, protectedRows, writableRows, sensitive,
    preview: {
      manifestChecksum: summary.manifestChecksum, referenceSha256: refHash,
      sourceFiles: summary.sourceFiles.map(f => ({ dataset: f.dataset, sha256: f.sha256, rowCount: f.rowCount })),
      summary, stateChecksum: sha({ protectedRows, writableRows, sensitive }),
      deriveHours: args.deriveHours, expectedDates: args.dates,
      retainUnresolved: args.retainUnresolved, unresolvedCommercialRefs, missingPhysical,
      existingLocationOperatingHours: state.existingLocationOperatingHoursCount,
      blockers,
    },
  };
}

function assertReconciled(prepared: Awaited<ReturnType<typeof prepare>>, result: Apply05CResult, after: Snapshot, protectedAfter: Snapshot, sensitiveAfter: Awaited<ReturnType<typeof sensitiveCounts>>) {
  if (result.deduplicated || result.enabledBookingsCount || result.reconciledExistingCommandItems ||
      sha(protectedAfter) !== sha(prepared.protectedRows) || sha(sensitiveAfter) !== sha(prepared.sensitive)) return fail("Efeitos colaterais ou lote reutilizado; transação revertida.");
  const plan = prepared.plan, c = result.created, r = result.reusedExisting;
  if (c.paymentMethods + r.paymentMethods !== plan.paymentTypes.length ||
      c.professionalWeeklySchedules + r.professionalWeeklySchedules !== plan.scheduleIntervals.length ||
      c.professionalServices + r.professionalServices !== plan.professionalServiceLinks.length ||
      c.appointments !== plan.appointments.length || c.scheduleExceptions !== plan.blocks.length ||
      c.commissionRuleProposalsInactive + r.commissionRuleProposals !== plan.commissionProposals.filter(p => p.disposition === "proposal_inactive_rule").length ||
      (!prepared.preview.deriveHours && c.locationOperatingHours !== 0)) return fail("Contagens do apply não reconciliadas; transação revertida.");
  const expectedDeltas: Record<string, number> = {
    payment_methods: c.paymentMethods, location_operating_hours: c.locationOperatingHours,
    professional_weekly_schedules: c.professionalWeeklySchedules, professional_services: c.professionalServices,
    commission_rules: c.commissionRuleProposalsInactive, professional_schedule_exceptions: c.scheduleExceptions,
    appointments: c.appointments, legacy_migration_batches: 1, legacy_entity_mappings: c.mappings,
    legacy_staging_records: c.stagingRecords, audit_events: 1,
  };
  for (const [table, expected] of Object.entries(expectedDeltas)) {
    if (after[table]!.count - prepared.writableRows[table]!.count !== expected) return fail("Deltas persistidos divergentes; transação revertida.");
  }
}

export async function run05CProdCli(argv: readonly string[], env: Record<string, string | undefined> = process.env, test?: { local?: true; now?: Date }) {
  const args = parse05CProdArgs(argv);
  if (!args) return { exitCode: 0, output: { help: "Use docs/migracao-05c-producao.md." } };
  const connection = verify05CProdUrl(env.DATABASE_URL ?? "", args.host, args.database, test?.local);
  const now = test?.now ?? new Date(), backup = await verifyBackup(args, now);
  const pool = new Pool({ ...connection, max: 1, connectionTimeoutMillis: 10000 });
  const db = drizzle(pool, { schema });
  try {
    if (args.mode === "preflight") {
      const prepared = await db.transaction(async tx => prepare(tx as unknown as Migration05CDb, args),
        { isolationLevel: "repeatable read", accessMode: "read only" });
      const binding = { version: VERSION, target: prepared.target, backup, preview: prepared.preview, generatedAt: now.toISOString() };
      const approvalChecksum = sha(binding);
      const output = { ...binding, approvalChecksum, wroteToDatabase: false };
      if (prepared.blockers.length) return { exitCode: 2, output };
      await writeFile(args.approvalPath, JSON.stringify(output, null, 2), { mode: 0o600, flag: "wx" });
      return { exitCode: 0, output };
    }
    const approval = JSON.parse(await readFile(args.approvalPath, "utf8")) as Record<string, unknown>;
    const approvedAt = new Date(String(approval.generatedAt));
    if (!Number.isFinite(approvedAt.getTime()) || now.getTime() - approvedAt.getTime() > DAY || approvedAt.getTime() - now.getTime() > 300000 ||
        approval.version !== VERSION || approval.approvalChecksum !== args.approveChecksum ||
        sha({ version: approval.version, target: approval.target, backup: approval.backup, preview: approval.preview, generatedAt: approval.generatedAt }) !== args.approveChecksum) return fail("Artefato/checksum de aprovação inválido ou expirado.");
    return await db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '120s'`);
      // Janela de manutenção: locks antes do snapshot e de qualquer escrita.
      await tx.execute(sql`LOCK TABLE ${sql.join(LOCK_TABLES.map(t => sql.identifier(t)), sql`, `)} IN SHARE ROW EXCLUSIVE MODE`);
      const txDb = tx as unknown as Migration05CDb;
      const prepared = await prepare(txDb, args);
      const binding = { version: VERSION, target: prepared.target, backup, preview: prepared.preview, generatedAt: approval.generatedAt };
      if (prepared.blockers.length || sha(binding) !== args.approveChecksum) return fail("Drift ou bloqueio detectado; refaça preflight e obtenha nova aprovação.");
      const result = await executeApply05C({
        db: txDb, organizationId: args.organizationId, locationId: args.locationId, plan: prepared.plan,
        options: { deriveLocationOperatingHoursIfEmpty: args.deriveHours, reconcileExistingCommandItemLinks: false },
      });
      const after = await snapshot(txDb, MUTABLE, args.organizationId);
      const protectedAfter = await snapshot(txDb, PROTECTED, args.organizationId);
      const sensitiveAfter = await sensitiveCounts(txDb, args.organizationId);
      assertReconciled(prepared, result, after, protectedAfter, sensitiveAfter);
      const activeRules = await txDb.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM commission_rules WHERE organization_id = ${args.organizationId}::uuid AND status = 'active' AND id IN (SELECT target_entity_id FROM legacy_entity_mappings WHERE created_by_batch_id = ${result.batchId}::uuid AND entity_type = 'commission_rule')`);
      if (activeRules.rows[0]?.count) return fail("Regra ativa indevida; transação revertida.");
      return { exitCode: 0, output: { wroteToDatabase: true, approvalChecksum: args.approveChecksum, result, zeroProtectedSideEffects: true } };
    }, { isolationLevel: "serializable", accessMode: "read write" });
  } finally { await pool.end(); }
}
