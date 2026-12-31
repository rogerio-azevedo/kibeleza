import crypto from "node:crypto";
import { Client } from "pg";
import { applyLegacyCutoff, previewLegacyCutoff } from "@/modules/commissions/legacy-cutoff";
import { DECLARED_SETTLED_REASON, DECLARED_DUE_REASON } from "@/modules/commissions/legacy-cutoff-labels";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  auditEvents,
  cashSessions,
  commandItems,
  commandPayments,
  commands,
  commissionEntries,
  commissionPayouts,
  customerProfiles,
  fiscalDocuments,
  fiscalJobs,
  fiscalSequences,
  invitations,
  ledgerEntries,
  legacyEntityMappings,
  legacyFiscalDocuments,
  legacyMigrationBatches,
  legacyStagingRecords,
  locationCommandCounters,
  locations,
  memberships,
  organizations,
  paymentMethods,
  persons,
  products,
  professionalProfiles,
  professionalWeeklySchedules,
  receivables,
  roleAssignments,
  services,
  staffLocationLinks,
  staffMembers,
  stockMovements,
  user,
} from "@/db/schema";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { listLocationCommands, openCommand } from "@/modules/commands/service";
import {
  createCommissionPayout,
  getCommissionsReport,
} from "@/modules/commissions/service";
import {
  getFinanceDashboard,
  refundClosedCommand,
} from "@/modules/finance/service";
import { enqueueFiscalDocumentsOnCommandCloseTx } from "@/modules/fiscal/checkout-hook";
import {
  buildSyntheticXlsxBuffer,
  makeSyntheticValidCpf,
} from "@/modules/migration-05a/test-xlsx-builder";
import {
  resetAndMigrateTestDatabase,
  TEST_DATABASE_URL,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { runMigration05BCli } from "./cli-runner";
import {
  executeApplyHistory05B,
  executeApplyRound2,
  executeRollback05B,
  loadExistingTenantIdsFor05B,
  promoteLegacyCommissionsByCutoff,
} from "./engine-db";
import { analyzeHistory05BFromDisk } from "./parser-05b";
import { analyzeRound2FromDisk } from "./parser-r2";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

type TenantFixture = {
  orgAId: string;
  orgASlug: string;
  locAId: string;
  locASlug: string;
  orgBId: string;
  locBId: string;
  ownerActor: AuthenticatedActor;
  activeCustomerId: string;
  activeProfId: string;
  activeServiceId: string;
  sharedCpf: string;
};

async function seedTenantsAndR1Baseline(): Promise<TenantFixture> {
  const db = getDb();

  const ownerUserId = crypto.randomUUID();
  await db.insert(user).values({
    id: ownerUserId,
    name: "Proprietaria Teste 05B",
    email: "owner.05b@exemplo.local",
    emailVerified: true,
    accountStatus: "active",
  });

  const [orgA] = await db
    .insert(organizations)
    .values({
      name: "Salao Ensaio 05B",
      slug: "salao-ensaio-05b",
      status: "active",
    })
    .returning();

  const [locA] = await db
    .insert(locations)
    .values({
      organizationId: orgA!.id,
      name: "Unidade Matriz",
      slug: "matriz",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();

  const [orgB] = await db
    .insert(organizations)
    .values({
      name: "Outro Salao Isolado",
      slug: "outro-salao-b",
      status: "active",
    })
    .returning();

  const [locB] = await db
    .insert(locations)
    .values({
      organizationId: orgB!.id,
      name: "Filial B",
      slug: "filial-b",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();

  const [orgMembership] = await db
    .insert(memberships)
    .values({
      userId: ownerUserId,
      organizationId: orgA!.id,
      locationId: null,
      scopeType: "organization",
      status: "active",
    })
    .returning();

  await db.insert(roleAssignments).values({
    organizationId: orgA!.id,
    locationId: null,
    membershipId: orgMembership!.id,
    roleCode: "proprietario",
    status: "active",
  });

  const [locMembership] = await db
    .insert(memberships)
    .values({
      userId: ownerUserId,
      organizationId: orgA!.id,
      locationId: locA!.id,
      scopeType: "location",
      status: "active",
    })
    .returning();

  await db.insert(roleAssignments).values({
    organizationId: orgA!.id,
    locationId: locA!.id,
    membershipId: locMembership!.id,
    roleCode: "proprietario",
    status: "active",
  });

  // Simula 05A Rodada 1 já aplicada em orgA (1 cliente ativo, 1 prof ativo, 1 serviço ativo)
  const sharedCpf = makeSyntheticValidCpf("123456789");

  const [custPerson] = await db
    .insert(persons)
    .values({
      organizationId: orgA!.id,
      fullName: "Cliente Ativa R1",
      fullNameNormalized: "cliente ativa r1",
      phoneRaw: "(65) 99999-0001",
      phoneE164: "+5565999990001",
      contactStatus: "valid",
      cpf: sharedCpf,
      status: "active",
    })
    .returning();

  const [activeCustomer] = await db
    .insert(customerProfiles)
    .values({
      organizationId: orgA!.id,
      personId: custPerson!.id,
      originLocationId: locA!.id,
      legacyExternalId: "100001",
      status: "active",
    })
    .returning();

  const [profPerson] = await db
    .insert(persons)
    .values({
      organizationId: orgA!.id,
      fullName: "Profissional Ativa R1",
      fullNameNormalized: "profissional ativa r1",
      phoneRaw: "(65) 99999-0002",
      phoneE164: "+5565999990002",
      contactStatus: "valid",
      status: "active",
    })
    .returning();

  const [staff] = await db
    .insert(staffMembers)
    .values({
      organizationId: orgA!.id,
      personId: profPerson!.id,
      status: "active",
    })
    .returning();

  await db.insert(staffLocationLinks).values({
    organizationId: orgA!.id,
    staffMemberId: staff!.id,
    locationId: locA!.id,
    status: "active",
  });

  const [activeProf] = await db
    .insert(professionalProfiles)
    .values({
      organizationId: orgA!.id,
      personId: profPerson!.id,
      staffMemberId: staff!.id,
      displayName: "PROF ATIVA",
      acceptsBookings: true,
      status: "active",
    })
    .returning();

  const [activeService] = await db
    .insert(services)
    .values({
      organizationId: orgA!.id,
      name: "Escova Ativa R1",
      nameNormalized: "escova ativa r1",
      durationMinutes: 45,
      priceCents: 10000,
      bookable: true,
      status: "active",
    })
    .returning();

  // Mapeamentos oficiais R1
  await db.insert(legacyEntityMappings).values([
    {
      organizationId: orgA!.id,
      sourceSystem: "appbeleza",
      entityType: "customer_profile",
      legacyId: "100001",
      idKind: "official_id",
      sourceDataset: "customers_active",
      targetEntityId: activeCustomer!.id,
      targetTable: "customer_profiles",
      createdTargetInBatch: true,
      rowFingerprint: "r1-cust-100001",
      resolutionStatus: "active",
    },
    {
      organizationId: orgA!.id,
      sourceSystem: "appbeleza",
      entityType: "professional_profile",
      legacyId: "200001",
      idKind: "official_id",
      sourceDataset: "professionals_active",
      targetEntityId: activeProf!.id,
      targetTable: "professional_profiles",
      createdTargetInBatch: true,
      rowFingerprint: "r1-prof-200001",
      resolutionStatus: "active",
    },
    {
      organizationId: orgA!.id,
      sourceSystem: "appbeleza",
      entityType: "service",
      legacyId: "300001",
      idKind: "official_id",
      sourceDataset: "services",
      targetEntityId: activeService!.id,
      targetTable: "services",
      createdTargetInBatch: true,
      rowFingerprint: "r1-svc-300001",
      resolutionStatus: "active",
    },
  ]);

  // Cria também um cliente na orgB para comprovar isolamento multi-tenant
  const [orgBPerson] = await db
    .insert(persons)
    .values({
      organizationId: orgB!.id,
      fullName: "Cliente Org B",
      fullNameNormalized: "cliente org b",
      phoneRaw: "(65) 99999-9999",
      phoneE164: "+5565999999999",
      contactStatus: "valid",
      status: "active",
    })
    .returning();
  await db.insert(customerProfiles).values({
    organizationId: orgB!.id,
    personId: orgBPerson!.id,
    originLocationId: locB!.id,
    status: "active",
  });

  // Cria meio PIX operacional pré-existente em locA para validar reutilização sem duplicar
  await db.insert(paymentMethods).values({
    organizationId: orgA!.id,
    locationId: locA!.id,
    name: "PIX Operacional",
    methodType: "pix",
    destinationLabel: "Conta Corrente Principal",
    acceptsCardBrand: false,
    maxInstallments: 1,
    status: "active",
    sortOrder: 1,
  });

  return {
    orgAId: orgA!.id,
    orgASlug: orgA!.slug,
    locAId: locA!.id,
    locASlug: locA!.slug,
    orgBId: orgB!.id,
    locBId: locB!.id,
    ownerActor: {
      userId: ownerUserId,
      email: "owner.05b@exemplo.local",
      name: "Proprietaria Teste 05B",
      sessionId: crypto.randomUUID(),
      accountStatus: "active",
      sessionExpiresAt: new Date(Date.now() + 3_600_000),
    },
    activeCustomerId: activeCustomer!.id,
    activeProfId: activeProf!.id,
    activeServiceId: activeService!.id,
    sharedCpf,
  };
}

async function buildSyntheticFixturesOnDisk(sharedCpf: string) {
  const root = await makeTempDir("kibeleza-05b-integ-");
  const m10Dir = path.join(root, "Comandas", "2025", "10-2025");
  const m11Dir = path.join(root, "Comandas", "2025", "11-2025");
  await mkdir(m10Dir, { recursive: true });
  await mkdir(m11Dir, { recursive: true });

  const custRemovedPath = path.join(root, "customers_removed.json");
  const profRemovedPath = path.join(root, "professionals_removed.json");
  const prodCatalogPath = path.join(root, "products_catalog.json");
  const prodStockPath = path.join(root, "products_stock.xlsx");

  await writeFile(
    custRemovedPath,
    JSON.stringify([
      {
        legacyPersonId: "100002",
        name: "Cliente Removida R2",
        ddi: "55",
        cell: "(65) 98888-1002",
        // Mesmo CPF da cliente ativa R1 -> deve limpar CPF sem falhar nem mesclar!
        cpf: sharedCpf,
      },
    ]),
    "utf8",
  );

  await writeFile(
    profRemovedPath,
    JSON.stringify([
      {
        legacyPersonId: "200002",
        name: "Profissional Removida R2",
        alias: "PROF REM R2",
        ddi: "55",
        cell: "",
      },
    ]),
    "utf8",
  );

  await writeFile(
    prodCatalogPath,
    JSON.stringify([
      {
        Codigo: "400001",
        Descricao: "Oleo Capilar Oficial",
        Marca: "Marca Sintetica",
        Valor: "95,00",
        Comissao: "10,00",
        Saldo: "3.5 d",
      },
    ]),
    "utf8",
  );

  await writeFile(
    prodStockPath,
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
        [
          "400001",
          "Oleo Capilar Oficial",
          "Marca Sintetica",
          "95,00",
          "70,00",
          "10,00",
          "3.5 d",
        ],
      ],
    }),
  );

  // Mês 10-2025: comandas de clientes
  await writeFile(
    path.join(m10Dir, "comandas 10-2025.json"),
    JSON.stringify({
      esperadas: 5,
      comandas: [
        {
          Codigo: "88000001",
          TipoComanda: "1",
          Status: "Fechada",
          CodigoCliente: "100001",
          DataCadastro: "10/10/2025 10:00",
          DataFinaliza: "10/10/2025 11:00",
          FCaData: "10/10/2025",
          Valor: "195,00",
          ValorPago: "195,00",
          Itens: [
            {
              CodItem: "77000001",
              TipoItem: "1",
              CodSerPro: "300001",
              Item: "Escova Ativa R1",
              Profissional_Codigo: "200001",
              Profissional: "PROF ATIVA",
              Quantidade: "1",
              ValorUn: "100,00",
              Valor: "100,00",
            },
            {
              CodItem: "77000002",
              TipoItem: "0",
              CodSerPro: "400001",
              Item: "Oleo Capilar Oficial",
              Profissional_Codigo: "999",
              CodigoProfissionalComissao: "",
              Quantidade: "1",
              ValorUn: "95,00",
              Valor: "95,00",
            },
          ],
        },
        {
          Codigo: "88000002",
          TipoComanda: "1",
          Status: "Fechada",
          CodigoCliente: "",
          DataCadastro: "28/10/2025 15:00",
          DataFinaliza: "03/11/2025 10:00",
          FCaData: "03/11/2025",
          Valor: "130,00",
          ValorPago: "130,00",
          Itens: [
            {
              CodItem: "77000003",
              TipoItem: "1",
              CodSerPro: "300002",
              Item: "Servico Removido Historico",
              Profissional_Codigo: "200002",
              Profissional: "PROF REM R2",
              Quantidade: "1",
              ValorUn: "120,00",
              Valor: "120,00",
            },
          ],
        },
        {
          Codigo: "88000003",
          TipoComanda: "1",
          Status: "Cancelada",
          CodigoCliente: "100002",
          DataCadastro: "15/10/2025 12:00",
          Valor: "80,00",
          Itens: null,
        },
        {
          Codigo: "88000004",
          TipoComanda: "1",
          Status: "Aberta",
          CodigoCliente: "100001",
          DataCadastro: "30/10/2025 18:00",
          Valor: "100,00",
          Itens: [
            {
              CodItem: "77000004",
              TipoItem: "1",
              CodSerPro: "300001",
              Item: "Escova Ativa R1",
              Profissional_Codigo: "200001",
              Profissional: "PROF ATIVA",
              Quantidade: "1",
              ValorUn: "100,00",
              Valor: "100,00",
            },
          ],
        },
        {
          Codigo: "88000005",
          TipoComanda: "1",
          Status: "Fechada",
          CodigoCliente: "100002",
          DataCadastro: "20/10/2025 14:00",
          DataFinaliza: "20/10/2025 14:30",
          Valor: "60,00",
          ValorPago: "60,00",
          TipoPagamento: "Dinheiro",
          Itens: null,
        },
      ],
    }),
    "utf8",
  );

  // Consumo de profissional em 10-2025 e 11-2025 (TipoComanda="3")
  await writeFile(
    path.join(m10Dir, "comandas profissionais 10-2025.json"),
    JSON.stringify({
      esperadas: 1,
      comandas: [
        {
          Codigo: "88000010",
          TipoComanda: "3",
          Status: "Fechada",
          CodigoCliente: "200001",
          DataCadastro: "22/10/2025 10:00",
          DataFinaliza: "22/10/2025 10:15",
          FCaData: "",
          Valor: "50,00",
          ValorPago: "50,00",
          TipoPagamento: "Desconto Comissão",
          Itens: [
            {
              CodItem: "77000010",
              TipoItem: "0",
              CodSerPro: "400099",
              Item: "Produto Removido Historico",
              Profissional_Codigo: "200001",
              CodigoProfissionalComissao: "",
              Quantidade: "1",
              ValorUn: "50,00",
              Valor: "50,00",
            },
          ],
        },
      ],
    }),
    "utf8",
  );

  await writeFile(
    path.join(m11Dir, "comandas 11-2025.json"),
    JSON.stringify({
      esperadas: 1,
      comandas: [
        {
          Codigo: "88000020",
          TipoComanda: "1",
          Status: "Fechada",
          CodigoCliente: "100001",
          DataCadastro: "10/11/2025 09:00",
          DataFinaliza: "10/11/2025 10:00",
          FCaData: "10/11/2025",
          Valor: "100,00",
          ValorPago: "100,00",
          Itens: [
            {
              CodItem: "77000020",
              TipoItem: "1",
              CodSerPro: "300001",
              Item: "Escova Ativa R1",
              Profissional_Codigo: "200001",
              Profissional: "PROF ATIVA",
              Quantidade: "1",
              ValorUn: "100,00",
              Valor: "100,00",
            },
          ],
        },
      ],
    }),
    "utf8",
  );

  await writeFile(
    path.join(m11Dir, "comandas profissionais 11-2025.json"),
    JSON.stringify({
      esperadas: 1,
      comandas: [
        {
          Codigo: "88000021",
          TipoComanda: "3",
          Status: "Fechada",
          CodigoCliente: "200001",
          DataCadastro: "12/11/2025 11:00",
          DataFinaliza: "12/11/2025 11:10",
          Valor: "35,00",
          ValorPago: "35,00",
          TipoPagamento: "Desconto Comissão",
          Itens: [
            {
              CodItem: "77000021",
              TipoItem: "0",
              CodSerPro: "400001",
              Item: "Oleo Capilar Oficial",
              Profissional_Codigo: "200001",
              CodigoProfissionalComissao: "",
              Quantidade: "1",
              ValorUn: "35,00",
              Valor: "35,00",
            },
          ],
        },
      ],
    }),
    "utf8",
  );

  // Pagamentos 10-2025 e 11-2025 (com cross-month para 88000002)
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
        ["10/10/2025", "88000001", "PIX", "100,00", "0,00", "100,00"],
        [
          "10/10/2025",
          "88000001",
          "Cartão de Crédito / Visa",
          "95,00",
          "2,85",
          "92,15",
        ],
      ],
    }),
  );

  await writeFile(
    path.join(m11Dir, "Analitico Pagamentos 11-2025.xlsx"),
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
        ["03/11/2025", "88000002", "Cartão de Débito / Elo", "130,00", "1,30", "128,70"],
        ["10/11/2025", "88000020", "PIX", "100,00", "0,00", "100,00"],
      ],
    }),
  );

  // Comissões 10-2025 e 11-2025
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
          "88000001",
          "PROF ATIVA",
          "Escova Ativa R1",
          "100,00",
          "40,00",
          "40,00",
          "1",
          "PIX",
        ],
        [
          "28/10/2025",
          "03/11/2025 10:00",
          "88000002",
          "PROF REM R2",
          "Servico Removido Historico",
          "120,00",
          "50,00",
          "60,00",
          "0",
          "Cartão de Débito",
        ],
        [
          "20/10/2025",
          "20/10/2025 14:30",
          "88000005",
          "PROF ATIVA",
          "Servico Comanda Null",
          "60,00",
          "40,00",
          "24,00",
          "0",
          "Dinheiro",
        ],
      ],
    }),
  );

  await writeFile(
    path.join(m11Dir, "Comissões 11-2025.xlsx"),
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
          "10/11/2025",
          "10/11/2025 10:00",
          "88000020",
          "PROF ATIVA",
          "Escova Ativa R1",
          "100,00",
          "40,00",
          "40,00",
          "0",
          "PIX",
        ],
      ],
    }),
  );

  // Emissões 10-2025
  await writeFile(
    path.join(m10Dir, "Emissões 10-2025.xlsx"),
    buildSyntheticXlsxBuffer({
      headers: ["Tipo", "Número", "Item", "Status", "Valor", "Criado", "Cancelamento", "Motivo"],
      rows: [
        ["Serviço", "5001", "Comanda 88000001", "Autorizada", "195,00", "10/10/2025 11:05", "", ""],
        ["Serviço", "", "Comanda 88000001", "Negada", "195,00", "10/10/2025 11:01", "", "Erro"],
        ["Pacote - Serviço", "5002", "Pacote Escova", "Autorizada", "400,00", "18/10/2025 15:00", "", ""],
      ],
    }),
  );

  return {
    root,
    comandasRoot: path.join(root, "Comandas"),
    custRemovedPath,
    profRemovedPath,
    prodCatalogPath,
    prodStockPath,
  };
}

describe("migration-05b — integration tests (PG descartável)", () => {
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

  it("executa fluxo completo R2 -> 05B, valida guardas operacionais, promoção de comissões, rollback cirúrgico e isolamento", async () => {
    const db = getDb();
    const tenant = await seedTenantsAndR1Baseline();
    const fx = await buildSyntheticFixturesOnDisk(tenant.sharedCpf);

    // -----------------------------------------------------------------------
    // 1) Fail-closed: tentar rodar 05B ANTES de R2 deve abortar sem gravar nada
    // -----------------------------------------------------------------------
    const plan05B = await analyzeHistory05BFromDisk({
      comandasRootDir: fx.comandasRoot,
    });
    await expect(
      executeApplyHistory05B({
        db,
        organizationId: tenant.orgAId,
        locationId: tenant.locAId,
        plan: plan05B,
      }),
    ).rejects.toThrow(/Pré-requisitos ausentes/);

    const [cmdCountBefore] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commands);
    expect(cmdCountBefore?.cnt).toBe(0);

    // -----------------------------------------------------------------------
    // 2) Aplicar Onda 1 (05A-R2)
    // -----------------------------------------------------------------------
    const existingIds = await loadExistingTenantIdsFor05B({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
    });
    const planR2 = await analyzeRound2FromDisk({
      customersRemovedJsonPath: fx.custRemovedPath,
      professionalsRemovedJsonPath: fx.profRemovedPath,
      productsCatalogJsonPath: fx.prodCatalogPath,
      productsStockXlsxPath: fx.prodStockPath,
      comandasRootDir: fx.comandasRoot,
      existingServiceLegacyIds: new Set(existingIds.serviceByLegacyId.keys()),
    });

    const r2Res = await executeApplyRound2({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      plan: planR2,
    });

    expect(r2Res.deduplicated).toBe(false);
    expect(r2Res.created.customersRemoved).toBe(1);
    expect(r2Res.created.professionalsRemoved).toBe(1);
    expect(r2Res.created.servicesRemoved).toBe(1);
    expect(r2Res.created.products).toBe(2); // 1 oficial + 1 removido do histórico
    expect(r2Res.created.paymentMethods).toBe(5); // PIX pré-existente reutilizado!
    expect(r2Res.reusedExisting.paymentMethods).toBe(1);
    expect(r2Res.skippedConflicts.cpfClearedOnRemovedCustomer).toBe(1);

    // Verifica que ZERO contas/convites/agendas/movimentos de estoque foram criados em R2
    const [invCount] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(invitations);
    const [schedCount] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(professionalWeeklySchedules);
    const [stockCount] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(stockMovements);
    expect(invCount?.cnt).toBe(0);
    expect(schedCount?.cnt).toBe(0);
    expect(stockCount?.cnt).toBe(0);

    // Reexecução de R2 deve ser 100% idempotente
    const r2Retry = await executeApplyRound2({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      plan: planR2,
    });
    expect(r2Retry.deduplicated).toBe(true);
    expect(r2Retry.batchId).toBe(r2Res.batchId);

    // -----------------------------------------------------------------------
    // 3) Aplicar Onda 3 (05B Histórico Integral)
    // -----------------------------------------------------------------------
    const res05B = await executeApplyHistory05B({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      plan: plan05B,
    });

    expect(res05B.deduplicated).toBe(false);
    expect(res05B.created.commands).toBe(7); // 5 de clientes (4 fechadas + 1 cancelada; 1 aberta excluída) + 2 de profissionais
    expect(res05B.created.commandItems).toBe(6);
    expect(res05B.created.commandPayments).toBe(7); // 2 split + 1 cross-month + 1 pix 11-25 + 1 dinheiro null-items + 2 desconto comissão
    expect(res05B.created.commissionEntries).toBe(3); // 3 casadas com item
    expect(res05B.created.stagedUnmatchedCommissions).toBe(1); // comissão da comanda 88000005 (Itens:null) em staging!
    expect(res05B.created.legacyFiscalDocuments).toBe(2); // 1 serviço + 1 pacote (Negada ignorada)
    expect(res05B.commandNumberRange).toEqual({ first: 1, last: 7 });

    // Verifica ZERO efeitos colaterais operacionais/fiscais/financeiros/estoque
    const [
      [fDocsCnt],
      [fJobsCnt],
      [fSeqCnt],
      [cashCnt],
      [ledgerCnt],
      [recCnt],
      [payoutCnt],
      [stockAfterCnt],
      [stagingCnt],
    ] = await Promise.all([
      db.select({ cnt: sql<number>`count(*)::int` }).from(fiscalDocuments),
      db.select({ cnt: sql<number>`count(*)::int` }).from(fiscalJobs),
      db.select({ cnt: sql<number>`count(*)::int` }).from(fiscalSequences),
      db.select({ cnt: sql<number>`count(*)::int` }).from(cashSessions),
      db.select({ cnt: sql<number>`count(*)::int` }).from(ledgerEntries),
      db.select({ cnt: sql<number>`count(*)::int` }).from(receivables),
      db.select({ cnt: sql<number>`count(*)::int` }).from(commissionPayouts),
      db.select({ cnt: sql<number>`count(*)::int` }).from(stockMovements),
      db.select({ cnt: sql<number>`count(*)::int` }).from(legacyStagingRecords),
    ]);
    expect(fDocsCnt?.cnt).toBe(0);
    expect(fJobsCnt?.cnt).toBe(0);
    expect(fSeqCnt?.cnt).toBe(0);
    expect(cashCnt?.cnt).toBe(0);
    expect(ledgerCnt?.cnt).toBe(0);
    expect(recCnt?.cnt).toBe(0);
    expect(payoutCnt?.cnt).toBe(0);
    expect(stockAfterCnt?.cnt).toBe(0);
    expect(stagingCnt?.cnt).toBe(1);

    // -----------------------------------------------------------------------
    // 4) Guardas operacionais em tempo de execução
    // -----------------------------------------------------------------------
    // 4a) listLocationCommands exclui professional_consumption e suporta walk-in (customerProfileId=null)
    const listedCmds = await listLocationCommands({
      actor: tenant.ownerActor,
      organizationSlug: tenant.orgASlug,
      locationSlug: tenant.locASlug,
    });
    expect(listedCmds).toHaveLength(5);
    expect(listedCmds.every((c) => c.commandKind === "customer")).toBe(true);
    expect(listedCmds.some((c) => c.customerProfileId === null)).toBe(true);

    // 4b) Relatório de comissões: Pago=0 em legacy_pending_reconciliation NÃO infla totalDuePendingCents
    const commReport = await getCommissionsReport({
      actor: tenant.ownerActor,
      organizationSlug: tenant.orgASlug,
      locationSlug: tenant.locASlug,
      startDate: "2025-10-01",
      endDate: "2025-11-30",
    });
    expect(commReport.totals.totalDuePendingCents).toBe(0);
    expect(commReport.totals.totalForecastCents).toBe(0);
    expect(commReport.totals.totalSettledCents).toBe(4000); // apenas a Pago=1 (R$ 40,00)

    const pendingEntry = commReport.entries.find(
      (e) => e.status === "legacy_pending_reconciliation",
    );
    expect(pendingEntry).toBeDefined();

    // Tentar pagar uma comissão em legacy_pending_reconciliation deve ser BLOQUEADO
    await expect(
      createCommissionPayout({
        actor: tenant.ownerActor,
        organizationSlug: tenant.orgASlug,
        locationSlug: tenant.locASlug,
        input: {
          professionalProfileId: pendingEntry!.professionalProfileId,
          entryIds: [pendingEntry!.id],
          tipIds: [],
        },
      }),
    ).rejects.toThrow();

    // 4c) Estorno operacional de caixa em comanda legada deve ser BLOQUEADO
    const [legacyClosedCmd] = await db
      .select()
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, tenant.orgAId),
          eq(commands.legacyCommandCode, "88000001"),
        ),
      )
      .limit(1);
    await expect(
      refundClosedCommand({
        actor: tenant.ownerActor,
        organizationSlug: tenant.orgASlug,
        locationSlug: tenant.locASlug,
        commandId: legacyClosedCmd!.id,
        input: {
          expectedCommandVersion: legacyClosedCmd!.version,
          reason: "Tentativa indevida em comanda legada",
        },
      }),
    ).rejects.toThrow(/histórico legado/i);

    // 4d) Hook fiscal nunca enfileira comanda legada
    const fiscalHookRes = await db.transaction(async (tx) =>
      enqueueFiscalDocumentsOnCommandCloseTx({
        tx,
        organizationId: tenant.orgAId,
        locationId: tenant.locAId,
        locationTimezone: "America/Cuiaba",
        commandId: legacyClosedCmd!.id,
        actorUserId: tenant.ownerActor.userId,
        closedAt: new Date(),
        closedDateIso: "2025-10-10",
        allPaymentsImmediate: true,
        settledRatioNumerator: 1,
        settledRatioDenominator: 1,
      }),
    );
    expect(fiscalHookRes.enqueuedDocumentIds).toEqual([]);

    // 4e) Finance dashboard exclui professional_consumption (R$ 50 + R$ 35) do salesRevenueCents (apenas clientes: R$ 485)
    const finDash = await getFinanceDashboard({
      actor: tenant.ownerActor,
      organizationSlug: tenant.orgASlug,
      locationSlug: tenant.locASlug,
    });
    expect(finDash.metrics?.salesRevenueCents).toBe(48500);

    // -----------------------------------------------------------------------
    // 5) Promoção controlada de comissões por data de corte (ex.: folha paga até 31/10/2025)
    // -----------------------------------------------------------------------
    const promo = await promoteLegacyCommissionsByCutoff({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      cutoffDateIso: "2025-10-31",
    });
    expect(promo.promotedToSettledCount).toBe(1); // 28/10/2025 -> settled
    expect(promo.promotedToDueCount).toBe(1); // 10/11/2025 -> due
    expect(promo.promotedToDueTotalCents).toBe(4000);
    expect(promo.professionalConsumptionPostCutoffCount).toBe(1); // 12/11/2025 (R$ 35,00)
    expect(promo.professionalConsumptionPostCutoffCents).toBe(3500);
    // Reproduz somente no ensaio isolado o estado importado anterior à classificação.
    const pendingSeed = await db.update(commissionEntries).set({
      status: "legacy_pending_reconciliation", dueCents: 0, forecastCents: 0
    }).where(and(eq(commissionEntries.organizationId,tenant.orgAId),eq(commissionEntries.locationId,tenant.locAId),
      eq(commissionEntries.isLegacyImport,true),eq(commissionEntries.legacyPaidFlag,false))).returning();
    expect(pendingSeed).toHaveLength(2);
    const c = new Client({connectionString: TEST_DATABASE_URL});
    await c.connect();
    try {
      const scope = {organizationId:tenant.orgAId,locationId:tenant.locAId,organizationSlug:tenant.orgASlug,
        locationSlug:tenant.locASlug,dueFrom:"2025-11-01",dueThrough:"2025-11-30",targetFingerprint:"synthetic"};
      const beforePayments = await db.select().from(commandPayments);
      const beforeLedger = await db.select().from(ledgerEntries);
      const beforeReceivables = await db.select().from(receivables);
      const beforePayouts = await db.select().from(commissionPayouts);
      const beforeFiscal = await db.select().from(fiscalDocuments);
      const beforeFuture = await previewLegacyCutoff(c,{...scope,dueThrough:"2025-10-31"}).catch(()=>null);
      expect(beforeFuture).toBeNull(); // recorte inválido não consulta/grava
      const preview = await previewLegacyCutoff(c,scope);
      expect(preview).toMatchObject({historical:{count:1},current:{count:1,cents:4000},blocked:{count:0},sourcePaidConflict:{count:0}});
      const approval={digest:preview.digest,confirmation:"CLASSIFICAR_COMISSOES_LEGADAS" as const,declarationRef:"synthetic-owner-declaration",
        backupSha256:"a".repeat(64),backupRef:"synthetic-backup",backupVerifiedAt:new Date().toISOString()};
      await expect(applyLegacyCutoff(c,scope,{...approval,digest:"b".repeat(64)})).rejects.toThrow(/divergiram/);
      await expect(previewLegacyCutoff(c,{...scope,locationId:crypto.randomUUID()})).rejects.toThrow(/divergentes/);
      expect(await applyLegacyCutoff(c,scope,approval)).toMatchObject({status:"applied"});
      expect(await applyLegacyCutoff(c,scope,approval)).toMatchObject({status:"already_applied"});
      const after=await db.select().from(commissionEntries).where(eq(commissionEntries.organizationId,tenant.orgAId));
      const historical=after.find(e=>e.legacyPaidFlag===false && e.status==="settled");
      const current=after.find(e=>e.legacyPaidFlag===false && e.status==="due");
      expect(historical?.reason).toContain(DECLARED_SETTLED_REASON);
      expect(current?.reason).toContain(DECLARED_DUE_REASON);
      expect(current?.dueCents).toBe(4000);
      const classified=await getCommissionsReport({actor:tenant.ownerActor,organizationSlug:tenant.orgASlug,locationSlug:tenant.locASlug,startDate:"2025-10-01",endDate:"2025-11-30"});
      expect(classified.totals.totalDuePendingCents).toBe(4000);
      expect(classified.totals.legacyPendingCount).toBe(0);
      expect(classified.entries.find(e=>e.id===historical?.id)?.legacyDeclaredPaid).toBe(true);
      const held=classified.entries.find(e=>e.id===current?.id)!;
      expect(held.legacyHeldForDeduction).toBe(true);
      await expect(createCommissionPayout({actor:tenant.ownerActor,organizationSlug:tenant.orgASlug,locationSlug:tenant.locASlug,
        input:{professionalProfileId:held.professionalProfileId,entryIds:[held.id],tipIds:[],
          expectedEntries:[{id:held.id,amountCents:held.dueCents,version:held.payoutVersion}],expectedTips:[]}})).rejects.toThrow(/consumo interno/);

      expect(after.map(e=>e.payoutId).every(e=>e===null)).toBe(true);
      expect(await db.select().from(commandPayments)).toEqual(beforePayments);
      expect(await db.select().from(ledgerEntries)).toEqual(beforeLedger);
      expect(await db.select().from(receivables)).toEqual(beforeReceivables);
      expect(await db.select().from(commissionPayouts)).toEqual(beforePayouts);
      expect(await db.select().from(fiscalDocuments)).toEqual(beforeFiscal);
      expect(await db.select().from(auditEvents).where(eq(auditEvents.action,"commission.legacy_cutoff_classified"))).toHaveLength(2);
      expect(await db.select().from(auditEvents).where(eq(auditEvents.action,"commission.legacy_cutoff_batch"))).toHaveLength(1);
    } finally {await c.end();}


    // -----------------------------------------------------------------------
    // 6) Idempotência, convivência pós-virada e Rollback cirúrgico
    // -----------------------------------------------------------------------
    const retry05B = await executeApplyHistory05B({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      plan: plan05B,
    });
    expect(retry05B.deduplicated).toBe(true);

    // Cria uma comanda nativa pós-virada: deve receber commandNumber = 8 (zero colisão!)
    const nativeCmd = await openCommand({
      actor: tenant.ownerActor,
      organizationSlug: tenant.orgASlug,
      locationSlug: tenant.locASlug,
      input: {
        customerProfileId: tenant.activeCustomerId,
        originType: "walk_in",
      },
    });
    expect(nativeCmd.command.commandNumber).toBe(8);

    // Rollback cirúrgico do lote 05B: remove 100% do histórico 05B mas preserva comanda nativa #8 e orgB!
    const rbRes = await executeRollback05B({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      batchId: res05B.batchId,
      reason: "Teste de rollback cirúrgico 05B",
    });

    expect(rbRes.status).toBe("rolled_back");
    expect(rbRes.deleted.commands).toBe(7);
    expect(rbRes.deleted.commandItems).toBe(6);
    expect(rbRes.deleted.commandPayments).toBe(7);
    expect(rbRes.deleted.commissionEntries).toBe(3);
    expect(rbRes.deleted.legacyFiscalDocuments).toBe(2);
    expect(rbRes.preservedInUse.commands).toBe(0);

    // Comanda nativa #8 continua intacta!
    const remainingCmds = await db
      .select()
      .from(commands)
      .where(eq(commands.organizationId, tenant.orgAId));
    expect(remainingCmds).toHaveLength(1);
    expect(remainingCmds[0]?.id).toBe(nativeCmd.command.id);
    expect(remainingCmds[0]?.commandNumber).toBe(8);

    // Org B permanece 100% intocada
    const [orgBCusts] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(customerProfiles)
      .where(eq(customerProfiles.organizationId, tenant.orgBId));
    expect(orgBCusts?.cnt).toBe(1);

    // Reaplicação após rollback deve funcionar perfeitamente e receber faixa #9..#15!
    const reapply05B = await executeApplyHistory05B({
      db,
      organizationId: tenant.orgAId,
      locationId: tenant.locAId,
      plan: plan05B,
    });
    expect(reapply05B.deduplicated).toBe(false);
    expect(reapply05B.created.commands).toBe(7);
    expect(reapply05B.commandNumberRange).toEqual({ first: 9, last: 15 });

    const [counter] = await db
      .select()
      .from(locationCommandCounters)
      .where(
        and(
          eq(locationCommandCounters.organizationId, tenant.orgAId),
          eq(locationCommandCounters.locationId, tenant.locAId),
        ),
      );
    expect(counter?.lastNumber).toBe(15);

    // Verifica contagem final de lotes e tabelas R2 preservadas
    const [batchesCnt] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(legacyMigrationBatches)
      .where(eq(legacyMigrationBatches.organizationId, tenant.orgAId));
    expect(batchesCnt?.cnt).toBe(3); // R2 + 05B rolled_back + 05B reapplied

    const [prodsCnt] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(products)
      .where(eq(products.organizationId, tenant.orgAId));
    expect(prodsCnt?.cnt).toBe(2);

    const [fiscLegCnt] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(legacyFiscalDocuments)
      .where(eq(legacyFiscalDocuments.organizationId, tenant.orgAId));
    expect(fiscLegCnt?.cnt).toBe(2);

    // Garante que CLI local recusa banco remoto/produção
    await expect(
      runMigration05BCli(
        [
          "--mode",
          "dry-run-05b",
          "--org",
          tenant.orgASlug,
          "--location",
          tenant.locASlug,
          "--comandas-dir",
          fx.comandasRoot,
          "--database-url",
          "postgresql://user:pass@ep-prod-neon.us-east-2.aws.neon.tech/neondb?sslmode=require",
        ],
        {},
      ),
    ).rejects.toThrow();

    // Verifica que itens/pagamentos foram recriados corretamente
    const [itemsAfter] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commandItems)
      .where(eq(commandItems.organizationId, tenant.orgAId));
    const [paysAfter] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commandPayments)
      .where(eq(commandPayments.organizationId, tenant.orgAId));
    const [commsAfter] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commissionEntries)
      .where(eq(commissionEntries.organizationId, tenant.orgAId));
    expect(itemsAfter?.cnt).toBe(6);
    expect(paysAfter?.cnt).toBe(7);
    expect(commsAfter?.cnt).toBe(3);
  });
});
