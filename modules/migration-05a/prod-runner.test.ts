import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { Client } from "pg";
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
  legacyStagingRecords,
  locations,
  organizations,
  personRegistrationPendings,
  persons,
  professionalProfiles,
  services,
  staffLocationLinks,
  staffMembers,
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
import {
  buildSyntheticXlsxBuffer,
  makeSyntheticValidCpf,
} from "./test-xlsx-builder";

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

    it("garante paridade 100% bulk × linha-a-linha em lote sintético representativo de 1.365 registros e 103 pendências (86 pessoas), mede round-trips/tempo, isola 2 orgs, retry e rollback total", async () => {
      await seedTwoTenants();
      const db = getDb();
      const parsedTestUrl = new URL(TEST_DATABASE_URL);
      const dbHost = parsedTestUrl.hostname;
      const dbName = parsedTestUrl.pathname.replace(/^\/+/, "");
      const fixedNow = new Date("2026-12-31T06:45:00.000Z");
      const prodEnv = { DATABASE_URL: TEST_DATABASE_URL };

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05a-1365-bulk-"));
      try {
        const custFile = path.join(tmpDir, "clientes_1217.json");
        const profFile = path.join(tmpDir, "profissionais_22.json");
        const svcFile = path.join(tmpDir, "servicos_126.json");
        const manifestFile = path.join(tmpDir, "pendencias_103.json");
        const approvalAFile = path.join(tmpDir, "aprovacao_orgA.json");
        const approvalBFile = path.join(tmpDir, "aprovacao_orgB.json");
        const backupFile = path.join(tmpDir, "backup_1365.dump");

        // 1.217 clientes sintéticos:
        // - 8 sem celular válido (IDs 10001..10008 -> auto missing_valid_phone)
        // - 22 de 11 pares com CPF limpo (IDs 10009..10030 -> manifesto duplicate_cpf_cleared)
        // - 18 em 9 pares de tupla repetida com IDs distintos (IDs 10031..10048)
        // - demais com telefones válidos, alguns com CPF válido, e-mail, nascimento, endereço e notas
        const customersJson = Array.from({ length: 1217 }, (_, idx) => {
          const seq = idx + 1;
          const legacyId = String(10000 + seq);
          const isPendingPhone = seq <= 8;
          const isDuplicateTuplePair = seq >= 31 && seq <= 48;
          const pairBase = isDuplicateTuplePair ? Math.floor((seq - 31) / 2) : seq;
          const phoneSuffix = String(1000 + (pairBase % 8999)).padStart(4, "0");
          const phoneMid = String(99400 + Math.floor(pairBase / 8999)).slice(0, 5);
          const validCpf =
            seq >= 100 && seq < 500
              ? makeSyntheticValidCpf(String(100000000 + seq))
              : "";

          return {
            Codigo: legacyId,
            "Nome Completo": isDuplicateTuplePair
              ? `Cliente Tupla Sintética ${pairBase}`
              : `Cliente Base Sintético ${String(seq).padStart(4, "0")}`,
            DDI: "55",
            Celular: isPendingPhone ? `9940${String(seq).padStart(4, "0")}` : `(65) ${phoneMid}-${phoneSuffix}`,
            CPF: validCpf,
            "E-mail": seq % 5 === 0 ? `cliente${seq}@exemplo.test` : "",
            Nascimento: seq % 7 === 0 ? "15/06/1992" : "",
            Cadastro: "10/10/2025 10:00",
            Obs: seq % 10 === 0 ? `Nota sintética ${seq}` : "",
          };
        });

        // 22 profissionais sintéticos:
        // - 11 compartilham telefone com clientes 10051..10061 (auto shared_contact_separate_identity)
        // - 3 marcados com Gestor=Sim (zero acesso/papel criado)
        const professionalsJson = Array.from({ length: 22 }, (_, idx) => {
          const seq = idx + 1;
          const legacyId = String(20000 + seq);
          const sharesCustomerPhone = seq <= 11;
          const sharedPhone = customersJson[50 + idx]!.Celular;
          return {
            Pes_Codigo: legacyId,
            Nome: `Profissional Sintética ${String(seq).padStart(2, "0")}`,
            Apelido: `Prof ${seq}`,
            Celular: sharesCustomerPhone
              ? sharedPhone
              : `(65) 99800-${String(2000 + seq).padStart(4, "0")}`,
            Email: seq % 4 === 0 ? `prof${seq}@exemplo.test` : "",
            Gestor: seq <= 3 ? "Sim" : "Não",
            Disp: "",
          };
        });

        // 126 serviços sintéticos (mix 60%, 50%, 100%, vazio -> todos bookable=false, zero comissão)
        const servicesJson = Array.from({ length: 126 }, (_, idx) => {
          const seq = idx + 1;
          const com =
            seq <= 90 ? "60" : seq <= 119 ? "50" : seq <= 123 ? "100" : "";
          return {
            Ser_Codigo: String(30000 + seq),
            Descricao: `Serviço Sintético ${String(seq).padStart(3, "0")}`,
            Valor: `${50 + (seq % 10) * 15},00`,
            Tempo: String(30 + (seq % 4) * 15),
            Comissao: com,
            TCa_Descricao: "",
            Disponivel: "",
            Ser_Dis_Apresentacao: seq % 2 === 0 ? "1" : "0",
          };
        });

        // Manifesto para atingir EXATAMENTE 103 pendências abertas em 86 pessoas distintas:
        // Auto já abre:
        //   - 8 clientes (10001..10008): missing_valid_phone (8 pessoas, 8 pendências)
        //   - 11 profissionais (20001..20011): shared_contact_separate_identity (11 pessoas, 11 pendências)
        // Manifesto adiciona:
        //   - 22 clientes (10009..10030): duplicate_cpf_cleared (22 pessoas novas, 22 pendências)
        //   - 44 clientes (10031..10074): invalid_email_cleared (44 pessoas novas, 44 pendências)
        //   - 1 profissional (20012): legacy_manager_review (1 pessoa nova -> total 8+11+22+44+1 = 86 pessoas!)
        //   - 17 pendências secundárias em pessoas já sinalizadas (10009..10025: invalid_birth_date_cleared -> 8+11+22+44+1+17 = 103 pendências!)
        const manifestEntries = [
          ...Array.from({ length: 22 }, (_, i) => ({
            dataset: "customers_active" as const,
            legacyId: String(10009 + i),
            reasonCode: "duplicate_cpf_cleared" as const,
            description: "CPF duplicado removido em ambos os registros na preparação.",
          })),
          ...Array.from({ length: 44 }, (_, i) => ({
            dataset: "customers_active" as const,
            legacyId: String(10031 + i),
            reasonCode: "invalid_email_cleared" as const,
            description: "E-mail inválido saneado antes da importação.",
          })),
          {
            dataset: "professionals_active" as const,
            legacyId: "20012",
            reasonCode: "legacy_manager_review" as const,
            description: "Revisar necessidade de convite para gestor legado.",
          },
          ...Array.from({ length: 17 }, (_, i) => ({
            dataset: "customers_active" as const,
            legacyId: String(10009 + i),
            reasonCode: "invalid_birth_date_cleared" as const,
            description: "Data de nascimento inválida saneada na preparação.",
          })),
        ];

        await writeFile(custFile, JSON.stringify(customersJson), "utf8");
        await writeFile(profFile, JSON.stringify(professionalsJson), "utf8");
        await writeFile(svcFile, JSON.stringify(servicesJson), "utf8");
        await writeFile(
          manifestFile,
          JSON.stringify({
            version: "1",
            sourceSystem: "appbeleza",
            entries: manifestEntries,
          }),
          "utf8",
        );

        const backupPayload = Buffer.from("verified-backup-1365-parity-test");
        await writeFile(backupFile, backupPayload);
        const backupSha = crypto
          .createHash("sha256")
          .update(backupPayload)
          .digest("hex");

        const commonInputFlags = [
          "--customers-active",
          custFile,
          "--professionals-active",
          profFile,
          "--services",
          svcFile,
          "--allow-incomplete-legacy-phone",
          "--allow-separate-professional-contact",
          "--pendings-manifest",
          manifestFile,
        ];

        const flagsOrgA = [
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
        const flagsOrgB = [
          "--org",
          "salao-vizinho-qa",
          "--location",
          "centro",
          "--expected-org-id",
          OTHER_ORG_ID,
          "--expected-location-id",
          OTHER_LOC_ID,
          "--expected-db-host",
          dbHost,
          "--expected-db-name",
          dbName,
        ];

        // Preflight em ambas as orgs (sem escrita)
        const preA = await runMigration05AProdCli(
          [...flagsOrgA, ...commonInputFlags, "--output-approval", approvalAFile],
          prodEnv,
          { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow },
        );
        const preB = await runMigration05AProdCli(
          [...flagsOrgB, ...commonInputFlags, "--output-approval", approvalBFile],
          prodEnv,
          { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow },
        );
        expect(preA.exitCode).toBe(0);
        expect(preB.exitCode).toBe(0);
        const appA = JSON.parse(
          await readFile(approvalAFile, "utf8"),
        ) as ProdApprovalArtifact;
        const appB = JSON.parse(
          await readFile(approvalBFile, "utf8"),
        ) as ProdApprovalArtifact;

        const buildApplyFor = (
          orgFlags: string[],
          approvalPath: string,
          approval: ProdApprovalArtifact,
        ) => [
          "--execute-production-apply",
          "--confirm-production-write",
          ...orgFlags,
          ...commonInputFlags,
          "--approval-file",
          approvalPath,
          "--expected-target-fingerprint",
          approval.target.targetFingerprint,
          "--expected-manifest-checksum",
          approval.manifestChecksum,
          "--expected-preview-checksum",
          approval.previewChecksum,
          "--backup-ref",
          "neon-backup-1365-test",
          "--backup-verified-at",
          "2026-12-31T06:30:00Z",
          "--backup-file",
          backupFile,
          "--backup-sha256",
          backupSha,
        ];

        // 1) Atomicidade no meio do fast path bulk: falha após legacy_entity_mappings reverte 100%
        await expect(
          runMigration05AProdCli(
            buildApplyFor(flagsOrgA, approvalAFile, appA),
            prodEnv,
            {
              _testOnlyAllowLocalNonTls: true,
              _testNow: fixedNow,
              _testInjectFailureInBulkAfterTable: "legacy_entity_mappings",
            },
          ),
        ).rejects.toThrow(/Falha simulada no fast path bulk/i);
        expect(await db.select().from(persons)).toHaveLength(0);
        expect(await db.select().from(legacyMigrationBatches)).toHaveLength(0);

        // Helper para instrumentar contagem real de SQL round-trips no driver pg
        async function measureSqlRoundTrips<T>(
          fn: () => Promise<T>,
        ): Promise<{ result: T; queryCount: number; durationMs: number }> {
          let queryCount = 0;
          const origQuery = Client.prototype.query;
          Client.prototype.query = function patchedQuery(
            this: Client,
            ...qArgs: unknown[]
          ) {
            queryCount += 1;
            return (origQuery as (...a: unknown[]) => unknown).apply(
              this,
              qArgs,
            );
          } as typeof Client.prototype.query;
          const t0 = performance.now();
          try {
            const result = await fn();
            return {
              result,
              queryCount,
              durationMs: Math.round(performance.now() - t0),
            };
          } finally {
            Client.prototype.query = origQuery;
          }
        }

        // 2) Aplica na Org A via FAST PATH BULK medindo round-trips e tempo
        const bulkRun = await measureSqlRoundTrips(() =>
          runMigration05AProdCli(
            buildApplyFor(flagsOrgA, approvalAFile, appA),
            prodEnv,
            { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow },
          ),
        );
        expect(bulkRun.result.exitCode).toBe(0);
        expect(bulkRun.result.output?.executionPath).toBe("bulk_clean_new");
        expect(bulkRun.result.output?.executionCounts).toMatchObject({
          customersCreated: 1217,
          professionalsCreated: 22,
          professionalsLinked: 0,
          servicesCreated: 126,
          commissionRulesCreated: 0,
          pendingsOpened: 103,
        });

        // 3) Aplica o MESMO lote na Org B via CAMINHO ORIGINAL LINHA-A-LINHA medindo round-trips e tempo
        const rowRun = await measureSqlRoundTrips(() =>
          runMigration05AProdCli(
            buildApplyFor(flagsOrgB, approvalBFile, appB),
            prodEnv,
            {
              _testOnlyAllowLocalNonTls: true,
              _testNow: fixedNow,
              _testDisableBulkFastPath: true,
            },
          ),
        );
        expect(rowRun.result.exitCode).toBe(0);
        expect(rowRun.result.output?.executionPath).toBe("row_by_row");
        expect(rowRun.result.output?.executionCounts).toEqual(
          bulkRun.result.output?.executionCounts,
        );

        // Benchmark: fast path reduz ~5.500+ round-trips para <= 60 (>90x redução!)
        console.info(
          `[05A-BENCHMARK-1365] bulk_clean_new: ${bulkRun.queryCount} SQL round-trips (${bulkRun.durationMs}ms local) vs row_by_row: ${rowRun.queryCount} SQL round-trips (${rowRun.durationMs}ms local)`,
        );
        expect(bulkRun.queryCount).toBeLessThanOrEqual(60);
        expect(rowRun.queryCount).toBeGreaterThanOrEqual(4500);

        // 4) Verificação de PARIDADE 100% DE CONTEÚDO entre Org A (bulk) e Org B (row_by_row)
        async function loadComparableOrgSnapshot(orgId: string) {
          const [
            orgPersons,
            orgCustomers,
            orgStaff,
            orgLinks,
            orgProfs,
            orgSvcs,
            orgMaps,
            orgPendings,
            orgStaging,
          ] = await Promise.all([
            db.select().from(persons).where(eq(persons.organizationId, orgId)),
            db
              .select()
              .from(customerProfiles)
              .where(eq(customerProfiles.organizationId, orgId)),
            db
              .select()
              .from(staffMembers)
              .where(eq(staffMembers.organizationId, orgId)),
            db
              .select()
              .from(staffLocationLinks)
              .where(eq(staffLocationLinks.organizationId, orgId)),
            db
              .select()
              .from(professionalProfiles)
              .where(eq(professionalProfiles.organizationId, orgId)),
            db
              .select()
              .from(services)
              .where(eq(services.organizationId, orgId)),
            db
              .select()
              .from(legacyEntityMappings)
              .where(eq(legacyEntityMappings.organizationId, orgId)),
            db
              .select()
              .from(personRegistrationPendings)
              .where(eq(personRegistrationPendings.organizationId, orgId)),
            db
              .select()
              .from(legacyStagingRecords)
              .where(eq(legacyStagingRecords.organizationId, orgId)),
          ]);

          const personLegacyById = new Map<string, string>();
          for (const m of orgMaps) {
            if (m.entityType === "person" && m.targetEntityId) {
              personLegacyById.set(m.targetEntityId, m.legacyId);
            }
          }
          const svcLegacyById = new Map<string, string>();
          for (const m of orgMaps) {
            if (m.entityType === "service" && m.targetEntityId) {
              svcLegacyById.set(m.targetEntityId, m.legacyId);
            }
          }

          return {
            counts: {
              persons: orgPersons.length,
              customers: orgCustomers.length,
              staff: orgStaff.length,
              staffLinks: orgLinks.length,
              professionals: orgProfs.length,
              services: orgSvcs.length,
              mappings: orgMaps.length,
              pendings: orgPendings.length,
              pendingDistinctPersons: new Set(orgPendings.map((p) => p.personId))
                .size,
              pendingPhonePersons: orgPersons.filter(
                (p) => p.contactStatus === "pending_phone",
              ).length,
              staging: orgStaging.length,
            },
            personsNorm: orgPersons
              .map((p) => ({
                legacyId: personLegacyById.get(p.id),
                userId: p.userId,
                fullName: p.fullName,
                fullNameNormalized: p.fullNameNormalized,
                phoneRaw: p.phoneRaw,
                phoneE164: p.phoneE164,
                contactStatus: p.contactStatus,
                secondaryPhoneRaw: p.secondaryPhoneRaw,
                secondaryPhoneE164: p.secondaryPhoneE164,
                email: p.email,
                cpf: p.cpf,
                birthDate: p.birthDate,
                address: p.address,
                status: p.status,
                version: p.version,
              }))
              .sort((a, b) => (a.legacyId ?? "").localeCompare(b.legacyId ?? "")),
            customersNorm: orgCustomers
              .map((c) => ({
                legacyExternalId: c.legacyExternalId,
                personLegacyId: personLegacyById.get(c.personId),
                acquisitionOrigin: c.acquisitionOrigin,
                referralNote: c.referralNote,
                notes: c.notes,
                status: c.status,
                version: c.version,
              }))
              .sort((a, b) =>
                (a.legacyExternalId ?? "").localeCompare(
                  b.legacyExternalId ?? "",
                ),
              ),
            profsNorm: orgProfs
              .map((pr) => ({
                personLegacyId: personLegacyById.get(pr.personId),
                displayName: pr.displayName,
                specialty: pr.specialty,
                colorToken: pr.colorToken,
                acceptsBookings: pr.acceptsBookings,
                status: pr.status,
                version: pr.version,
              }))
              .sort((a, b) =>
                (a.personLegacyId ?? "").localeCompare(b.personLegacyId ?? ""),
              ),
            servicesNorm: orgSvcs
              .map((s) => ({
                legacyId: svcLegacyById.get(s.id),
                categoryId: s.categoryId,
                name: s.name,
                nameNormalized: s.nameNormalized,
                durationMinutes: s.durationMinutes,
                priceCents: s.priceCents,
                suggestedReturnDays: s.suggestedReturnDays,
                bookable: s.bookable,
                status: s.status,
                version: s.version,
              }))
              .sort((a, b) => (a.legacyId ?? "").localeCompare(b.legacyId ?? "")),
            mappingsNorm: orgMaps
              .map((m) => ({
                entityType: m.entityType,
                legacyId: m.legacyId,
                idKind: m.idKind,
                sourceDataset: m.sourceDataset,
                sourceIdField: m.sourceIdField,
                targetTable: m.targetTable,
                createdTargetInBatch: m.createdTargetInBatch,
                rowFingerprint: m.rowFingerprint,
                resolutionStatus: m.resolutionStatus,
                legacyMetadata: m.legacyMetadata,
              }))
              .sort((a, b) =>
                `${a.entityType}:${a.legacyId}`.localeCompare(
                  `${b.entityType}:${b.legacyId}`,
                ),
              ),
            pendingsNorm: orgPendings
              .map((p) => ({
                personLegacyId: personLegacyById.get(p.personId),
                entityScope: p.entityScope,
                reasonCode: p.reasonCode,
                sourceDataset: p.sourceDataset,
                legacyId: p.legacyId,
                description: p.description,
                status: p.status,
              }))
              .sort((a, b) =>
                `${a.entityScope}:${a.legacyId}:${a.reasonCode}`.localeCompare(
                  `${b.entityScope}:${b.legacyId}:${b.reasonCode}`,
                ),
              ),
            stagingNorm: orgStaging
              .map((s) => ({
                dataset: s.dataset,
                entityType: s.entityType,
                rowNumber: s.rowNumber,
                legacyId: s.legacyId,
                rowFingerprint: s.rowFingerprint,
                classification: s.classification,
                actionTaken: s.actionTaken,
                reasonCodes: s.reasonCodes,
                unmappedFields: s.unmappedFields,
                normalizedPayload: s.normalizedPayload,
                conflictCandidates: s.conflictCandidates,
              }))
              .sort((a, b) =>
                `${a.dataset}:${String(a.rowNumber).padStart(5, "0")}`.localeCompare(
                  `${b.dataset}:${String(b.rowNumber).padStart(5, "0")}`,
                ),
              ),
          };
        }

        const snapA = await loadComparableOrgSnapshot(TEST_ORG_ID);
        const snapB = await loadComparableOrgSnapshot(OTHER_ORG_ID);

        // Exatamente os números alvo do lote real 1.365!
        expect(snapA.counts).toEqual({
          persons: 1239,
          customers: 1217,
          staff: 22,
          staffLinks: 22,
          professionals: 22,
          services: 126,
          mappings: 2626,
          pendings: 103,
          pendingDistinctPersons: 86,
          pendingPhonePersons: 8,
          staging: 1365,
        });
        expect(snapA.counts).toEqual(snapB.counts);
        expect(snapA.personsNorm).toEqual(snapB.personsNorm);
        expect(snapA.customersNorm).toEqual(snapB.customersNorm);
        expect(snapA.profsNorm).toEqual(snapB.profsNorm);
        expect(snapA.servicesNorm).toEqual(snapB.servicesNorm);
        expect(snapA.mappingsNorm).toEqual(snapB.mappingsNorm);
        expect(snapA.pendingsNorm).toEqual(snapB.pendingsNorm);
        expect(snapA.stagingNorm).toEqual(snapB.stagingNorm);

        // 5) Retry idempotente na Org A (zero novas escritas)
        const retryA = await runMigration05AProdCli(
          buildApplyFor(flagsOrgA, approvalAFile, appA),
          prodEnv,
          { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow },
        );
        expect(retryA.exitCode).toBe(0);
        expect(retryA.output?.alreadyApplied).toBe(true);
        expect(retryA.output?.wroteToDatabase).toBe(false);
        expect(retryA.output?.batchId).toBe(bulkRun.result.output!.batchId);

        // 6) Rollback total na Org A (zera 100% Org A, preserva 100% Org B!)
        const rbA = await measureSqlRoundTrips(() =>
          runMigration05AProdCli(
            [
              "--execute-production-rollback",
              "--confirm-production-rollback",
              ...flagsOrgA,
              "--expected-target-fingerprint",
              appA.target.targetFingerprint,
              "--batch-id",
              bulkRun.result.output!.batchId!,
              "--reason",
              "Validação de rollback integral dos 1.365 registros no teste de paridade",
            ],
            prodEnv,
            { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow },
          ),
        );
        expect(rbA.result.exitCode).toBe(0);
        expect(rbA.result.output?.rollback?.deletedCounts).toEqual({
          registrationPendings: 103,
          commissionRules: 0,
          services: 126,
          professionalProfiles: 22,
          staffMembers: 22,
          customerProfiles: 1217,
          persons: 1239,
        });
        expect(rbA.result.output?.rollback?.mappingsRolledBack).toBe(2626);
        console.info(
          `[05A-BENCHMARK-1365-ROLLBACK] ${rbA.queryCount} SQL round-trips (${rbA.durationMs}ms local)`,
        );
        expect(rbA.queryCount).toBeLessThanOrEqual(50);

        // Org A zerada; Org B intacta com todos os 1.365 / 2.626 / 103!
        const snapAAfterRb = await loadComparableOrgSnapshot(TEST_ORG_ID);
        expect(snapAAfterRb.counts.persons).toBe(0);
        expect(snapAAfterRb.counts.customers).toBe(0);
        expect(snapAAfterRb.counts.professionals).toBe(0);
        expect(snapAAfterRb.counts.services).toBe(0);
        expect(snapAAfterRb.counts.pendings).toBe(0);

        const snapBAfterRb = await loadComparableOrgSnapshot(OTHER_ORG_ID);
        expect(snapBAfterRb.counts).toEqual(snapB.counts);
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
