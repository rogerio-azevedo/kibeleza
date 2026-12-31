import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  auditEvents,
  commandItems,
  commandPayments,
  commands,
  commissionEntries,
  customerProfiles,
  fiscalDocuments,
  fiscalJobs,
  invitations,
  ledgerEntries,
  legacyEntityMappings,
  legacyFiscalDocuments,
  legacyMigrationBatches,
  locations,
  memberships,
  organizations,
  paymentMethods,
  persons,
  professionalProfiles,
  receivables,
  roleAssignments,
  services,
  staffLocationLinks,
  staffMembers,
  stockMovements,
  user,
} from "@/db/schema";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { openCommand } from "@/modules/commands/service";
import {
  buildSyntheticXlsxBuffer,
  makeSyntheticValidCpf,
} from "@/modules/migration-05a/test-xlsx-builder";
import {
  resetAndMigrateTestDatabase,
  TEST_DATABASE_URL,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import {
  parseAndAssertVerifiedProd05BDatabaseUrl,
  parseProd05BCliArgs,
  runMigration05BProdCli,
  type Prod05BApprovalArtifact,
} from "./prod-runner";

const execFileAsync = promisify(execFile);

const TEST_ORG_ID = "11111111-1111-4111-8111-111111111111";
const TEST_LOC_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_LOC_ID = "44444444-4444-4444-8444-444444444444";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getLocalDbHostAndName(urlStr: string): { host: string; dbName: string } {
  const parsed = new URL(urlStr);
  return {
    host: parsed.hostname.toLowerCase(),
    dbName: parsed.pathname.replace(/^\/+/, ""),
  };
}

/**
 * Semeia tenant sintético simulando produção APÓS 05A completa:
 * - Clientes ativos + cliente inativa JÁ importada via 05A (para validar reuso 100% em R2);
 * - Profissionais ativos + profissional inativa JÁ importada via 05A (para validar reuso 100% em R2);
 * - Serviço ativo já importado via 05A;
 * - Meio de pagamento PIX operacional já configurado;
 * - Tenant isolado orgB para comprovar zero vazamento multi-tenant.
 */
async function seedProdLikeTenantAfter05A(): Promise<{
  ownerActor: AuthenticatedActor;
  activeCustomerId: string;
  preExistingInactiveCustomerId: string;
  preExistingInactiveProfId: string;
}> {
  const db = getDb();

  const ownerUserId = crypto.randomUUID();
  await db.insert(user).values({
    id: ownerUserId,
    name: "Proprietaria Sintetica Prod05B",
    email: "owner.prod05b@exemplo.local",
    emailVerified: true,
    accountStatus: "active",
  });

  await db.insert(organizations).values([
    {
      id: TEST_ORG_ID,
      slug: "salao-prod-05b",
      name: "Salao Prod 05B Sintetico",
      status: "active",
    },
    {
      id: OTHER_ORG_ID,
      slug: "outro-salao-isolado",
      name: "Outro Salao Isolado",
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

  const [mOrg] = await db
    .insert(memberships)
    .values({
      userId: ownerUserId,
      organizationId: TEST_ORG_ID,
      locationId: null,
      scopeType: "organization",
      status: "active",
    })
    .returning();
  await db.insert(roleAssignments).values({
    organizationId: TEST_ORG_ID,
    locationId: null,
    membershipId: mOrg!.id,
    roleCode: "proprietario",
    status: "active",
  });

  const [mLoc] = await db
    .insert(memberships)
    .values({
      userId: ownerUserId,
      organizationId: TEST_ORG_ID,
      locationId: TEST_LOC_ID,
      scopeType: "location",
      status: "active",
    })
    .returning();
  await db.insert(roleAssignments).values({
    organizationId: TEST_ORG_ID,
    locationId: TEST_LOC_ID,
    membershipId: mLoc!.id,
    roleCode: "proprietario",
    status: "active",
  });

  // 1) Cliente ativo (05A)
  const [pCustActive] = await db
    .insert(persons)
    .values({
      organizationId: TEST_ORG_ID,
      fullName: "Cliente Ativa Prod05B",
      fullNameNormalized: "cliente ativa prod05b",
      phoneRaw: "(65) 99999-1001",
      phoneE164: "+5565999991001",
      contactStatus: "valid",
      cpf: makeSyntheticValidCpf("222333444"),
      status: "active",
    })
    .returning();
  const [custActive] = await db
    .insert(customerProfiles)
    .values({
      organizationId: TEST_ORG_ID,
      personId: pCustActive!.id,
      originLocationId: TEST_LOC_ID,
      legacyExternalId: "510001",
      status: "active",
    })
    .returning();

  // 2) Cliente INATIVA já presente em produção via 05A (simula as 32 inativas já em prod!)
  const [pCustInactive] = await db
    .insert(persons)
    .values({
      organizationId: TEST_ORG_ID,
      fullName: "Cliente Inativa PreExistente 05A",
      fullNameNormalized: "cliente inativa preexistente 05a",
      phoneRaw: "(65) 99999-1002",
      phoneE164: "+5565999991002",
      contactStatus: "valid",
      status: "inactive",
      inactivatedAt: new Date("2026-12-30T00:00:00Z"),
    })
    .returning();
  const [custInactive] = await db
    .insert(customerProfiles)
    .values({
      organizationId: TEST_ORG_ID,
      personId: pCustInactive!.id,
      originLocationId: TEST_LOC_ID,
      legacyExternalId: "510002",
      status: "inactive",
      inactivatedAt: new Date("2026-12-30T00:00:00Z"),
    })
    .returning();

  // 3) Profissional ativa (05A)
  const [pProfActive] = await db
    .insert(persons)
    .values({
      organizationId: TEST_ORG_ID,
      fullName: "Profissional Ativa Prod05B",
      fullNameNormalized: "profissional ativa prod05b",
      phoneRaw: "(65) 99999-2001",
      phoneE164: "+5565999992001",
      contactStatus: "valid",
      status: "active",
    })
    .returning();
  const [staffActive] = await db
    .insert(staffMembers)
    .values({
      organizationId: TEST_ORG_ID,
      personId: pProfActive!.id,
      status: "active",
    })
    .returning();
  await db.insert(staffLocationLinks).values({
    organizationId: TEST_ORG_ID,
    staffMemberId: staffActive!.id,
    locationId: TEST_LOC_ID,
    status: "active",
  });
  const [profActive] = await db
    .insert(professionalProfiles)
    .values({
      organizationId: TEST_ORG_ID,
      personId: pProfActive!.id,
      staffMemberId: staffActive!.id,
      displayName: "PROF ATIVA PROD",
      acceptsBookings: true,
      status: "active",
    })
    .returning();

  // 4) Profissional INATIVA já presente em produção via 05A (simula as 20 inativas já em prod!)
  const [pProfInactive] = await db
    .insert(persons)
    .values({
      organizationId: TEST_ORG_ID,
      fullName: "Profissional Inativa PreExistente 05A",
      fullNameNormalized: "profissional inativa preexistente 05a",
      phoneRaw: null,
      phoneE164: null,
      contactStatus: "pending_phone",
      status: "inactive",
      inactivatedAt: new Date("2026-12-30T00:00:00Z"),
    })
    .returning();
  const [staffInactive] = await db
    .insert(staffMembers)
    .values({
      organizationId: TEST_ORG_ID,
      personId: pProfInactive!.id,
      status: "inactive",
      inactivatedAt: new Date("2026-12-30T00:00:00Z"),
    })
    .returning();
  await db.insert(staffLocationLinks).values({
    organizationId: TEST_ORG_ID,
    staffMemberId: staffInactive!.id,
    locationId: TEST_LOC_ID,
    status: "inactive",
  });
  const [profInactive] = await db
    .insert(professionalProfiles)
    .values({
      organizationId: TEST_ORG_ID,
      personId: pProfInactive!.id,
      staffMemberId: staffInactive!.id,
      displayName: "PROF INATIVA 05A",
      acceptsBookings: false,
      status: "inactive",
      inactivatedAt: new Date("2026-12-30T00:00:00Z"),
    })
    .returning();

  // 5) Serviço ativo (05A)
  const [svcActive] = await db
    .insert(services)
    .values({
      organizationId: TEST_ORG_ID,
      name: "Escova Ativa Prod05B",
      nameNormalized: "escova ativa prod05b",
      durationMinutes: 45,
      priceCents: 11000,
      bookable: true,
      status: "active",
    })
    .returning();

  // Mapeamentos oficiais 05A (incluindo as 2 pessoas inativas pré-existentes!)
  await db.insert(legacyEntityMappings).values([
    {
      organizationId: TEST_ORG_ID,
      sourceSystem: "appbeleza",
      entityType: "customer_profile",
      legacyId: "510001",
      idKind: "official_id",
      sourceDataset: "customers_active",
      targetEntityId: custActive!.id,
      targetTable: "customer_profiles",
      createdTargetInBatch: true,
      rowFingerprint: "fp-cust-510001",
      resolutionStatus: "active",
    },
    {
      organizationId: TEST_ORG_ID,
      sourceSystem: "appbeleza",
      entityType: "customer_profile",
      legacyId: "510002",
      idKind: "official_id",
      sourceDataset: "customers_removed",
      targetEntityId: custInactive!.id,
      targetTable: "customer_profiles",
      createdTargetInBatch: true,
      rowFingerprint: "fp-cust-510002",
      resolutionStatus: "active",
    },
    {
      organizationId: TEST_ORG_ID,
      sourceSystem: "appbeleza",
      entityType: "professional_profile",
      legacyId: "610001",
      idKind: "official_id",
      sourceDataset: "professionals_active",
      targetEntityId: profActive!.id,
      targetTable: "professional_profiles",
      createdTargetInBatch: true,
      rowFingerprint: "fp-prof-610001",
      resolutionStatus: "active",
    },
    {
      organizationId: TEST_ORG_ID,
      sourceSystem: "appbeleza",
      entityType: "professional_profile",
      legacyId: "610002",
      idKind: "official_id",
      sourceDataset: "professionals_removed",
      targetEntityId: profInactive!.id,
      targetTable: "professional_profiles",
      createdTargetInBatch: true,
      rowFingerprint: "fp-prof-610002",
      resolutionStatus: "active",
    },
    {
      organizationId: TEST_ORG_ID,
      sourceSystem: "appbeleza",
      entityType: "service",
      legacyId: "710001",
      idKind: "official_id",
      sourceDataset: "services",
      targetEntityId: svcActive!.id,
      targetTable: "services",
      createdTargetInBatch: true,
      rowFingerprint: "fp-svc-710001",
      resolutionStatus: "active",
    },
  ]);

  // PIX operacional já configurado na unidade
  await db.insert(paymentMethods).values({
    organizationId: TEST_ORG_ID,
    locationId: TEST_LOC_ID,
    name: "PIX Operacional",
    methodType: "pix",
    destinationLabel: "Conta Bancaria Principal",
    acceptsCardBrand: false,
    maxInstallments: 1,
    status: "active",
    sortOrder: 1,
  });

  // Registro isolado na orgB
  const [pOrgB] = await db
    .insert(persons)
    .values({
      organizationId: OTHER_ORG_ID,
      fullName: "Cliente Isolada Org B",
      fullNameNormalized: "cliente isolada org b",
      phoneRaw: "(65) 99999-8888",
      phoneE164: "+5565999998888",
      contactStatus: "valid",
      status: "active",
    })
    .returning();
  await db.insert(customerProfiles).values({
    organizationId: OTHER_ORG_ID,
    personId: pOrgB!.id,
    originLocationId: OTHER_LOC_ID,
    status: "active",
  });

  return {
    ownerActor: {
      userId: ownerUserId,
      email: "owner.prod05b@exemplo.local",
      name: "Proprietaria Sintetica Prod05B",
      sessionId: crypto.randomUUID(),
      accountStatus: "active",
      sessionExpiresAt: new Date(Date.now() + 3_600_000),
    },
    activeCustomerId: custActive!.id,
    preExistingInactiveCustomerId: custInactive!.id,
    preExistingInactiveProfId: profInactive!.id,
  };
}

async function createSyntheticProdDataset() {
  const root = await makeTempDir("kibeleza-05b-prod-test-");
  const m10Dir = path.join(root, "Comandas", "2025", "10-2025");
  await mkdir(m10Dir, { recursive: true });

  const customersRemovedPath = path.join(root, "customers_removed.json");
  const professionalsRemovedPath = path.join(root, "professionals_removed.json");
  const productsCatalogPath = path.join(root, "products_catalog.json");
  const productsStockPath = path.join(root, "products_stock.xlsx");
  const backupDumpPath = path.join(root, "backup_pre_05b.dump");

  // Contém exatamente as pessoas inativas que JÁ existem via 05A (510002 e 610002)
  await writeFile(
    customersRemovedPath,
    JSON.stringify({
      records: [
        {
          Codigo: "510002",
          Nome: "Cliente Inativa PreExistente 05A",
          DDI: "55",
          Celular: "(65) 99999-1002",
        },
      ],
    }),
    "utf8",
  );

  await writeFile(
    professionalsRemovedPath,
    JSON.stringify({
      records: [
        {
          Pes_Codigo: "610002",
          Nome: "Profissional Inativa PreExistente 05A",
          Apelido: "PROF INATIVA 05A",
        },
      ],
    }),
    "utf8",
  );

  await writeFile(
    productsCatalogPath,
    JSON.stringify([
      {
        Codigo: "810001",
        Descricao: "Mascara Sintetica Oficial",
        Marca: "Marca Prod",
        Valor: "85,00",
        Comissao: "10,00",
        Saldo: "4",
      },
    ]),
    "utf8",
  );

  await writeFile(
    productsStockPath,
    buildSyntheticXlsxBuffer({
      headers: [
        "Código",
        "Descrição",
        "Marca",
        "Valor (R$ )",
        "Valor Profissional",
        "Comissão",
        "Qtde",
      ],
      rows: [
        ["810001", "Mascara Sintetica Oficial", "Marca Prod", "85,00", "60,00", "10,00", "4"],
      ],
    }),
  );

  await writeFile(
    path.join(m10Dir, "comandas 10-2025.json"),
    JSON.stringify({
      esperadas: 4,
      comandas: [
        {
          Codigo: "95000001",
          TipoComanda: "1",
          Status: "Fechada",
          CodigoCliente: "510001",
          DataCadastro: "10/10/2025 10:00",
          DataFinaliza: "10/10/2025 11:00",
          FCaData: "10/10/2025",
          Valor: "195,00",
          ValorPago: "195,00",
          Itens: [
            {
              CodItem: "96000001",
              TipoItem: "1",
              CodSerPro: "710001",
              Item: "Escova Ativa Prod05B",
              Profissional_Codigo: "610001",
              Profissional: "PROF ATIVA PROD",
              Quantidade: "1",
              ValorUn: "110,00",
              Valor: "110,00",
            },
            {
              CodItem: "96000002",
              TipoItem: "0",
              CodSerPro: "810001",
              Item: "Mascara Sintetica Oficial",
              Profissional_Codigo: "999",
              CodigoProfissionalComissao: "",
              Quantidade: "1",
              ValorUn: "85,00",
              Valor: "85,00",
            },
          ],
        },
        {
          Codigo: "95000002",
          TipoComanda: "1",
          Status: "Fechada",
          CodigoCliente: "510002",
          DataCadastro: "14/10/2025 14:00",
          DataFinaliza: "14/10/2025 15:00",
          FCaData: "14/10/2025",
          Valor: "120,00",
          ValorPago: "120,00",
          Itens: [
            {
              CodItem: "96000003",
              TipoItem: "1",
              CodSerPro: "710099",
              Item: "Servico Removido Prod05B",
              Profissional_Codigo: "610002",
              Profissional: "PROF INATIVA 05A",
              Quantidade: "1",
              ValorUn: "120,00",
              Valor: "120,00",
            },
          ],
        },
        {
          Codigo: "95000003",
          TipoComanda: "1",
          Status: "Cancelada",
          CodigoCliente: "510001",
          DataCadastro: "15/10/2025 16:00",
          Valor: "70,00",
          Itens: null,
        },
        {
          Codigo: "95000004",
          TipoComanda: "1",
          Status: "Aberta",
          CodigoCliente: "510001",
          DataCadastro: "30/10/2025 18:00",
          Valor: "110,00",
          Itens: [
            {
              CodItem: "96000004",
              TipoItem: "1",
              CodSerPro: "710001",
              Item: "Escova Ativa Prod05B",
              Profissional_Codigo: "610001",
              Profissional: "PROF ATIVA PROD",
              Quantidade: "1",
              ValorUn: "110,00",
              Valor: "110,00",
            },
          ],
        },
      ],
    }),
    "utf8",
  );

  await writeFile(
    path.join(m10Dir, "comandas profissionais 10-2025.json"),
    JSON.stringify({
      esperadas: 1,
      comandas: [
        {
          Codigo: "95000010",
          TipoComanda: "3",
          Status: "Fechada",
          CodigoCliente: "610001",
          DataCadastro: "18/10/2025 11:00",
          DataFinaliza: "18/10/2025 11:20",
          Valor: "55,00",
          ValorPago: "55,00",
          TipoPagamento: "Desconto Comissão",
          Itens: [
            {
              CodItem: "96000010",
              TipoItem: "0",
              CodSerPro: "810099",
              Item: "Produto Removido Prod05B",
              Profissional_Codigo: "610001",
              CodigoProfissionalComissao: "",
              Quantidade: "1",
              ValorUn: "55,00",
              Valor: "55,00",
            },
          ],
        },
      ],
    }),
    "utf8",
  );

  await writeFile(
    path.join(m10Dir, "Analitico Pagamentos 10-2025.xlsx"),
    buildSyntheticXlsxBuffer({
      headers: [
        "Data da Movimentação",
        "Comanda",
        "Tipo Pagamento / Bandeira",
        "Valor Bruto",
        "Taxa",
        "Valor Líquido",
      ],
      rows: [
        ["10/10/2025", "95000001", "PIX", "195,00", "0.00 %", "195,00"],
        ["14/10/2025", "95000002", "Dinheiro", "120,00", "0.00 %", "120,00"],
      ],
    }),
  );

  await writeFile(
    path.join(m10Dir, "Comissões 10-2025.xlsx"),
    buildSyntheticXlsxBuffer({
      headers: [
        "Data",
        "Data de Finalização",
        "Comanda",
        "Profissional",
        "Serviço/Produto/Pacote",
        "Valor Item",
        "%",
        "Valor",
        "Pago",
        "Pagamento",
      ],
      rows: [
        [
          "10/10/2025",
          "10/10/2025 11:00",
          "95000001",
          "PROF ATIVA PROD",
          "Escova Ativa Prod05B",
          "110,00",
          "40,00",
          "44,00",
          "1",
          "PIX",
        ],
        [
          "14/10/2025",
          "14/10/2025 15:00",
          "95000002",
          "PROF INATIVA 05A",
          "Servico Removido Prod05B",
          "120,00",
          "50,00",
          "60,00",
          "0",
          "Dinheiro",
        ],
      ],
    }),
  );

  await writeFile(
    path.join(m10Dir, "Emissões 10-2025.xlsx"),
    buildSyntheticXlsxBuffer({
      headers: [
        "Tipo",
        "Número",
        "Item",
        "Status",
        "Valor",
        "Criado",
        "Cancelamento",
        "Motivo",
      ],
      rows: [
        [
          "Serviço",
          "9001",
          "Comanda 95000001",
          "Autorizada",
          "195,00",
          "10/10/2025 11:05",
          "",
          "",
        ],
        [
          "Serviço",
          "",
          "Comanda 95000001",
          "Negada",
          "195,00",
          "10/10/2025 11:02",
          "",
          "Erro",
        ],
      ],
    }),
  );

  const backupContent = Buffer.from(
    "PGDMP-SYNTHETIC-BACKUP-VERIFIED-05B-TEST-PAYLOAD",
    "utf8",
  );
  await writeFile(backupDumpPath, backupContent);
  const backupSha256 = crypto
    .createHash("sha256")
    .update(backupContent)
    .digest("hex");

  return {
    root,
    comandasRoot: path.join(root, "Comandas"),
    customersRemovedPath,
    professionalsRemovedPath,
    productsCatalogPath,
    productsStockPath,
    backupDumpPath,
    backupSha256,
  };
}

describe("05B-PROD — Executor operacional separado (TLS, alvo, preflight, backup, TOCTOU, reuso 52 inativas, reconciliação, rollback)", () => {
  it("impõe travas estritas de argumentos e verificação TLS sslmode=verify-full sem vazar credenciais", () => {
    const baseFlags = [
      "--wave",
      "05b",
      "--org",
      "salao-prod-05b",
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
      "--comandas-dir",
      "/tmp/comandas",
    ];

    // Padrão é preflight read-only
    const parsedDefault = parseProd05BCliArgs(baseFlags);
    expect(parsedDefault.mode).toBe("preflight");
    expect(parsedDefault.wave).toBe("05b");

    // Flags proibidas em produção
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--database-url", "postgresql://x"]),
    ).toThrow(/--database-url/i);
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--include-open"]),
    ).toThrow(/proibida/i);
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--include-denied-fiscal"]),
    ).toThrow(/proibida/i);
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--allow-demo-org"]),
    ).toThrow(/proibida/i);
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--promote-commissions"]),
    ).toThrow(/proibida/i);
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--cutoff-date", "2026-11-30"]),
    ).toThrow(/proibida/i);

    // Recusa slug demo
    expect(() =>
      parseProd05BCliArgs([
        "--wave",
        "05b",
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
        "--comandas-dir",
        "/tmp/comandas",
      ]),
    ).toThrow(/demonstração/i);

    // Apply exige confirmação + aprovação + checksums + backup
    expect(() =>
      parseProd05BCliArgs([...baseFlags, "--execute-production-apply"]),
    ).toThrow(/--confirm-production-write/i);
    expect(() =>
      parseProd05BCliArgs([
        ...baseFlags,
        "--execute-production-apply",
        "--confirm-production-write",
      ]),
    ).toThrow(/--approval-file/i);

    // Rollback exige confirmação + batch-id + fingerprint + reason >= 10
    expect(() =>
      parseProd05BCliArgs([
        "--execute-production-rollback",
        "--org",
        "salao-prod-05b",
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
      ]),
    ).toThrow(/--confirm-production-rollback/i);

    // Verificação TLS estrita: recusa localhost, recusa sslmode=require, aceita sslmode=verify-full
    expect(() =>
      parseAndAssertVerifiedProd05BDatabaseUrl({
        databaseUrl: "postgresql://postgres:SegredoNaoVazar@127.0.0.1:55499/kibeleza_test",
        expectedDbHost: "127.0.0.1",
        expectedDbName: "kibeleza_test",
      }),
    ).toThrow(/recusa PostgreSQL local/i);

    let errMsg = "";
    try {
      parseAndAssertVerifiedProd05BDatabaseUrl({
        databaseUrl:
          "postgresql://user:SenhaUltraSecreta99@ep-prod.us-east-1.aws.neon.tech/neondb?sslmode=require",
        expectedDbHost: "ep-prod.us-east-1.aws.neon.tech",
        expectedDbName: "neondb",
      });
    } catch (e) {
      errMsg = e instanceof Error ? e.message : String(e);
    }
    expect(errMsg).toMatch(/sslmode=verify-full/i);
    expect(errMsg).not.toContain("SenhaUltraSecreta99");

    const okTls = parseAndAssertVerifiedProd05BDatabaseUrl({
      databaseUrl:
        "postgresql://user:secret@ep-prod.us-east-1.aws.neon.tech/neondb?sslmode=verify-full",
      expectedDbHost: "ep-prod.us-east-1.aws.neon.tech",
      expectedDbName: "neondb",
    });
    expect(okTls.sslConfig).toEqual({
      rejectUnauthorized: true,
      servername: "ep-prod.us-east-1.aws.neon.tech",
    });
  });

  describe("Integração em PostgreSQL local descartável (dados 100% sintéticos)", () => {
    beforeAll(async () => {
      await resetAndMigrateTestDatabase(TEST_DATABASE_URL);
    });

    beforeEach(async () => {
      await truncateOperationalTables(TEST_DATABASE_URL);
    });

    afterEach(async () => {
      while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await rm(dir, { recursive: true, force: true });
      }
    });

    afterAll(async () => {
      await closeDb();
    });

    it("executa preflight -> backup -> apply R2 (reutilizando inativas da 05A) -> TOCTOU -> atomicidade -> apply 05B -> retry -> reconcile -> rollback cirúrgico sem PII", async () => {
      const db = getDb();
      const seeded = await seedProdLikeTenantAfter05A();
      const fx = await createSyntheticProdDataset();
      const { host, dbName } = getLocalDbHostAndName(TEST_DATABASE_URL);
      const fixedNow = new Date("2026-12-31T10:00:00Z");
      const env = { DATABASE_URL: TEST_DATABASE_URL };
      const testOpts = { _testOnlyAllowLocalNonTls: true, _testNow: fixedNow };

      const targetFlags = [
        "--org",
        "salao-prod-05b",
        "--location",
        "matriz",
        "--expected-org-id",
        TEST_ORG_ID,
        "--expected-location-id",
        TEST_LOC_ID,
        "--expected-db-host",
        host,
        "--expected-db-name",
        dbName,
      ];

      // -----------------------------------------------------------------------
      // 1) Preflight --wave 05b ANTES de R2 deve retornar NO-GO (exitCode=2)
      // -----------------------------------------------------------------------
      const pre05BNoGo = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--wave",
          "05b",
          "--comandas-dir",
          fx.comandasRoot,
          "--json",
        ],
        env,
        testOpts,
      );
      expect(pre05BNoGo.exitCode).toBe(2);
      expect(pre05BNoGo.output?.wroteToDatabase).toBe(false);
      expect(pre05BNoGo.output?.approval?.readyForProductionApply).toBe(false);
      expect(
        pre05BNoGo.output?.approval?.expectedOperations05B?.missingPrerequisites
          .missingServiceIds,
      ).toBe(1);
      expect(
        pre05BNoGo.output?.approval?.expectedOperations05B?.missingPrerequisites
          .missingProductIds,
      ).toBe(2);

      // -----------------------------------------------------------------------
      // 2) Preflight --wave r2 --expect-zero-new-people (reutiliza 100% das inativas 05A!)
      // -----------------------------------------------------------------------
      const r2ApprovalPath = path.join(fx.root, "approval_r2.json");
      const r2ReportPath = path.join(fx.root, "report_r2.json");
      const r2Inputs = [
        "--customers-removed",
        fx.customersRemovedPath,
        "--professionals-removed",
        fx.professionalsRemovedPath,
        "--products-catalog",
        fx.productsCatalogPath,
        "--products-stock",
        fx.productsStockPath,
        "--comandas-dir",
        fx.comandasRoot,
        "--expect-zero-new-people",
      ];

      const preR2 = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--wave",
          "r2",
          ...r2Inputs,
          "--output-approval",
          r2ApprovalPath,
          "--output-report",
          r2ReportPath,
          "--json",
        ],
        env,
        testOpts,
      );
      expect(preR2.exitCode).toBe(0);
      expect(preR2.output?.wroteToDatabase).toBe(false);

      const r2Approval = JSON.parse(
        await readFile(r2ApprovalPath, "utf8"),
      ) as Prod05BApprovalArtifact;
      expect(r2Approval.readyForProductionApply).toBe(true);
      expect(r2Approval.expectedOperationsR2).toEqual({
        customersRemovedToCreate: 0,
        customersRemovedToReuse: 1,
        professionalsRemovedToCreate: 0,
        professionalsRemovedToReuse: 1,
        servicesRemovedToCreate: 1,
        servicesToReuse: 0,
        productsOfficialToCreate: 1,
        productsRemovedToCreate: 1,
        productsToReuse: 0,
        paymentMethodsToCreate: 5, // PIX operacional reutilizado!
        paymentMethodsToReuse: 1,
      });

      // Zero PII nos artefatos e stdout
      expect(preR2.stdout).not.toContain("Cliente Ativa Prod05B");
      expect(preR2.stdout).not.toContain("Cliente Inativa PreExistente 05A");
      expect(await readFile(r2ApprovalPath, "utf8")).not.toContain(
        "Profissional Inativa",
      );

      // -----------------------------------------------------------------------
      // 3) Portas de segurança de backup e aprovação (expirado / SHA-256 inválido)
      // -----------------------------------------------------------------------
      const badBackupSha = "0".repeat(64);
      await expect(
        runMigration05BProdCli(
          [
            ...targetFlags,
            "--wave",
            "r2",
            "--execute-production-apply",
            "--confirm-production-write",
            "--approval-file",
            r2ApprovalPath,
            "--expected-target-fingerprint",
            r2Approval.target.targetFingerprint,
            "--expected-manifest-checksum",
            r2Approval.manifestChecksum,
            "--expected-preview-checksum",
            r2Approval.previewChecksum,
            "--backup-ref",
            "backup-neon-20261231-001",
            "--backup-verified-at",
            "2026-12-31T09:50:00Z",
            "--backup-file",
            fx.backupDumpPath,
            "--backup-sha256",
            badBackupSha,
            ...r2Inputs,
          ],
          env,
          testOpts,
        ),
      ).rejects.toThrow(/Integridade do backup falhou/i);

      await expect(
        runMigration05BProdCli(
          [
            ...targetFlags,
            "--wave",
            "r2",
            "--execute-production-apply",
            "--confirm-production-write",
            "--approval-file",
            r2ApprovalPath,
            "--expected-target-fingerprint",
            r2Approval.target.targetFingerprint,
            "--expected-manifest-checksum",
            r2Approval.manifestChecksum,
            "--expected-preview-checksum",
            r2Approval.previewChecksum,
            "--backup-ref",
            "backup-neon-antigo-001",
            "--backup-verified-at",
            "2026-12-29T09:00:00Z",
            ...r2Inputs,
          ],
          env,
          testOpts,
        ),
      ).rejects.toThrow(/Backup expirado/i);

      // -----------------------------------------------------------------------
      // 4) Proteção TOCTOU dentro do lock: altera estado do banco após preflight
      // -----------------------------------------------------------------------
      const [extraSvc] = await db
        .insert(services)
        .values({
          organizationId: TEST_ORG_ID,
          name: "Servico Concorrente TOCTOU",
          nameNormalized: "servico concorrente toctou",
          durationMinutes: 30,
          priceCents: 5000,
          bookable: true,
          status: "active",
        })
        .returning();

      await expect(
        runMigration05BProdCli(
          [
            ...targetFlags,
            "--wave",
            "r2",
            "--execute-production-apply",
            "--confirm-production-write",
            "--approval-file",
            r2ApprovalPath,
            "--expected-target-fingerprint",
            r2Approval.target.targetFingerprint,
            "--expected-manifest-checksum",
            r2Approval.manifestChecksum,
            "--expected-preview-checksum",
            r2Approval.previewChecksum,
            "--backup-ref",
            "backup-neon-20261231-001",
            "--backup-verified-at",
            "2026-12-31T09:50:00Z",
            "--backup-file",
            fx.backupDumpPath,
            "--backup-sha256",
            fx.backupSha256,
            ...r2Inputs,
          ],
          env,
          testOpts,
        ),
      ).rejects.toThrow(/TOCTOU/i);

      // Remove o serviço extra para restaurar o baseline limpo e aplica R2
      await db.delete(services).where(eq(services.id, extraSvc!.id));

      // -----------------------------------------------------------------------
      // 5) Apply --wave r2 (cria 0 pessoas, reutiliza 100% das inativas 05A)
      // -----------------------------------------------------------------------
      const applyR2 = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--wave",
          "r2",
          "--execute-production-apply",
          "--confirm-production-write",
          "--approval-file",
          r2ApprovalPath,
          "--expected-target-fingerprint",
          r2Approval.target.targetFingerprint,
          "--expected-manifest-checksum",
          r2Approval.manifestChecksum,
          "--expected-preview-checksum",
          r2Approval.previewChecksum,
          "--backup-ref",
          "backup-neon-20261231-001",
          "--backup-verified-at",
          "2026-12-31T09:50:00Z",
          "--backup-file",
          fx.backupDumpPath,
          "--backup-sha256",
          fx.backupSha256,
          ...r2Inputs,
          "--json",
        ],
        env,
        testOpts,
      );

      expect(applyR2.exitCode).toBe(0);
      expect(applyR2.output?.wroteToDatabase).toBe(true);
      expect(applyR2.output?.round2Result?.created.customersRemoved).toBe(0);
      expect(applyR2.output?.round2Result?.created.professionalsRemoved).toBe(0);
      expect(applyR2.output?.round2Result?.reusedExisting.customers).toBe(1);
      expect(applyR2.output?.round2Result?.reusedExisting.professionals).toBe(1);
      expect(applyR2.output?.round2Result?.created.servicesRemoved).toBe(1);
      expect(applyR2.output?.round2Result?.created.products).toBe(2);
      expect(applyR2.output?.round2Result?.created.paymentMethods).toBe(5);
      const r2BatchId = applyR2.output!.round2Result!.batchId;

      // -----------------------------------------------------------------------
      // 6) Preflight --wave 05b (agora 100% GO!)
      // -----------------------------------------------------------------------
      const hApprovalPath = path.join(fx.root, "approval_05b.json");
      const pre05B = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--wave",
          "05b",
          "--comandas-dir",
          fx.comandasRoot,
          "--output-approval",
          hApprovalPath,
          "--json",
        ],
        env,
        testOpts,
      );
      expect(pre05B.exitCode).toBe(0);
      expect(pre05B.output?.wroteToDatabase).toBe(false);

      const hApproval = JSON.parse(
        await readFile(hApprovalPath, "utf8"),
      ) as Prod05BApprovalArtifact;
      expect(hApproval.readyForProductionApply).toBe(true);
      expect(hApproval.expectedOperations05B?.commandsToCreate).toBe(4); // 3 clientes (2 fechadas + 1 cancelada; 1 aberta excluída) + 1 consumo prof
      expect(hApproval.expectedOperations05B?.commandsExcludedOpen).toBe(1);
      expect(hApproval.expectedOperations05B?.commissionsDueCentsExpected).toBe(0);
      expect(
        hApproval.expectedOperations05B?.commissionEntriesSettledToCreate,
      ).toBe(1);
      expect(
        hApproval.expectedOperations05B
          ?.commissionEntriesPendingReconciliationToCreate,
      ).toBe(1);
      expect(hApproval.expectedOperations05B?.legacyFiscalDocumentsToCreate).toBe(
        1,
      );

      // -----------------------------------------------------------------------
      // 7) Falha no meio da transação 05B faz rollback 100% atômico!
      // -----------------------------------------------------------------------
      const apply05BFlags = [
        ...targetFlags,
        "--wave",
        "05b",
        "--execute-production-apply",
        "--confirm-production-write",
        "--approval-file",
        hApprovalPath,
        "--expected-target-fingerprint",
        hApproval.target.targetFingerprint,
        "--expected-manifest-checksum",
        hApproval.manifestChecksum,
        "--expected-preview-checksum",
        hApproval.previewChecksum,
        "--backup-ref",
        "backup-neon-20261231-002",
        "--backup-verified-at",
        "2026-12-31T09:55:00Z",
        "--backup-file",
        fx.backupDumpPath,
        "--backup-sha256",
        fx.backupSha256,
        "--comandas-dir",
        fx.comandasRoot,
        "--json",
      ];

      await expect(
        runMigration05BProdCli(apply05BFlags, env, {
          ...testOpts,
          _testInjectFailureAfterTable05B: "command_items",
        }),
      ).rejects.toThrow(/Falha sintética injetada/i);

      const [cmdsAfterFail] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(commands);
      const [itemsAfterFail] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(commandItems);
      expect(cmdsAfterFail?.cnt).toBe(0);
      expect(itemsAfterFail?.cnt).toBe(0);

      // -----------------------------------------------------------------------
      // 8) Apply real 05B + reconciliação in-tx + zero efeitos colaterais
      // -----------------------------------------------------------------------
      const apply05B = await runMigration05BProdCli(apply05BFlags, env, testOpts);
      expect(apply05B.exitCode).toBe(0);
      expect(apply05B.output?.wroteToDatabase).toBe(true);
      expect(apply05B.output?.historyResult?.created).toEqual({
        commands: 4,
        commandItems: 4,
        commandPayments: 3,
        commissionEntries: 2,
        stagedUnmatchedCommissions: 0,
        legacyFiscalDocuments: 1,
        mappings: 14,
      });
      const hBatchId = apply05B.output!.historyResult!.batchId;

      // Retry idempotente exato
      const retry05B = await runMigration05BProdCli(apply05BFlags, env, testOpts);
      expect(retry05B.exitCode).toBe(0);
      expect(retry05B.output?.wroteToDatabase).toBe(false);
      expect(retry05B.output?.historyResult?.deduplicated).toBe(true);
      expect(retry05B.output?.historyResult?.batchId).toBe(hBatchId);

      // -----------------------------------------------------------------------
      // 9) Modo --reconcile (somente leitura) -> 0 anomalias, 0 side effects!
      // -----------------------------------------------------------------------
      const recRes = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--reconcile",
          "--batch-id",
          hBatchId,
          "--approval-file",
          hApprovalPath,
          "--json",
        ],
        env,
        testOpts,
      );
      expect(recRes.exitCode).toBe(0);
      expect(recRes.output?.wroteToDatabase).toBe(false);
      expect(recRes.output?.reconcile?.ok).toBe(true);
      expect(recRes.output?.reconcile?.anomalies).toEqual([]);
      expect(recRes.output?.reconcile?.verifiedBatchMatch).toBe(true);
      expect(recRes.output?.reconcile?.invariants).toMatchObject({
        legacyPendingWithNonZeroDueOrPayout: 0,
        legacyCommissionsWithDueCents: 0,
        legacyOpenCommandsCount: 0,
        proConsumptionWithCustomerCount: 0,
        fiscalDocsLinkedToLegacyCommands: 0,
        fiscalJobsLinkedToLegacyCommands: 0,
        ledgerEntriesLinkedToLegacyCommands: 0,
        receivablesLinkedToLegacyCommands: 0,
        stockMovementsLinkedToLegacyCommands: 0,
        commandCounterLastNumber: 4,
        maxCommandNumber: 4,
        commandCounterConsistent: true,
      });

      // Confere audit_events registrados e sem PII
      const audits = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.organizationId, TEST_ORG_ID));
      expect(audits.length).toBeGreaterThanOrEqual(3); // R2 + 05B + retry
      const auditBlob = JSON.stringify(audits);
      expect(auditBlob).not.toContain("Cliente Ativa Prod05B");
      expect(auditBlob).not.toContain("99999-1001");

      // -----------------------------------------------------------------------
      // 10) Comanda nativa pós-virada (#5) + Rollback cirúrgico 05B e R2
      // -----------------------------------------------------------------------
      const nativeCmd = await openCommand({
        actor: seeded.ownerActor,
        organizationSlug: "salao-prod-05b",
        locationSlug: "matriz",
        input: {
          customerProfileId: seeded.activeCustomerId,
          originType: "walk_in",
        },
      });
      expect(nativeCmd.command.commandNumber).toBe(5);

      const rb05B = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--execute-production-rollback",
          "--confirm-production-rollback",
          "--expected-target-fingerprint",
          hApproval.target.targetFingerprint,
          "--batch-id",
          hBatchId,
          "--reason",
          "Validação de rollback cirúrgico 05B em ensaio sintético",
          "--json",
        ],
        env,
        testOpts,
      );
      expect(rb05B.exitCode).toBe(0);
      expect(rb05B.output?.rollback?.deleted.commands).toBe(4);
      expect(rb05B.output?.rollback?.deleted.commandItems).toBe(4);
      expect(rb05B.output?.rollback?.deleted.commandPayments).toBe(3);
      expect(rb05B.output?.rollback?.deleted.commissionEntries).toBe(2);
      expect(rb05B.output?.rollback?.deleted.legacyFiscalDocuments).toBe(1);

      // Comanda nativa #5 preservada intacta!
      const remCmds = await db
        .select()
        .from(commands)
        .where(eq(commands.organizationId, TEST_ORG_ID));
      expect(remCmds).toHaveLength(1);
      expect(remCmds[0]?.id).toBe(nativeCmd.command.id);

      // Rollback cirúrgico de R2: remove produtos/serviços/meios de R2, MAS JAMAS APAGA as pessoas inativas da 05A!
      const rbR2 = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--execute-production-rollback",
          "--confirm-production-rollback",
          "--expected-target-fingerprint",
          r2Approval.target.targetFingerprint,
          "--batch-id",
          r2BatchId,
          "--reason",
          "Validação de rollback cirúrgico R2 preservando inativas da 05A",
          "--json",
        ],
        env,
        testOpts,
      );
      expect(rbR2.exitCode).toBe(0);
      expect(rbR2.output?.rollback?.deleted.products).toBe(2);
      expect(rbR2.output?.rollback?.deleted.services).toBe(1);
      expect(rbR2.output?.rollback?.deleted.paymentMethods).toBe(5);
      expect(rbR2.output?.rollback?.deleted.persons).toBe(0);
      expect(rbR2.output?.rollback?.deleted.customerProfiles).toBe(0);
      expect(rbR2.output?.rollback?.deleted.professionalProfiles).toBe(0);

      // Confirma que as pessoas inativas pré-existentes da 05A e a orgB permanecem 100% intactas!
      const [custStillThere] = await db
        .select()
        .from(customerProfiles)
        .where(
          and(
            eq(customerProfiles.organizationId, TEST_ORG_ID),
            eq(customerProfiles.id, seeded.preExistingInactiveCustomerId),
          ),
        );
      const [profStillThere] = await db
        .select()
        .from(professionalProfiles)
        .where(
          and(
            eq(professionalProfiles.organizationId, TEST_ORG_ID),
            eq(professionalProfiles.id, seeded.preExistingInactiveProfId),
          ),
        );
      const [orgBCustCnt] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(customerProfiles)
        .where(eq(customerProfiles.organizationId, OTHER_ORG_ID));

      expect(custStillThere).toBeDefined();
      expect(profStillThere).toBeDefined();
      expect(orgBCustCnt?.cnt).toBe(1);

      // Verifica zero resíduos nas tabelas operacionais sensíveis
      const [
        [fDocs],
        [fJobs],
        [stk],
        [led],
        [rec],
        [inv],
        [pays],
        [comms],
        [fLeg],
        [batches],
      ] = await Promise.all([
        db.select({ cnt: sql<number>`count(*)::int` }).from(fiscalDocuments),
        db.select({ cnt: sql<number>`count(*)::int` }).from(fiscalJobs),
        db.select({ cnt: sql<number>`count(*)::int` }).from(stockMovements),
        db.select({ cnt: sql<number>`count(*)::int` }).from(ledgerEntries),
        db.select({ cnt: sql<number>`count(*)::int` }).from(receivables),
        db.select({ cnt: sql<number>`count(*)::int` }).from(invitations),
        db.select({ cnt: sql<number>`count(*)::int` }).from(commandPayments),
        db.select({ cnt: sql<number>`count(*)::int` }).from(commissionEntries),
        db.select({ cnt: sql<number>`count(*)::int` }).from(legacyFiscalDocuments),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(legacyMigrationBatches)
          .where(eq(legacyMigrationBatches.organizationId, TEST_ORG_ID)),
      ]);
      expect(fDocs?.cnt).toBe(0);
      expect(fJobs?.cnt).toBe(0);
      expect(stk?.cnt).toBe(0);
      expect(led?.cnt).toBe(0);
      expect(rec?.cnt).toBe(0);
      expect(inv?.cnt).toBe(0);
      expect(pays?.cnt).toBe(0);
      expect(comms?.cnt).toBe(0);
      expect(fLeg?.cnt).toBe(0);
      expect(batches?.cnt).toBe(2); // R2 rolled_back + 05B rolled_back

      // -----------------------------------------------------------------------
      // 11) --expect-zero-new-people bloqueia (NO-GO) se houver pessoa nova não mapeada
      // -----------------------------------------------------------------------
      const extraRemovedPath = path.join(fx.root, "customers_removed_extra.json");
      await writeFile(
        extraRemovedPath,
        JSON.stringify({
          records: [
            {
              Codigo: "519999",
              Nome: "Cliente Nao Mapeada Ainda",
              DDI: "55",
              Celular: "(65) 99999-7777",
            },
          ],
        }),
        "utf8",
      );
      const preZeroFail = await runMigration05BProdCli(
        [
          ...targetFlags,
          "--wave",
          "r2",
          "--customers-removed",
          extraRemovedPath,
          "--expect-zero-new-people",
          "--json",
        ],
        env,
        testOpts,
      );
      expect(preZeroFail.exitCode).toBe(2);
      expect(preZeroFail.output?.approval?.readyForProductionApply).toBe(false);
      expect(
        preZeroFail.output?.approval?.blockingReasons.join(" "),
      ).toMatch(/--expect-zero-new-people/i);

      // -----------------------------------------------------------------------
      // 12) Subprocesso CLI real (scripts/migrate-appbeleza-05b-prod.ts)
      // -----------------------------------------------------------------------
      const cliHelp = await execFileAsync(
        "npx",
        ["tsx", "scripts/migrate-appbeleza-05b-prod.ts", "--help"],
        { cwd: process.cwd() },
      );
      expect(cliHelp.stdout).toMatch(/Executor Operacional Seguro 05B/i);
      expect(cliHelp.stdout).toMatch(/sslmode=verify-full/i);
    });
  });
});
