import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  account,
  auditEvents,
  cashSessions,
  commandPayments,
  commands,
  commissionEntries,
  commissionPayouts,
  commissionRules,
  customerCommunicationConsents,
  customerProfiles,
  fiscalDocuments,
  invitations,
  ledgerEntries,
  legacyEntityMappings,
  legacyMigrationBatches,
  legacyStagingRecords,
  locations,
  memberships,
  organizations,
  persons,
  professionalProfiles,
  professionalServices,
  professionalWeeklySchedules,
  receivables,
  roleAssignments,
  services,
  staffMembers,
  user,
} from "@/db/schema";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { evaluateProfessionalDayAvailability } from "@/modules/availability/service";
import { listEnabledProfessionalsForService } from "@/modules/services/service";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";
import {
  resetAndMigrateTestDatabase,
  TEST_DATABASE_URL,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { runMigration05ACli } from "./cli-runner";
import { REASON_CODES } from "./constants";
import { loadSourceBuffer } from "./reader";
import {
  applyMigration05A,
  applyStagedBatch05A,
  listMigrationBatches,
  previewMigration05A,
  promoteProvisionalMapping,
  resolveStagingConflict,
  rollbackMigrationBatch,
  stageMigration05A,
} from "./service";
import {
  buildSyntheticXlsxBuffer,
  makeSyntheticValidCpf,
} from "./test-xlsx-builder";

const execFileAsync = promisify(execFile);

type TestTenantFixture = {
  orgAId: string;
  locAId: string;
  orgBId: string;
  locBId: string;
  ownerA: AuthenticatedActor;
  gestorA: AuthenticatedActor;
  recepA: AuthenticatedActor;
  profA: AuthenticatedActor;
  ownerB: AuthenticatedActor;
};

async function seedTenantsAndActors(): Promise<TestTenantFixture> {
  const db = getDb();
  const pwHash = await hashPassword("SenhaTeste#2026");
  const now = new Date();

  const createUser = async (
    name: string,
    email: string,
  ): Promise<AuthenticatedActor> => {
    const id = crypto.randomUUID();
    await db.insert(user).values({
      id,
      name,
      email,
      emailVerified: true,
      accountStatus: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(account).values({
      id: crypto.randomUUID(),
      accountId: id,
      providerId: "credential",
      userId: id,
      password: pwHash,
      createdAt: now,
      updatedAt: now,
    });
    return {
      userId: id,
      email,
      name,
      sessionId: crypto.randomUUID(),
      accountStatus: "active",
      sessionExpiresAt: new Date(Date.now() + 3_600_000),
    };
  };

  const [orgA] = await db
    .insert(organizations)
    .values({ slug: "escovato-ensaio", name: "Escovato Ensaio", status: "active" })
    .returning();
  const [locA] = await db
    .insert(locations)
    .values({
      organizationId: orgA!.id,
      slug: "matriz",
      name: "Unidade Matriz",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();

  const [orgB] = await db
    .insert(organizations)
    .values({ slug: "salao-vizinho", name: "Salão Vizinho", status: "active" })
    .returning();
  const [locB] = await db
    .insert(locations)
    .values({
      organizationId: orgB!.id,
      slug: "centro",
      name: "Unidade Centro",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();

  const grant = async (
    userId: string,
    orgId: string,
    locId: string | null,
    roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional",
  ) => {
    const [m] = await db
      .insert(memberships)
      .values({
        userId,
        organizationId: orgId,
        locationId: locId,
        scopeType: locId ? "location" : "organization",
        status: "active",
      })
      .returning();
    await db.insert(roleAssignments).values({
      organizationId: orgId,
      locationId: locId,
      membershipId: m!.id,
      roleCode,
      status: "active",
    });
  };

  const ownerA = await createUser("Dona Ensaio", "owner.a@exemplo.test");
  const gestorA = await createUser("Gestor Ensaio", "gestor.a@exemplo.test");
  const recepA = await createUser("Recep Ensaio", "recep.a@exemplo.test");
  const profA = await createUser("Prof Ensaio", "prof.a@exemplo.test");
  const ownerB = await createUser("Dono Vizinho", "owner.b@exemplo.test");

  await grant(ownerA.userId, orgA!.id, null, "proprietario");
  await grant(ownerA.userId, orgA!.id, locA!.id, "proprietario");
  await grant(gestorA.userId, orgA!.id, locA!.id, "gestor");
  await grant(recepA.userId, orgA!.id, locA!.id, "recepcionista");
  await grant(profA.userId, orgA!.id, locA!.id, "profissional");

  await grant(ownerB.userId, orgB!.id, null, "proprietario");
  await grant(ownerB.userId, orgB!.id, locB!.id, "proprietario");

  return {
    orgAId: orgA!.id,
    locAId: locA!.id,
    orgBId: orgB!.id,
    locBId: locB!.id,
    ownerA,
    gestorA,
    recepA,
    profA,
    ownerB,
  };
}

function buildCoreSyntheticSources() {
  const cpfActive = makeSyntheticValidCpf("012345678");
  const cpfSharedCustProf = makeSyntheticValidCpf("023456789");
  const cpfRemovedConflict = makeSyntheticValidCpf("034567891");

  const customersActive = loadSourceBuffer({
    dataset: "customers_active",
    filename: "clientes_ativos.xlsx",
    buffer: buildSyntheticXlsxBuffer({
      headers: [
        "Codigo",
        "Nome Completo",
        "DDI",
        "Celular",
        "CPF",
        "E-mail",
        "Cadastro",
        "Pontos",
        "Obs",
        "Login",
        "Senha",
      ],
      rows: [
        [
          "1001",
          "Alice Sintética Um",
          "55",
          "(65) 99000-1001",
          cpfActive,
          "alice@exemplo.test",
          "10/10/2025 10:00",
          "50",
          "Nota privada ABC-111",
          "alice_old",
          "segredo123",
        ],
        // Tupla repetida com IDs distintos -> ambos preservados separadamente
        [
          "1002",
          "Bruna Dupla Sintética",
          "55",
          "(65) 99000-1002",
          "",
          "",
          "11/10/2025 11:00",
          "",
          "",
          "",
          "",
        ],
        [
          "1003",
          "Bruna Dupla Sintética",
          "55",
          "(65) 99000-1002",
          "",
          "",
          "11/10/2025 11:00",
          "",
          "",
          "",
          "",
        ],
        // Cliente que também é profissional (mesmo CPF válido)
        [
          "1004",
          "Camila Cliente E Prof",
          "55",
          "(65) 99000-1004",
          cpfSharedCustProf,
          "camila@exemplo.test",
          "12/10/2025 12:00",
          "",
          "",
          "",
          "",
        ],
        // Cliente com telefone curto (9 dígitos) -> retido em staging!
        [
          "1005",
          "Diana Telefone Curto",
          "55",
          "990001005",
          "",
          "",
          "13/10/2025 13:00",
          "",
          "",
          "",
          "",
        ],
        // Cliente com CPF inválido -> retido em staging!
        [
          "1006",
          "Elisa Cpf Invalido",
          "55",
          "(65) 99000-1006",
          "123.456.789-00",
          "",
          "14/10/2025 14:00",
          "",
          "",
          "",
          "",
        ],
        // Cliente ativa cujo CPF aparecerá em removido (conflito)
        [
          "1007",
          "Fabiola Ativa",
          "55",
          "(65) 99000-1007",
          cpfRemovedConflict,
          "",
          "15/10/2025 15:00",
          "",
          "",
          "",
          "",
        ],
      ],
    }),
  });

  const customersRemoved = loadSourceBuffer({
    dataset: "customers_removed",
    filename: "clientes_removidos.json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          Pes_Codigo: "2001",
          Nome: "Giovana Removida Pura",
          DDI: "55",
          Celular: "(65) 99000-2001",
          CPF: "",
          Email: "",
        },
        // Conflito de CPF com cliente ativa 1007 -> retido para revisão manual!
        {
          Pes_Codigo: "2002",
          Nome: "Fabiola Removida Conflito",
          DDI: "55",
          Celular: "(65) 99000-2002",
          CPF: cpfRemovedConflict,
          Email: "",
        },
      ]),
      "utf8",
    ),
  });

  const professionalsActive = loadSourceBuffer({
    dataset: "professionals_active",
    filename: "profissionais_ativos.json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          Pes_Codigo: "3001",
          Nome: "Patrícia Gestora Legado",
          Apelido: "Paty",
          Celular: "(65) 99000-3001",
          Email: "paty@exemplo.test",
          Gestor: "Sim",
          Disp: "",
        },
        // Mesma pessoa da cliente 1004 por CPF válido -> reutiliza personId!
        {
          Pes_Codigo: "3002",
          Nome: "Camila Cliente E Prof",
          Apelido: "Cami",
          Celular: "(65) 99000-1004",
          CPF: cpfSharedCustProf,
          Email: "camila@exemplo.test",
          Gestor: "Não",
          Disp: "",
        },
        // Mesmo telefone que cliente 1001 sem CPF -> revisão manual!
        {
          Pes_Codigo: "3003",
          Nome: "Lívia Candidata Telefone",
          Apelido: "Lívia",
          Celular: "(65) 99000-1001",
          Email: "",
          Gestor: "Não",
          Disp: "",
        },
      ]),
      "utf8",
    ),
  });

  const professionalsRemoved = loadSourceBuffer({
    dataset: "professionals_removed",
    filename: "profissionais_removidos.json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          Pes_Codigo: "3101",
          Nome: "Ex Profissional Histórico",
          Apelido: "ExHist",
          Celular: "(65) 99000-3101",
          Email: "",
          Gestor: "Não",
          Disp: "",
        },
      ]),
      "utf8",
    ),
  });

  const servicesSource = loadSourceBuffer({
    dataset: "services",
    filename: "servicos.json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          Ser_Codigo: "4001",
          Descricao: "Escova Modelada 05A",
          Valor: "90,00",
          Tempo: "45",
          Comissao: "60",
          TCa_Descricao: "",
          Disponivel: "",
          Ser_Dis_Apresentacao: "1",
        },
        {
          Ser_Codigo: "4002",
          Descricao: "Escova Especial 100%",
          Valor: "180,00",
          Tempo: "90",
          Comissao: "100",
          TCa_Descricao: "",
          Disponivel: "",
          Ser_Dis_Apresentacao: "0",
        },
        {
          Ser_Codigo: "4003",
          Descricao: "Diagnóstico Capilar Sem Comissão",
          Valor: "0,00",
          Tempo: "20",
          Comissao: "",
          TCa_Descricao: "",
          Disponivel: "",
          Ser_Dis_Apresentacao: "0",
        },
      ]),
      "utf8",
    ),
  });

  const packagesCatalog = loadSourceBuffer({
    dataset: "packages_catalog",
    filename: "pacotes.json",
    buffer: Buffer.from(
      JSON.stringify([
        { Codigo: "5001", Descricao: "Pacote 5 Escovas", Valor: "400,00" },
      ]),
      "utf8",
    ),
  });

  const combosCatalog = loadSourceBuffer({
    dataset: "combos_catalog",
    filename: "combos.json",
    buffer: Buffer.from(
      JSON.stringify([
        { CBo_Codigo: "6001", Descricao: "Combo Escova + Hidratação", Valor: "190,00", Duracao: "90" },
      ]),
      "utf8",
    ),
  });

  const packageSales = loadSourceBuffer({
    dataset: "package_sales",
    filename: "vendas_pacotes.json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          PPa_Codigo: "7001",
          Pes_Codigo: "1001",
          Pac_Codigo: "5001",
          Sessoes: "5",
          Usadas: "3",
          Restantes: "2",
          Credito: "160,00",
          ValorVenda: "400,00",
          Validade: "19/10/2163",
        },
      ]),
      "utf8",
    ),
  });

  return {
    sources: {
      customers_active: { primary: customersActive },
      customers_removed: { primary: customersRemoved },
      professionals_active: { primary: professionalsActive },
      professionals_removed: { primary: professionalsRemoved },
      services: { primary: servicesSource },
      packages_catalog: { primary: packagesCatalog },
      combos_catalog: { primary: combosCatalog },
      package_sales: { primary: packageSales },
    },
    sensitiveStrings: [
      "Alice Sintética Um",
      "Bruna Dupla Sintética",
      "Patrícia Gestora Legado",
      "alice@exemplo.test",
      "paty@exemplo.test",
      cpfActive,
      cpfSharedCustProf,
      cpfRemovedConflict,
      "ABC-111",
      "segredo123",
    ],
  };
}

describe("05A — Integração PostgreSQL descartável (dry-run, apply, idempotência, concorrência, rollback, RBAC, CLI)", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase(TEST_DATABASE_URL);
  });

  beforeEach(async () => {
    await truncateOperationalTables(TEST_DATABASE_URL);
  });

  afterAll(async () => {
    await closeDb();
  });

  it("dry-run padrão não grava nada em banco; apply respeita todas as invariantes 05A.2–05A.4 e não libera agenda/roles/financeiro", async () => {
    const fx = await seedTenantsAndActors();
    const { sources, sensitiveStrings } = buildCoreSyntheticSources();
    const db = getDb();

    // 1) Dry-run via serviço (ZERO escrita operacional nem de lotes)
    const preview = await previewMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources,
    });
    expect(preview.totalRowsAllDatasets).toBe(19);
    expect(await db.select().from(persons)).toHaveLength(0);
    expect(await db.select().from(services)).toHaveLength(0);
    expect(await db.select().from(legacyMigrationBatches)).toHaveLength(0);

    const usersBefore = await db.select().from(user);
    const membershipsBefore = await db.select().from(memberships);
    const invitationsBefore = await db.select().from(invitations);

    // 2) Apply transacional
    const applied = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources,
    });

    expect(applied.alreadyApplied).toBe(false);
    // Clientes: 5 ativos válidos (1001, 1002, 1003 separados, 1004, 1007) + 1 removido válido (2001) = 6 criados
    // (1005 tel curto e 1006 CPF inválido = 2 skippedInvalid; 2002 conflito CPF removido = skippedReview)
    expect(applied.executionCounts.customersCreated).toBe(6);
    // Profissionais: 3001 (ativo) + 3101 (removido) = 2 pessoas novas; 3002 reutilizou person de 1004 = 1 linked; 3003 conflito telefone = skippedReview
    expect(applied.executionCounts.professionalsCreated).toBe(2);
    expect(applied.executionCounts.professionalsLinked).toBe(1);
    expect(applied.executionCounts.servicesCreated).toBe(3);
    expect(applied.executionCounts.commissionRulesCreated).toBe(0);
    expect(applied.executionCounts.stagedPreviewOnly).toBe(3); // 1 pacote + 1 combo + 1 venda

    // Invariante 1: ZERO contas de login, memberships, roles ou convites criados (mesmo com Gestor=Sim!)
    expect(await db.select().from(user)).toHaveLength(usersBefore.length);
    expect(await db.select().from(memberships)).toHaveLength(membershipsBefore.length);
    expect(await db.select().from(invitations)).toHaveLength(invitationsBefore.length);

    // Invariante 2: ZERO consentimentos de marketing automáticos
    expect(await db.select().from(customerCommunicationConsents)).toHaveLength(0);

    // Invariante 3: Tupla repetida com IDs distintos (1002 e 1003) preservada como 2 pessoas distintas!
    const allCustomers = await db
      .select({
        id: customerProfiles.id,
        status: customerProfiles.status,
        legacyExternalId: customerProfiles.legacyExternalId,
        personId: customerProfiles.personId,
      })
      .from(customerProfiles)
      .where(eq(customerProfiles.organizationId, fx.orgAId));
    expect(allCustomers).toHaveLength(6);
    const c1002 = allCustomers.find((c) => c.legacyExternalId === "1002");
    const c1003 = allCustomers.find((c) => c.legacyExternalId === "1003");
    expect(c1002).toBeDefined();
    expect(c1003).toBeDefined();
    expect(c1002!.personId).not.toBe(c1003!.personId);

    // Removido 2001 preservado como inativo
    const c2001 = allCustomers.find((c) => c.legacyExternalId === "2001");
    expect(c2001?.status).toBe("inactive");

    // Invariante 4: Profissional 3002 reutilizou o MESMO personId do cliente 1004 (match por CPF válido)
    const c1004 = allCustomers.find((c) => c.legacyExternalId === "1004")!;
    const [mapProf3002] = await db
      .select()
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, fx.orgAId),
          eq(legacyEntityMappings.entityType, "professional_profile"),
          eq(legacyEntityMappings.legacyId, "3002"),
        ),
      );
    const [prof3002] = await db
      .select()
      .from(professionalProfiles)
      .where(eq(professionalProfiles.id, mapProf3002!.targetEntityId!));
    expect(prof3002!.personId).toBe(c1004.personId);
    expect(prof3002!.acceptsBookings).toBe(false);

    // Todos profissionais com acceptsBookings=false, ZERO professional_services e ZERO grade semanal
    const allProfs = await db
      .select()
      .from(professionalProfiles)
      .where(eq(professionalProfiles.organizationId, fx.orgAId));
    expect(allProfs).toHaveLength(3);
    expect(allProfs.every((p) => p.acceptsBookings === false)).toBe(true);
    expect(allProfs.filter((p) => p.status === "inactive")).toHaveLength(1);
    expect(await db.select().from(professionalServices)).toHaveLength(0);
    expect(await db.select().from(professionalWeeklySchedules)).toHaveLength(0);

    // Todos serviços com bookable=false, categoryId=null, suggestedReturnDays=null
    const allSvcs = await db
      .select()
      .from(services)
      .where(eq(services.organizationId, fx.orgAId));
    expect(allSvcs).toHaveLength(3);
    expect(
      allSvcs.every(
        (s) =>
          s.bookable === false &&
          s.categoryId === null &&
          s.suggestedReturnDays === null,
      ),
    ).toBe(true);

    // Invariante 5: Agenda/Disponibilidade NÃO libera nenhum profissional nem serviço importado
    const eligible = await listEligibleProfessionalsForLocation({
      organizationId: fx.orgAId,
      locationId: fx.locAId,
    });
    expect(eligible).toHaveLength(0);

    const enabledForSvc = await listEnabledProfessionalsForService({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      serviceId: allSvcs[0]!.id,
    });
    expect(enabledForSvc).toHaveLength(0);

    const dayAvail = await evaluateProfessionalDayAvailability({
      organizationId: fx.orgAId,
      locationId: fx.locAId,
      timeZone: "America/Cuiaba",
      professionalProfileId: allProfs[0]!.id,
      dateIso: "2027-01-04",
      serviceId: allSvcs[0]!.id,
    });
    expect(dayAvail.available).toBe(false);
    expect(dayAvail.availableStartMinutes).toHaveLength(0);

    // Invariante 6: ZERO movimentos financeiros, comissões retroativas, caixa, recebíveis ou fiscais!
    expect(await db.select().from(commands)).toHaveLength(0);
    expect(await db.select().from(commandPayments)).toHaveLength(0);
    expect(await db.select().from(receivables)).toHaveLength(0);
    expect(await db.select().from(ledgerEntries)).toHaveLength(0);
    expect(await db.select().from(cashSessions)).toHaveLength(0);
    expect(await db.select().from(commissionEntries)).toHaveLength(0);
    expect(await db.select().from(commissionPayouts)).toHaveLength(0);
    expect(await db.select().from(commissionRules)).toHaveLength(0);
    expect(await db.select().from(fiscalDocuments)).toHaveLength(0);

    // Invariante 7: Pacotes/Combos/Vendas preservados em legacy_entity_mappings com targetEntityId=null
    const pkgMaps = await db
      .select()
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, fx.orgAId),
          eq(legacyEntityMappings.entityType, "package_sale"),
        ),
      );
    expect(pkgMaps).toHaveLength(1);
    expect(pkgMaps[0]!.legacyId).toBe("7001");
    expect(pkgMaps[0]!.targetEntityId).toBeNull();
    expect(pkgMaps[0]!.legacyMetadata).toMatchObject({
      remainingSessions: 2,
      originalCreditCents: 16_000,
      reportedSaleValueCents: 40_000,
      expiryAnomalous: true,
    });

    // Invariante 8: Auditoria registrada SEM PII!
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, fx.orgAId));
    expect(audits.some((a) => a.action === "migration.batch_applied")).toBe(true);
    const auditBlob = JSON.stringify(audits);
    for (const secret of sensitiveStrings) {
      expect(auditBlob).not.toContain(secret);
    }
  });

  it("cria regras service_default somente com política confirmada, mantendo 100% inativa e pulando comissão vazia", async () => {
    const fx = await seedTenantsAndActors();
    const { sources } = buildCoreSyntheticSources();
    const db = getDb();

    const applied = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources: { services: sources.services },
      options: {
        confirmedCommissionPolicy: {
          createServiceDefaultRules: true,
          effectiveFrom: "2027-01-04",
        },
      },
    });

    expect(applied.executionCounts.servicesCreated).toBe(3);
    // 4001 (60% -> active), 4002 (100% -> inactive pendente revisão), 4003 (vazia -> NÃO criada!)
    expect(applied.executionCounts.commissionRulesCreated).toBe(2);

    const rules = await db
      .select()
      .from(commissionRules)
      .where(eq(commissionRules.organizationId, fx.orgAId));
    expect(rules).toHaveLength(2);
    const rule60 = rules.find((r) => r.rateBps === 6000);
    const rule100 = rules.find((r) => r.rateBps === 10000);
    expect(rule60?.status).toBe("active");
    expect(rule100?.status).toBe("inactive");
    expect(await db.select().from(commissionEntries)).toHaveLength(0);
  });

  it("garante idempotência em dupla execução, concorrência (advisory lock), delta seguro e bloqueio de reexportação sem ID", async () => {
    const fx = await seedTenantsAndActors();
    const { sources } = buildCoreSyntheticSources();
    const db = getDb();

    // 1) Concorrência simultânea: 2 chamadas concorrentes com mesmo lote
    const [r1, r2] = await Promise.all([
      applyMigration05A({
        actor: fx.ownerA,
        organizationSlug: "escovato-ensaio",
        locationSlug: "matriz",
        sources,
      }),
      applyMigration05A({
        actor: fx.ownerA,
        organizationSlug: "escovato-ensaio",
        locationSlug: "matriz",
        sources,
      }),
    ]);

    expect([r1.alreadyApplied, r2.alreadyApplied].sort()).toEqual([false, true]);
    expect(r1.batchId).toBe(r2.batchId);
    expect(
      await db
        .select()
        .from(customerProfiles)
        .where(eq(customerProfiles.organizationId, fx.orgAId)),
    ).toHaveLength(6);

    // 2) Terceira execução idêntica continua idempotente
    const r3 = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources,
    });
    expect(r3.alreadyApplied).toBe(true);
    expect(r3.executionCounts.customersCreated).toBe(0);

    // 3) Delta de preço em serviço 4001: sem approveUpdates não sobrescreve; com approveUpdates atualiza
    const deltaServices = loadSourceBuffer({
      dataset: "services",
      filename: "servicos_delta.json",
      buffer: Buffer.from(
        JSON.stringify([
          {
            Ser_Codigo: "4001",
            Descricao: "Escova Modelada 05A",
            Valor: "105,00",
            Tempo: "45",
            Comissao: "60",
          },
        ]),
        "utf8",
      ),
    });

    const deltaNoApprove = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources: { services: { primary: deltaServices } },
      options: { approveUpdates: false },
    });
    expect(deltaNoApprove.report.totalsByClassification.proposed_update).toBe(1);
    expect(deltaNoApprove.executionCounts.servicesUpdated).toBe(0);

    const [svcBeforeUpdate] = await db
      .select()
      .from(services)
      .where(
        and(
          eq(services.organizationId, fx.orgAId),
          eq(services.name, "Escova Modelada 05A"),
        ),
      );
    expect(svcBeforeUpdate!.priceCents).toBe(9000);

    const deltaApproved = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources: {
        services: {
          primary: loadSourceBuffer({
            dataset: "services",
            filename: "servicos_delta_v2.json",
            buffer: Buffer.from(
              JSON.stringify([
                {
                  Ser_Codigo: "4001",
                  Descricao: "Escova Modelada 05A",
                  Valor: "110,00",
                  Tempo: "45",
                  Comissao: "60",
                },
              ]),
              "utf8",
            ),
          }),
        },
      },
      options: { approveUpdates: true },
    });
    expect(deltaApproved.executionCounts.servicesUpdated).toBe(1);
    const [svcAfterUpdate] = await db
      .select()
      .from(services)
      .where(eq(services.id, svcBeforeUpdate!.id));
    expect(svcAfterUpdate!.priceCents).toBe(11000);

    // 4) Reexportação posterior SEM ID exige revisão (nunca dedup por nome!)
    const noIdPreview = await previewMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources: {
        services: {
          primary: loadSourceBuffer({
            dataset: "services",
            filename: "servicos_sem_id.json",
            buffer: Buffer.from(
              JSON.stringify([
                {
                  Descricao: "Escova Modelada 05A",
                  Valor: "120,00",
                  Tempo: "45",
                },
              ]),
              "utf8",
            ),
          }),
        },
      },
    });
    expect(noIdPreview.totalsByClassification.conflict_requires_review).toBe(1);
    expect(
      noIdPreview.reasonCodeHistogram[
        REASON_CODES.EXPORT_WITHOUT_ID_REQUIRES_REVIEW
      ],
    ).toBe(1);
  });

  it("falha parcial faz rollback atômico completo e retry subsequente conclui sem duplicar", async () => {
    const fx = await seedTenantsAndActors();
    const { sources } = buildCoreSyntheticSources();
    const db = getDb();

    await expect(
      applyMigration05A({
        actor: fx.ownerA,
        organizationSlug: "escovato-ensaio",
        locationSlug: "matriz",
        sources,
        options: { _testInjectFailureAfterDataset: "professionals_removed" },
      }),
    ).rejects.toThrow(/Falha simulada/);

    // Atomicidade: ZERO sobras no banco após falha no meio do lote
    expect(await db.select().from(persons)).toHaveLength(0);
    expect(await db.select().from(customerProfiles)).toHaveLength(0);
    expect(await db.select().from(staffMembers)).toHaveLength(0);
    expect(await db.select().from(professionalProfiles)).toHaveLength(0);
    expect(await db.select().from(legacyMigrationBatches)).toHaveLength(0);
    expect(await db.select().from(legacyEntityMappings)).toHaveLength(0);

    // Retry idêntico funciona integralmente
    const retry = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources,
    });
    expect(retry.alreadyApplied).toBe(false);
    expect(retry.executionCounts.customersCreated).toBe(6);
    expect(retry.executionCounts.servicesCreated).toBe(3);
  });

  it("suporta staging com resolução manual de conflito e promoção controlada de ID provisório para ID oficial", async () => {
    const fx = await seedTenantsAndActors();
    const db = getDb();
    const cpfOverlap = makeSyntheticValidCpf("044556677");

    // Cria cliente pré-existente na organização
    const [existingPerson] = await db
      .insert(persons)
      .values({
        organizationId: fx.orgAId,
        fullName: "Cliente Pré-Existente",
        fullNameNormalized: "cliente pre-existente",
        phoneRaw: "(65) 99000-4444",
        phoneE164: "+5565990004444",
        cpf: cpfOverlap,
        status: "active",
      })
      .returning();
    const [existingCustomer] = await db
      .insert(customerProfiles)
      .values({
        organizationId: fx.orgAId,
        personId: existingPerson!.id,
        originLocationId: fx.locAId,
        status: "active",
      })
      .returning();

    // Staging: 1 conflito de CPF com cliente pré-existente + 1 cliente novo SEM ID (provisional_row)
    const staged = await stageMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources: {
        customers_active: {
          primary: loadSourceBuffer({
            dataset: "customers_active",
            filename: "stage_clientes.json",
            buffer: Buffer.from(
              JSON.stringify([
                {
                  Codigo: "9001",
                  Nome: "Cliente Pré-Existente Legado",
                  Celular: "(65) 99000-4444",
                  CPF: cpfOverlap,
                },
                {
                  Codigo: "",
                  Nome: "Cliente Sem Id Inicial",
                  Celular: "(65) 99000-4455",
                  CPF: "",
                },
              ]),
              "utf8",
            ),
          }),
        },
      },
    });

    // Zero writes operacionais durante stage
    expect(await db.select().from(customerProfiles)).toHaveLength(1);

    const stagedRows = await db
      .select()
      .from(legacyStagingRecords)
      .where(eq(legacyStagingRecords.batchId, staged.batchId));
    const conflictRow = stagedRows.find((r) => r.legacyId === "9001")!;
    expect(conflictRow.classification).toBe("conflict_requires_review");

    // Resolução manual: vincula ID legado 9001 ao cliente pré-existente como alias
    await resolveStagingConflict({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      stagingRecordId: conflictRow.id,
      decision: "link_to_existing",
      targetEntityId: existingCustomer!.id,
      notes: "Confirmado pela gestão pelo CPF validado.",
    });

    const applied = await applyStagedBatch05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      batchId: staged.batchId,
    });

    expect(applied.executionCounts.customersLinked).toBe(1);
    expect(applied.executionCounts.customersCreated).toBe(1);
    expect(await db.select().from(customerProfiles)).toHaveLength(2);

    // Verifica alias vinculado preservado
    const [aliasMap] = await db
      .select()
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, fx.orgAId),
          eq(legacyEntityMappings.entityType, "customer_profile"),
          eq(legacyEntityMappings.legacyId, "9001"),
        ),
      );
    expect(aliasMap?.resolutionStatus).toBe("linked_alias");
    expect(aliasMap?.createdTargetInBatch).toBe(false);
    expect(aliasMap?.targetEntityId).toBe(existingCustomer!.id);

    // Promoção controlada do mapeamento provisório -> ID oficial 9002
    const [provMap] = await db
      .select()
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, fx.orgAId),
          eq(legacyEntityMappings.entityType, "customer_profile"),
          eq(legacyEntityMappings.idKind, "provisional_row"),
        ),
      );
    expect(provMap).toBeDefined();

    const promoted = await promoteProvisionalMapping({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      provisionalMappingId: provMap!.id,
      verifiedOfficialLegacyId: "9002",
      sourceIdField: "Codigo",
    });
    expect(promoted.officialLegacyId).toBe("9002");

    const [updatedCustomer] = await db
      .select()
      .from(customerProfiles)
      .where(eq(customerProfiles.id, provMap!.targetEntityId!));
    expect(updatedCustomer!.legacyExternalId).toBe("9002");
  });

  it("rollback cirúrgico remove apenas entidades não usadas criadas pelo lote, preservando entidades pré-existentes e entidades já em uso", async () => {
    const fx = await seedTenantsAndActors();
    const { sources } = buildCoreSyntheticSources();
    const db = getDb();

    // Cliente pré-existente que JAMAIS deve ser removido pelo rollback do lote
    const [prePerson] = await db
      .insert(persons)
      .values({
        organizationId: fx.orgAId,
        fullName: "Cliente Antigo Intocável",
        fullNameNormalized: "cliente antigo intocavel",
        phoneRaw: "(65) 99000-8888",
        phoneE164: "+5565990008888",
        status: "active",
      })
      .returning();
    const [preCust] = await db
      .insert(customerProfiles)
      .values({
        organizationId: fx.orgAId,
        personId: prePerson!.id,
        originLocationId: fx.locAId,
        status: "active",
      })
      .returning();

    const applied = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources,
    });

    // Marca cliente 1001 como EM USO em uma comanda real
    const [cust1001] = await db
      .select()
      .from(customerProfiles)
      .where(
        and(
          eq(customerProfiles.organizationId, fx.orgAId),
          eq(customerProfiles.legacyExternalId, "1001"),
        ),
      );
    await db.insert(commands).values({
      organizationId: fx.orgAId,
      locationId: fx.locAId,
      commandNumber: 1,
      customerProfileId: cust1001!.id,
      originType: "walk_in",
      status: "open",
      openedByUserId: fx.ownerA.userId,
    });

    const rb = await rollbackMigrationBatch({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      batchId: applied.batchId,
      reason: "Teste de rollback preservando cliente em comanda aberta",
    });

    expect(rb.status).toBe("rolled_back");
    expect(rb.preservedInUseCounts.customerProfiles).toBe(1);
    expect(rb.preservedInUseCounts.persons).toBe(1);
    expect(rb.deletedCounts.customerProfiles).toBe(5); // 6 criados - 1 em uso
    expect(rb.deletedCounts.professionalProfiles).toBe(3);
    expect(rb.deletedCounts.services).toBe(3);

    // Pré-existente e cliente em uso continuam intactos!
    const remainingCustomers = await db
      .select({ id: customerProfiles.id })
      .from(customerProfiles)
      .where(eq(customerProfiles.organizationId, fx.orgAId));
    expect(remainingCustomers.map((c) => c.id).sort()).toEqual(
      [preCust!.id, cust1001!.id].sort(),
    );
    expect(
      await db
        .select()
        .from(services)
        .where(eq(services.organizationId, fx.orgAId)),
    ).toHaveLength(0);
  });

  it("impõe RBAC estrito (nega gestor, recepcionista, profissional) e isolamento total multi-tenant", async () => {
    const fx = await seedTenantsAndActors();
    const { sources } = buildCoreSyntheticSources();

    // Gestor, recepcionista, profissional e proprietário de outro salão são NEGADOS
    for (const unauthorizedActor of [
      fx.gestorA,
      fx.recepA,
      fx.profA,
      fx.ownerB,
    ]) {
      await expect(
        previewMigration05A({
          actor: unauthorizedActor,
          organizationSlug: "escovato-ensaio",
          locationSlug: "matriz",
          sources,
        }),
      ).rejects.toThrow(/permissão/i);

      await expect(
        applyMigration05A({
          actor: unauthorizedActor,
          organizationSlug: "escovato-ensaio",
          locationSlug: "matriz",
          sources,
        }),
      ).rejects.toThrow(/permissão/i);
    }

    // Importa mesmos IDs legados independentemente em Org A e Org B sem colisão nem vazamento
    const appA = await applyMigration05A({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
      sources,
    });
    const appB = await applyMigration05A({
      actor: fx.ownerB,
      organizationSlug: "salao-vizinho",
      locationSlug: "centro",
      sources,
    });

    expect(appA.executionCounts.customersCreated).toBe(6);
    expect(appB.executionCounts.customersCreated).toBe(6);

    const batchesA = await listMigrationBatches({
      actor: fx.ownerA,
      organizationSlug: "escovato-ensaio",
      locationSlug: "matriz",
    });
    expect(batchesA.map((b) => b.id)).toEqual([appA.batchId]);

    // Owner B NÃO consegue reverter lote de Org A
    await expect(
      rollbackMigrationBatch({
        actor: fx.ownerB,
        organizationSlug: "salao-vizinho",
        locationSlug: "centro",
        batchId: appA.batchId,
        reason: "Tentativa cross-tenant",
      }),
    ).rejects.toThrow(/não encontrado/i);
  });

  it("CLI recusa URL remota/produção, protege demo local e executa dry-run offline real via subprocesso tsx com saída 100% agregada", async () => {
    await seedTenantsAndActors();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05a-cli-"));

    try {
      const custPath = path.join(tmpDir, "clientes_ativos.xlsx");
      const svcPath = path.join(tmpDir, "servicos.json");
      const reportOut = path.join(tmpDir, "report_agregado.json");
      const secretCpf = makeSyntheticValidCpf("077889900");

      await writeFile(
        custPath,
        buildSyntheticXlsxBuffer({
          headers: ["Codigo", "Nome", "DDI", "Celular", "CPF", "Obs"],
          rows: [
            [
              "8001",
              "Valéria Sigilosa Teste",
              "55",
              "(65) 99000-8001",
              secretCpf,
              "Segredo-PII-CLI",
            ],
          ],
        }),
      );
      await writeFile(
        svcPath,
        JSON.stringify([
          { Ser_Codigo: "8101", Descricao: "Escova CLI", Valor: "80,00", Tempo: "40", Comissao: "60" },
        ]),
        "utf8",
      );

      // 1) Recusa URL remota/Neon
      await expect(
        runMigration05ACli(
          [
            "--org",
            "escovato-ensaio",
            "--location",
            "matriz",
            "--customers-active",
            custPath,
            "--database-url",
            "postgresql://user:pass@ep-prod.us-east-2.aws.neon.tech/kibeleza?sslmode=require",
          ],
          {},
        ),
      ).rejects.toThrow(/PostgreSQL local isolado/i);

      // 2) Recusa escrita em organização demo local (escovato-demo)
      const db = getDb();
      const [demoOrg] = await db
        .insert(organizations)
        .values({ slug: "escovato-demo", name: "Escovato Demo", status: "active" })
        .returning();
      await db.insert(locations).values({
        organizationId: demoOrg!.id,
        slug: "matriz",
        name: "Matriz Demo",
        timezone: "America/Cuiaba",
        status: "active",
      });

      await expect(
        runMigration05ACli(
          [
            "--org",
            "escovato-demo",
            "--location",
            "matriz",
            "--apply",
            "--confirm-local-write",
            "--customers-active",
            custPath,
            "--database-url",
            TEST_DATABASE_URL,
          ],
          {},
        ),
      ).rejects.toThrow(/demo local/i);

      // 3) Subprocesso real via tsx (prova que não quebra com "server-only" fora do Next!)
      const { stdout } = await execFileAsync(
        "npx",
        [
          "tsx",
          "scripts/migrate-appbeleza-05a.ts",
          "--offline",
          "--json",
          "--org",
          "escovato-ensaio",
          "--location",
          "matriz",
          "--customers-active",
          custPath,
          "--services",
          svcPath,
          "--output-report",
          reportOut,
        ],
        {
          cwd: process.cwd(),
          env: { ...process.env, DATABASE_URL: "" },
        },
      );

      const parsedOut = JSON.parse(stdout) as {
        mode: string;
        offline: boolean;
        wroteToDatabase: boolean;
        report: { totalRowsAllDatasets: number };
      };
      expect(parsedOut.mode).toBe("dry_run");
      expect(parsedOut.offline).toBe(true);
      expect(parsedOut.wroteToDatabase).toBe(false);
      expect(parsedOut.report.totalRowsAllDatasets).toBe(2);

      // ZERO PII na saída do subprocesso CLI
      expect(stdout).not.toContain("Valéria Sigilosa Teste");
      expect(stdout).not.toContain(secretCpf);
      expect(stdout).not.toContain("99000-8001");
      expect(stdout).not.toContain("Segredo-PII-CLI");

      // 4) Ciclo real pela CLI local: dry-run -> apply -> rollback
      const cliApply = await runMigration05ACli(
        [
          "--org",
          "escovato-ensaio",
          "--location",
          "matriz",
          "--apply",
          "--confirm-local-write",
          "--customers-active",
          custPath,
          "--services",
          svcPath,
          "--database-url",
          TEST_DATABASE_URL,
        ],
        {},
      );
      expect(cliApply.exitCode).toBe(0);
      expect(cliApply.output?.wroteToDatabase).toBe(true);
      expect(cliApply.output?.batchId).toBeTruthy();

      const cliRollback = await runMigration05ACli(
        [
          "--org",
          "escovato-ensaio",
          "--location",
          "matriz",
          "--rollback",
          cliApply.output!.batchId!,
          "--reason",
          "Rollback CLI local validado",
          "--confirm-local-write",
          "--database-url",
          TEST_DATABASE_URL,
        ],
        {},
      );
      expect(cliRollback.exitCode).toBe(0);
      expect(cliRollback.output?.rollback?.deletedCounts.customerProfiles).toBe(1);
      expect(cliRollback.output?.rollback?.deletedCounts.services).toBe(1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
