import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  auditEvents,
  commands,
  commissionEntries,
  commissionRules,
  customerProfiles,
  invitations,
  legacyEntityMappings,
  legacyMigrationBatches,
  locations,
  organizations,
  personRegistrationPendings,
  persons,
  professionalProfiles,
  services,
  user,
} from "@/db/schema";
import {
  resetAndMigrateTestDatabase,
  TEST_DATABASE_URL,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { runMigration05ACli } from "./cli-runner";
import {
  parseAndAssertVerifiedProdDatabaseUrl,
  parseProdCliArgs,
  runMigration05AProdCli,
  type ProdApprovalArtifact,
} from "./prod-runner";
import { buildSyntheticXlsxBuffer } from "./test-xlsx-builder";

const execFileAsync = promisify(execFile);

const TEST_ORG_ID = "11111111-1111-4111-8111-111111111111";
const TEST_LOC_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_LOC_ID = "44444444-4444-4444-8444-444444444444";

describe("05A-PROD — Executor operacional separado (travas TLS, escopo, aprovação, backup, TOCTOU, retry, rollback)", () => {
  it("impõe travas de argumentos e verificação estrita TLS verify-full sem vazar credenciais", () => {
    const baseFlags = [
      "--org",
      "salao-prod-teste",
      "--location",
      "matriz",
      "--expected-org-id",
      TEST_ORG_ID,
      "--expected-location-id",
      TEST_LOC_ID,
      "--expected-db-host",
      "ep-prod-example.us-east-1.aws.neon.tech",
      "--expected-db-name",
      "neondb",
      "--services",
      "servicos.json",
    ];

    // Padrão é preflight somente leitura
    const parsedDefault = parseProdCliArgs(baseFlags);
    expect(parsedDefault.mode).toBe("preflight");
    expect(parsedDefault.confirmProductionWrite).toBe(false);

    // Recusa flags proibidas em produção
    expect(() =>
      parseProdCliArgs([...baseFlags, "--database-url", "postgresql://x"]),
    ).toThrow(/--database-url não é aceita/i);
    expect(() =>
      parseProdCliArgs([...baseFlags, "--approve-updates"]),
    ).toThrow(/proibida/i);
    expect(() =>
      parseProdCliArgs([...baseFlags, "--allow-demo-org"]),
    ).toThrow(/proibida/i);

    // Recusa organização demo
    expect(() =>
      parseProdCliArgs([
        "--org",
        "escovato-demo",
        "--location",
        "matriz",
        "--expected-org-id",
        TEST_ORG_ID,
        "--expected-location-id",
        TEST_LOC_ID,
        "--expected-db-host",
        "ep-prod-example.us-east-1.aws.neon.tech",
        "--expected-db-name",
        "neondb",
        "--services",
        "servicos.json",
      ]),
    ).toThrow(/demonstração/i);

    // Apply exige confirmação, aprovação, checksums e backup
    expect(() =>
      parseProdCliArgs([...baseFlags, "--execute-production-apply"]),
    ).toThrow(/--confirm-production-write/i);
    expect(() =>
      parseProdCliArgs([
        ...baseFlags,
        "--execute-production-apply",
        "--confirm-production-write",
      ]),
    ).toThrow(/--approval-file/i);

    // Rollback exige confirmação, batch-id, fingerprint e motivo >= 10 chars
    expect(() =>
      parseProdCliArgs([
        "--org",
        "salao-prod-teste",
        "--location",
        "matriz",
        "--expected-org-id",
        TEST_ORG_ID,
        "--expected-location-id",
        TEST_LOC_ID,
        "--expected-db-host",
        "ep-prod-example.us-east-1.aws.neon.tech",
        "--expected-db-name",
        "neondb",
        "--execute-production-rollback",
        "--confirm-production-rollback",
        "--batch-id",
        TEST_ORG_ID,
        "--expected-target-fingerprint",
        "a".repeat(64),
        "--reason",
        "curto",
      ]),
    ).toThrow(/10 caracteres/i);

    // TLS estrito: exige sslmode=verify-full, recusa require/verify-ca/prefer/disable/ausente e localhost
    const secretPassword = "SuperSecretProdPassword999";
    for (const badMode of ["", "?sslmode=disable", "?sslmode=require", "?sslmode=verify-ca", "?sslmode=prefer"]) {
      let caught = "";
      try {
        parseAndAssertVerifiedProdDatabaseUrl({
          databaseUrl: `postgresql://neondb_owner:${secretPassword}@ep-prod-example.us-east-1.aws.neon.tech/neondb${badMode}`,
          expectedDbHost: "ep-prod-example.us-east-1.aws.neon.tech",
          expectedDbName: "neondb",
        });
      } catch (e) {
        caught = e instanceof Error ? e.message : String(e);
      }
      expect(caught).toMatch(/sslmode=verify-full/i);
      expect(caught).not.toContain(secretPassword);
    }

    // Recusa localhost via CLI real (sem flag interna de teste)
    expect(() =>
      parseAndAssertVerifiedProdDatabaseUrl({
        databaseUrl: "postgresql://postgres@127.0.0.1:55519/kibeleza_05a_test?sslmode=verify-full",
        expectedDbHost: "127.0.0.1",
        expectedDbName: "kibeleza_05a_test",
      }),
    ).toThrow(/recusa PostgreSQL local/i);

    // Recusa host ou db divergentes
    expect(() =>
      parseAndAssertVerifiedProdDatabaseUrl({
        databaseUrl: `postgresql://neondb_owner:${secretPassword}@ep-outro-host.us-east-1.aws.neon.tech/neondb?sslmode=verify-full`,
        expectedDbHost: "ep-prod-example.us-east-1.aws.neon.tech",
        expectedDbName: "neondb",
      }),
    ).toThrow(/diverge de --expected-db-host/i);

    expect(() =>
      parseAndAssertVerifiedProdDatabaseUrl({
        databaseUrl: `postgresql://neondb_owner:${secretPassword}@ep-prod-example.us-east-1.aws.neon.tech/outro_db?sslmode=verify-full`,
        expectedDbHost: "ep-prod-example.us-east-1.aws.neon.tech",
        expectedDbName: "neondb",
      }),
    ).toThrow(/diverge de --expected-db-name/i);

    // Aceita somente verify-full com rejectUnauthorized=true e servername exato
    const ok = parseAndAssertVerifiedProdDatabaseUrl({
      databaseUrl: `postgresql://neondb_owner:${secretPassword}@ep-prod-example.us-east-1.aws.neon.tech/neondb?sslmode=verify-full`,
      expectedDbHost: "ep-prod-example.us-east-1.aws.neon.tech",
      expectedDbName: "neondb",
    });
    expect(ok.dbHost).toBe("ep-prod-example.us-east-1.aws.neon.tech");
    expect(ok.dbName).toBe("neondb");
    expect(ok.sslConfig).toEqual({
      rejectUnauthorized: true,
      servername: "ep-prod-example.us-east-1.aws.neon.tech",
    });
  });

  it("CLI local (migrate:05a) mantém bloqueio estrito contra banco remoto e subprocesso migrate:05a:prod recusa localhost", async () => {
    // Prova que a proteção da CLI local existente NÃO foi enfraquecida
    await expect(
      runMigration05ACli(
        [
          "--org",
          "salao-prod-teste",
          "--location",
          "matriz",
          "--services",
          "inexistente.json",
          "--database-url",
          "postgresql://user:pass@ep-prod.us-east-1.aws.neon.tech/neondb?sslmode=verify-full",
        ],
        {},
      ),
    ).rejects.toThrow(/PostgreSQL local isolado/i);

    // Prova que o subprocesso real tsx de produção funciona (--help) e bloqueia localhost sem escape hatch de CLI
    const helpRes = await execFileAsync(
      "npx",
      ["tsx", "scripts/migrate-appbeleza-05a-prod.ts", "--help"],
      { cwd: process.cwd() },
    );
    expect(helpRes.stdout).toContain("Executor Operacional Seguro de Migração 05A");
    expect(helpRes.stdout).toContain("--execute-production-apply");

    await expect(
      execFileAsync(
        "npx",
        [
          "tsx",
          "scripts/migrate-appbeleza-05a-prod.ts",
          "--org",
          "salao-prod-teste",
          "--location",
          "matriz",
          "--expected-org-id",
          TEST_ORG_ID,
          "--expected-location-id",
          TEST_LOC_ID,
          "--expected-db-host",
          "127.0.0.1",
          "--expected-db-name",
          "kibeleza_05a_test",
          "--services",
          "fake.json",
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            DATABASE_URL: "postgresql://postgres@127.0.0.1:55519/kibeleza_05a_test?sslmode=verify-full",
          },
        },
      ),
    ).rejects.toThrow(/recusa PostgreSQL local/i);
  });

  describe("Integração em PG descartável local (preflight, gates, backup, TOCTOU, apply, retry idempotente, rollback auditável)", () => {
    beforeAll(async () => {
      await resetAndMigrateTestDatabase(TEST_DATABASE_URL);
    });

    beforeEach(async () => {
      await truncateOperationalTables(TEST_DATABASE_URL);
    });

    afterAll(async () => {
      await closeDb();
    });

    async function seedTwoTenants() {
      const db = getDb();
      await db.insert(organizations).values([
        {
          id: TEST_ORG_ID,
          slug: "salao-escovato-qa",
          name: "Salão Escovato QA",
          status: "active",
        },
        {
          id: OTHER_ORG_ID,
          slug: "salao-vizinho-qa",
          name: "Salão Vizinho QA",
          status: "active",
        },
      ]);
      await db.insert(locations).values([
        {
          id: TEST_LOC_ID,
          organizationId: TEST_ORG_ID,
          slug: "matriz",
          name: "Unidade Matriz",
          timezone: "America/Cuiaba",
          status: "active",
        },
        {
          id: OTHER_LOC_ID,
          organizationId: OTHER_ORG_ID,
          slug: "centro",
          name: "Unidade Centro",
          timezone: "America/Cuiaba",
          status: "active",
        },
      ]);
    }

    it("executa ciclo completo preflight -> gates de bloqueio/backup/TOCTOU -> apply -> retry idempotente -> rollback preservando em uso (zero PII)", async () => {
      await seedTwoTenants();
      const db = getDb();
      const parsedTestUrl = new URL(TEST_DATABASE_URL);
      const dbHost = parsedTestUrl.hostname;
      const dbName = parsedTestUrl.pathname.replace(/^\/+/, "");
      const fixedNow = new Date("2026-12-31T06:30:00.000Z");
      const testOpts = { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow };
      const prodEnv = { DATABASE_URL: TEST_DATABASE_URL };

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05a-prod-"));
      try {
        const custFile = path.join(tmpDir, "clientes_ativos.xlsx");
        const profFile = path.join(tmpDir, "profissionais_ativos.json");
        const svcFile = path.join(tmpDir, "servicos.json");
        const manifestFile = path.join(tmpDir, "pendencias.json");
        const approvalFile = path.join(tmpDir, "aprovacao.json");
        const badApprovalFile = path.join(tmpDir, "aprovacao_bloqueada.json");
        const backupFile = path.join(tmpDir, "neondb_pre_05a.dump");

        await writeFile(
          custFile,
          buildSyntheticXlsxBuffer({
            headers: ["Codigo", "Nome Completo", "DDI", "Celular", "CPF", "E-mail", "Cadastro"],
            rows: [
              ["9101", "Camila Prod Um", "55", "(65) 99300-9101", "", "camila1@exemplo.test", "10/10/2025 10:00"],
              ["9102", "Camila Prod Dois", "55", "(65) 99300-9102", "", "", "11/10/2025 10:00"],
              ["9103", "Larissa Sem Celular Prod", "55", "993009103", "", "", "12/10/2025 10:00"],
            ],
          }),
        );
        await writeFile(
          profFile,
          JSON.stringify([
            {
              Pes_Codigo: "9201",
              Nome: "Renata Prof Prod Separada",
              Apelido: "Re",
              Celular: "(65) 99300-9101",
              Email: "",
              Gestor: "Sim",
            },
          ]),
          "utf8",
        );
        await writeFile(
          svcFile,
          JSON.stringify([
            { Ser_Codigo: "9301", Descricao: "Escova Produção Sintética", Valor: "95,00", Tempo: "45", Comissao: "60" },
          ]),
          "utf8",
        );
        await writeFile(
          manifestFile,
          JSON.stringify({
            version: "1",
            sourceSystem: "appbeleza",
            entries: [
              {
                dataset: "customers_active",
                legacyId: "9101",
                reasonCode: "duplicate_cpf_cleared",
                description: "CPF duplicado removido em ambos os cadastros.",
              },
              {
                dataset: "customers_active",
                legacyId: "9102",
                reasonCode: "duplicate_cpf_cleared",
                description: "CPF duplicado removido em ambos os cadastros.",
              },
            ],
          }),
          "utf8",
        );

        const backupPayload = Buffer.from("synthetic-pg-dump-verified-backup-payload-05a");
        await writeFile(backupFile, backupPayload);
        const backupSha = crypto
          .createHash("sha256")
          .update(backupPayload)
          .digest("hex");

        const targetFlags = [
          "--org",
          "salao-escovato-qa",
          "--location",
          "matriz",
          "--expected-org-id",
          TEST_ORG_ID,
          "--expected-location-id",
          TEST_LOC_ID,
          "--expected-db-host",
          dbHost,
          "--expected-db-name",
          dbName,
        ];
        const datasetFlags = [
          "--customers-active",
          custFile,
          "--professionals-active",
          profFile,
          "--services",
          svcFile,
        ];
        const optInFlags = [
          "--allow-incomplete-legacy-phone",
          "--allow-separate-professional-contact",
          "--pendings-manifest",
          manifestFile,
        ];

        // 1) Bloqueia UUID de organização divergente
        await expect(
          runMigration05AProdCli(
            [
              "--org",
              "salao-escovato-qa",
              "--location",
              "matriz",
              "--expected-org-id",
              OTHER_ORG_ID,
              "--expected-location-id",
              TEST_LOC_ID,
              "--expected-db-host",
              dbHost,
              "--expected-db-name",
              dbName,
              ...datasetFlags,
            ],
            prodEnv,
            testOpts,
          ),
        ).rejects.toThrow(/diverge de --expected-org-id/i);

        // 2) Preflight SEM opt-in detecta bloqueios (exitCode 2, ready=false, ZERO writes)
        const blockedPreflight = await runMigration05AProdCli(
          [...targetFlags, ...datasetFlags, "--output-approval", badApprovalFile],
          prodEnv,
          testOpts,
        );
        expect(blockedPreflight.exitCode).toBe(2);
        expect(blockedPreflight.output?.wroteToDatabase).toBe(false);
        expect(blockedPreflight.output?.approval?.readyForProductionApply).toBe(false);
        expect(blockedPreflight.output?.approval?.blockingReasons.length).toBeGreaterThanOrEqual(2);
        expect(await db.select().from(persons)).toHaveLength(0);

        // 3) Preflight LIMPO com opt-in + manifesto (exitCode 0, ZERO writes, ZERO PII)
        const cleanPreflight = await runMigration05AProdCli(
          [
            ...targetFlags,
            ...datasetFlags,
            ...optInFlags,
            "--output-approval",
            approvalFile,
          ],
          prodEnv,
          testOpts,
        );
        expect(cleanPreflight.exitCode).toBe(0);
        expect(cleanPreflight.output?.wroteToDatabase).toBe(false);
        expect(cleanPreflight.output?.readiness?.readyForProductionApply).toBe(true);
        expect(cleanPreflight.output?.readiness?.expectedOperations).toEqual({
          customersToCreate: 3,
          professionalsToCreate: 1,
          servicesToCreate: 1,
          pendingsToOpen: 4, // 2 duplicate_cpf_cleared + 1 missing_valid_phone + 1 shared_contact_separate_identity
        });
        expect(await db.select().from(persons)).toHaveLength(0);
        expect(await db.select().from(legacyMigrationBatches)).toHaveLength(0);

        // Verifica ZERO PII no stdout e no artefato de aprovação
        const approvalRaw = await readFile(approvalFile, "utf8");
        const approval = JSON.parse(approvalRaw) as ProdApprovalArtifact;
        const combinedPreflight = `${cleanPreflight.stdout}\n${approvalRaw}`;
        for (const pii of [
          "Camila Prod Um",
          "Larissa Sem Celular Prod",
          "Renata Prof Prod Separada",
          "camila1@exemplo.test",
          "99300-9101",
        ]) {
          expect(combinedPreflight).not.toContain(pii);
        }

        const buildApplyFlags = (overrides?: {
          approvalPath?: string;
          targetFp?: string;
          manifestCs?: string;
          previewCs?: string;
          backupVerifiedAt?: string;
          backupSha?: string;
        }) => [
          "--execute-production-apply",
          "--confirm-production-write",
          ...targetFlags,
          ...datasetFlags,
          ...optInFlags,
          "--approval-file",
          overrides?.approvalPath ?? approvalFile,
          "--expected-target-fingerprint",
          overrides?.targetFp ?? approval.target.targetFingerprint,
          "--expected-manifest-checksum",
          overrides?.manifestCs ?? approval.manifestChecksum,
          "--expected-preview-checksum",
          overrides?.previewCs ?? approval.previewChecksum,
          "--backup-ref",
          "neon-backup-lively-glade-20261231",
          "--backup-verified-at",
          overrides?.backupVerifiedAt ?? "2026-12-31T06:00:53Z",
          "--backup-file",
          backupFile,
          "--backup-sha256",
          overrides?.backupSha ?? backupSha,
        ];

        // 4) Bloqueia artefato não aprovado, backup expirado, SHA-256 inválido de backup e previewChecksum adulterado
        await expect(
          runMigration05AProdCli(
            buildApplyFlags({ approvalPath: badApprovalFile }),
            prodEnv,
            testOpts,
          ),
        ).rejects.toThrow(/não está liberado para produção/i);

        await expect(
          runMigration05AProdCli(
            buildApplyFlags({ backupVerifiedAt: "2026-12-29T00:00:00Z" }),
            prodEnv,
            testOpts,
          ),
        ).rejects.toThrow(/Backup expirado/i);

        await expect(
          runMigration05AProdCli(
            buildApplyFlags({ backupSha: "0".repeat(64) }),
            prodEnv,
            testOpts,
          ),
        ).rejects.toThrow(/Integridade do backup falhou/i);

        await expect(
          runMigration05AProdCli(
            buildApplyFlags({ previewCs: "f".repeat(64) }),
            prodEnv,
            testOpts,
          ),
        ).rejects.toThrow(/previewChecksum/i);

        // 5) Proteção TOCTOU dentro do lock: se surgir registro conflitante no banco após o preflight, bloqueia!
        const [intruderPerson] = await db
          .insert(persons)
          .values({
            organizationId: TEST_ORG_ID,
            fullName: "Conflito Inserido Pós Preflight",
            fullNameNormalized: "conflito inserido pos preflight",
            phoneRaw: "(65) 99300-9101",
            phoneE164: "+5565993009101",
            email: "camila1@exemplo.test",
            status: "active",
          })
          .returning();
        await db.insert(customerProfiles).values({
          organizationId: TEST_ORG_ID,
          personId: intruderPerson!.id,
          originLocationId: TEST_LOC_ID,
          status: "active",
        });

        await expect(
          runMigration05AProdCli(buildApplyFlags(), prodEnv, testOpts),
        ).rejects.toThrow(/Abortado dentro do lock/i);
        // Remove intruso sintético para seguir para aplicação limpa
        await db.delete(customerProfiles).where(eq(customerProfiles.personId, intruderPerson!.id));
        await db.delete(persons).where(eq(persons.id, intruderPerson!.id));

        // 6) Falha parcial no meio do lote faz rollback atômico completo
        await expect(
          runMigration05AProdCli(buildApplyFlags(), prodEnv, {
            ...testOpts,
            _testInjectFailureAfterDataset: "professionals_active",
          }),
        ).rejects.toThrow(/Falha simulada/i);
        expect(await db.select().from(persons)).toHaveLength(0);
        expect(await db.select().from(legacyMigrationBatches)).toHaveLength(0);

        // 7) Aplicação real validada (com lock, transação, backup verificado e auditoria)
        const applied = await runMigration05AProdCli(
          buildApplyFlags(),
          prodEnv,
          testOpts,
        );
        expect(applied.exitCode).toBe(0);
        expect(applied.output?.wroteToDatabase).toBe(true);
        expect(applied.output?.alreadyApplied).toBe(false);
        expect(applied.output?.executionCounts).toMatchObject({
          customersCreated: 3,
          professionalsCreated: 1,
          professionalsLinked: 0,
          servicesCreated: 1,
          commissionRulesCreated: 0,
          pendingsOpened: 4,
        });

        // Verifica zero efeitos colaterais proibidos + metadados de aprovação/backup gravados no lote
        expect(await db.select().from(user)).toHaveLength(0);
        expect(await db.select().from(invitations)).toHaveLength(0);
        expect(await db.select().from(commissionRules)).toHaveLength(0);
        expect(await db.select().from(commissionEntries)).toHaveLength(0);
        const [batchRow] = await db
          .select()
          .from(legacyMigrationBatches)
          .where(eq(legacyMigrationBatches.id, applied.output!.batchId!));
        expect(batchRow?.optionsSnapshot).toMatchObject({
          executionChannel: "cli_prod_05a",
          approvalId: approval.approvalId,
          targetFingerprint: approval.target.targetFingerprint,
          previewChecksum: approval.previewChecksum,
          backupRef: "neon-backup-lively-glade-20261231",
          backupSha256: backupSha,
        });

        const [svcRow] = await db
          .select()
          .from(services)
          .where(eq(services.organizationId, TEST_ORG_ID));
        expect(svcRow?.bookable).toBe(false);
        const [profRow] = await db
          .select()
          .from(professionalProfiles)
          .where(eq(professionalProfiles.organizationId, TEST_ORG_ID));
        expect(profRow?.acceptsBookings).toBe(false);

        // Tenant vizinho permanece 100% intocado
        expect(
          await db
            .select()
            .from(persons)
            .where(eq(persons.organizationId, OTHER_ORG_ID)),
        ).toHaveLength(0);

        // 8) Reexecução idempotente auditável (zero novas escritas + registra auditoria de retry)
        const retry = await runMigration05AProdCli(
          buildApplyFlags(),
          prodEnv,
          testOpts,
        );
        expect(retry.exitCode).toBe(0);
        expect(retry.output?.alreadyApplied).toBe(true);
        expect(retry.output?.wroteToDatabase).toBe(false);
        expect(retry.output?.batchId).toBe(applied.output!.batchId);
        expect(await db.select().from(customerProfiles)).toHaveLength(3);
        expect(await db.select().from(personRegistrationPendings)).toHaveLength(4);

        const applyAudits = await db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.organizationId, TEST_ORG_ID),
              eq(auditEvents.action, "migration.batch_applied"),
            ),
          );
        expect(applyAudits).toHaveLength(2);
        expect(applyAudits.some((a) => a.metadata?.idempotentRetry === true)).toBe(true);

        // 9) Rollback auditável em produção preserva cliente em comanda aberta e remove o restante
        const [larissa] = await db
          .select()
          .from(customerProfiles)
          .where(
            and(
              eq(customerProfiles.organizationId, TEST_ORG_ID),
              eq(customerProfiles.legacyExternalId, "9103"),
            ),
          );
        await db.insert(commands).values({
          organizationId: TEST_ORG_ID,
          locationId: TEST_LOC_ID,
          commandNumber: 1,
          customerProfileId: larissa!.id,
          originType: "walk_in",
          status: "open",
        });

        // Recusa rollback com fingerprint divergente
        await expect(
          runMigration05AProdCli(
            [
              "--execute-production-rollback",
              "--confirm-production-rollback",
              ...targetFlags,
              "--expected-target-fingerprint",
              "b".repeat(64),
              "--batch-id",
              applied.output!.batchId!,
              "--reason",
              "Tentativa de rollback com fingerprint errado",
            ],
            prodEnv,
            testOpts,
          ),
        ).rejects.toThrow(/Target fingerprint diverge/i);

        const rb = await runMigration05AProdCli(
          [
            "--execute-production-rollback",
            "--confirm-production-rollback",
            ...targetFlags,
            "--expected-target-fingerprint",
            approval.target.targetFingerprint,
            "--batch-id",
            applied.output!.batchId!,
            "--reason",
            "Rollback auditado de validação sintética preservando comanda aberta",
          ],
          prodEnv,
          testOpts,
        );
        expect(rb.exitCode).toBe(0);
        expect(rb.output?.rollback?.preservedInUseCounts.customerProfiles).toBe(1);
        expect(rb.output?.rollback?.deletedCounts.customerProfiles).toBe(2);
        expect(rb.output?.rollback?.deletedCounts.professionalProfiles).toBe(1);
        expect(rb.output?.rollback?.deletedCounts.services).toBe(1);
        expect(rb.output?.rollback?.deletedCounts.registrationPendings).toBe(3);

        const activeMappingsLeft = await db
          .select()
          .from(legacyEntityMappings)
          .where(
            and(
              eq(legacyEntityMappings.organizationId, TEST_ORG_ID),
              eq(legacyEntityMappings.resolutionStatus, "active"),
            ),
          );
        // Apenas person + customer_profile da Larissa (em uso na comanda) continuam ativos
        expect(activeMappingsLeft).toHaveLength(2);
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
