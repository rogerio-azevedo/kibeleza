import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  appointments,
  cashSessions,
  commandItems,
  commandPayments,
  commands,
  commissionEntries,
  commissionRules,
  fiscalDocuments,
  fiscalJobs,
  fiscalNotifications,
  invitations,
  ledgerEntries,
  legacyEntityMappings,
  legacyMigrationBatches,
  legacyStagingRecords,
  locationOperatingHours,
  memberships,
  organizationCommissionSettings,
  payables,
  paymentMethodRules,
  paymentMethods,
  productLocationStocks,
  professionalProfiles,
  professionalScheduleExceptions,
  professionalServices,
  professionalWeeklySchedules,
  receivables,
  roleAssignments,
  services,
  stockMovements,
  user,
} from "@/db/schema";
import { utcToZonedDateMinute } from "@/lib/time-slots";
import {
  createAppointment,
  getDayAgendaBoard,
} from "@/modules/appointments/service";
import { getSyntheticOutbox } from "@/modules/auth/email-delivery";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { openCommand } from "@/modules/commands/service";
import {
  configureIsolatedTestEnv,
  resetAndMigrateTestDatabase,
  TEST_DATABASE_URL,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { runMigration05CCli } from "./cli-runner";
import {
  executeApply05C,
  executeRollback05C,
  loadExistingTenantStateFor05C,
} from "./engine-db";
import { analyzeCutover05CFromDisk } from "./parser";
import {
  seedSynthetic05ABaseFor05C,
  writeSynthetic05CFixturesToDir,
} from "./synthetic-fixtures";

const tempDirs: string[] = [];

async function createReceptionActorForLocation(params: {
  organizationId: string;
  locationId: string;
  email: string;
}): Promise<AuthenticatedActor> {
  const db = getDb();
  const userId = `usr-${crypto.randomUUID()}`;
  await db.insert(user).values({
    id: userId,
    name: "Recepcao Homologacao",
    email: params.email,
    emailVerified: true,
    accountStatus: "active",
  });
  const [membership] = await db
    .insert(memberships)
    .values({
      userId,
      organizationId: params.organizationId,
      locationId: params.locationId,
      scopeType: "location",
      status: "active",
    })
    .returning({ id: memberships.id });
  await db.insert(roleAssignments).values({
    organizationId: params.organizationId,
    locationId: params.locationId,
    membershipId: membership!.id,
    roleCode: "proprietario",
    status: "active",
  });
  return {
    userId,
    email: params.email,
    name: "Recepcao Homologacao",
    accountStatus: "active",
    sessionId: `sess-${crypto.randomUUID()}`,
    sessionExpiresAt: new Date(Date.now() + 3600_000),
  };
}

async function countRows(table: Parameters<ReturnType<typeof getDb>["select"]>[0] extends never ? never : unknown) {
  const db = getDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [r] = await db.select({ cnt: sql<number>`count(*)::int` }).from(table as any);
  return r?.cnt ?? 0;
}

describe("05C — Integração PostgreSQL descartável (Virada Operacional Escovato)", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase(TEST_DATABASE_URL);
  });

  beforeEach(async () => {
    await truncateOperationalTables(TEST_DATABASE_URL);
    configureIsolatedTestEnv(TEST_DATABASE_URL);
  });

  afterAll(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
    await closeDb();
  });

  it("executa dry-run conectado, apply transacional idempotente, reproduz agenda 31/12, preserva regras rígidas e executa rollback cirúrgico", async () => {
    const db = getDb();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05c-int-"));
    tempDirs.push(tmpDir);
    const files = await writeSynthetic05CFixturesToDir(tmpDir);

    const seeded = await seedSynthetic05ABaseFor05C({
      db,
      orgSlug: "escovato-ensaio-05c",
      locationSlug: "matriz",
      bundle: files.bundle,
    });
    const actor = await createReceptionActorForLocation({
      organizationId: seeded.organizationId,
      locationId: seeded.locationId,
      email: "recepcao.ensaio05c@exemplo.local",
    });

    // ------------------------------------------------------------------------
    // 1) DRY-RUN CONECTADO AO BANCO (ZERO ESCRITAS, ZERO PII)
    // ------------------------------------------------------------------------
    const reportPath = path.join(tmpDir, "dry-run-db.json");
    const dryRunRes = await runMigration05CCli(
      [
        "--mode",
        "dry-run",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--payment-types",
        files.paymentTypesPath,
        "--schedules",
        files.schedulesPath,
        "--habilitacoes",
        files.habilitacoesPath,
        "--agenda",
        files.agendaPath,
        "--preflight-ref",
        files.preflightRefPath,
        "--output-report",
        reportPath,
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );

    expect(dryRunRes.exitCode).toBe(0);
    expect(dryRunRes.output?.wroteToDatabase).toBe(false);
    expect(dryRunRes.output?.dbStateHints?.recommendDeriveLocationHoursIfEmpty).toBe(
      true,
    );
    const drySummary = dryRunRes.output!.previewSummary!;
    expect(drySummary.blockingErrors).toEqual([]);
    expect(drySummary.paymentTypes.officialCount).toBe(5);
    expect(drySummary.schedules.professionalsWithSchedulesCount).toBe(17);
    expect(drySummary.schedules.professionalsEmptyCount).toBe(5);
    expect(drySummary.schedules.totalScheduleEntries).toBe(96);
    expect(drySummary.habilitacoes.totalLinks).toBe(597);
    expect(drySummary.commissionProposals.baseServicesEvaluated).toBe(126);
    expect(drySummary.commissionProposals.baseProposalsInactiveCount).toBe(119);
    expect(drySummary.commissionProposals.base100PercentHeldForReviewCount).toBe(4);
    expect(drySummary.commissionProposals.baseBlankUnconfiguredCount).toBe(3);
    expect(drySummary.commissionProposals.overrideProposalsInactiveCount).toBe(1);
    expect(drySummary.agenda.totalUniqueRecords).toBe(37);
    expect(drySummary.agenda.appointmentsCount).toBe(31);
    expect(drySummary.agenda.blocksCount).toBe(6);
    expect(drySummary.agenda.appointmentsOutsideWeeklyScheduleCount).toBe(3);
    expect(drySummary.agenda.overlappingPairsCount).toBe(3);
    expect(drySummary.agenda.overlappingRecordsCount).toBe(5);
    expect(drySummary.preflightReferenceComparison.matchesAllExpected).toBe(true);

    // Zero PII no stdout e no arquivo salvo
    const savedReport = await readFile(reportPath, "utf8");
    for (const canary of files.bundle.catalogMeta.canaryPiiStrings) {
      expect(dryRunRes.stdout).not.toContain(canary);
      expect(savedReport).not.toContain(canary);
    }
    expect(await countRows(appointments)).toBe(0);
    expect(await countRows(paymentMethods)).toBe(0);

    // ------------------------------------------------------------------------
    // 2) APPLY TRANSACIONAL VIA CLI LOCAL
    // ------------------------------------------------------------------------
    const applyRes = await runMigration05CCli(
      [
        "--mode",
        "apply",
        "--confirm-local-write",
        "--derive-location-hours-if-empty",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--payment-types",
        files.paymentTypesPath,
        "--schedules",
        files.schedulesPath,
        "--habilitacoes",
        files.habilitacoesPath,
        "--agenda",
        files.agendaPath,
        "--preflight-ref",
        files.preflightRefPath,
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );

    expect(applyRes.exitCode).toBe(0);
    expect(applyRes.output?.wroteToDatabase).toBe(true);
    const applyResult = applyRes.output!.applyResult!;
    expect(applyResult.deduplicated).toBe(false);
    expect(applyResult.created.paymentMethods).toBe(5);
    expect(applyResult.created.locationOperatingHours).toBe(6); // Seg..Sáb
    expect(applyResult.created.professionalServices).toBe(597);
    expect(applyResult.created.commissionRuleProposalsInactive).toBe(120); // 119 base + 1 override 60%
    expect(applyResult.created.scheduleExceptions).toBe(6);
    expect(applyResult.created.appointments).toBe(31);
    expect(applyResult.enabledBookingsCount).toBe(0);

    // Confere 5 meios de pagamento sem taxas/prazos/bandeiras inventadas
    const pmDbRows = await db
      .select()
      .from(paymentMethods)
      .where(eq(paymentMethods.organizationId, seeded.organizationId));
    expect(pmDbRows).toHaveLength(5);
    for (const pm of pmDbRows) {
      expect(pm.defaultFeeBps).toBe(0);
      expect(pm.defaultSettlementDays).toBe(0);
      expect(pm.allowedBrands).toEqual([]);
      expect(pm.acceptsCardBrand).toBe(false);
      expect(pm.maxInstallments).toBe(1);
    }
    expect(await countRows(paymentMethodRules)).toBe(0);

    // Confere que NENHUM profissional teve `acceptsBookings` ativado (especialmente admin/recepção/contabilidade!)
    const allProfsDb = await db
      .select({ acceptsBookings: professionalProfiles.acceptsBookings })
      .from(professionalProfiles)
      .where(eq(professionalProfiles.organizationId, seeded.organizationId));
    expect(allProfsDb).toHaveLength(22);
    expect(allProfsDb.every((p) => p.acceptsBookings === false)).toBe(true);

    // Confere que serviços internos continuam com `bookable = false`
    const allSvcsDb = await db
      .select({ bookable: services.bookable })
      .from(services)
      .where(eq(services.organizationId, seeded.organizationId));
    expect(allSvcsDb).toHaveLength(126);
    expect(allSvcsDb.every((s) => s.bookable === false)).toBe(true);

    // Confere propostas de comissão: TODAS `inactive`, ZERO 100%, ZERO em branco na tabela `commission_rules`!
    const ruleRows = await db
      .select()
      .from(commissionRules)
      .where(eq(commissionRules.organizationId, seeded.organizationId));
    expect(ruleRows).toHaveLength(120);
    expect(ruleRows.every((r) => r.status === "inactive")).toBe(true);
    expect(ruleRows.some((r) => r.rateBps === 10000)).toBe(false);
    const overrideRules = ruleRows.filter(
      (r) => r.scopeType === "professional_service",
    );
    expect(overrideRules).toHaveLength(1);
    expect(overrideRules[0]!.rateBps).toBe(6000);
    expect(overrideRules[0]!.effectiveFrom).toBe("2027-01-04");

    // 4 regras 100% + 3 regras em branco retidas exclusivamente em `legacy_staging_records`
    const stagedCommissionRows = await db
      .select()
      .from(legacyStagingRecords)
      .where(
        and(
          eq(legacyStagingRecords.organizationId, seeded.organizationId),
          eq(legacyStagingRecords.dataset, "commission_proposals_05c"),
        ),
      );
    expect(stagedCommissionRows).toHaveLength(7);

    // Confere ZERO efeitos colaterais operacionais/financeiros/estoque/fiscal/envios
    expect(await countRows(commands)).toBe(0);
    expect(await countRows(commandItems)).toBe(0);
    expect(await countRows(commandPayments)).toBe(0);
    expect(await countRows(commissionEntries)).toBe(0);
    expect(await countRows(organizationCommissionSettings)).toBe(0);
    expect(await countRows(ledgerEntries)).toBe(0);
    expect(await countRows(cashSessions)).toBe(0);
    expect(await countRows(receivables)).toBe(0);
    expect(await countRows(payables)).toBe(0);
    expect(await countRows(stockMovements)).toBe(0);
    expect(await countRows(productLocationStocks)).toBe(0);
    expect(await countRows(fiscalDocuments)).toBe(0);
    expect(await countRows(fiscalJobs)).toBe(0);
    expect(await countRows(fiscalNotifications)).toBe(0);
    expect(await countRows(invitations)).toBe(0);
    expect(getSyntheticOutbox()).toHaveLength(0);

    // Confere preservação da HORA DE PAREDE America/Cuiaba em banco (07:00 -03 -> 11:00Z -> 07:00 Cuiabá!)
    const [appt31001] = await db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, seeded.organizationId),
          eq(appointments.legacyAppointmentId, "31001"),
        ),
      )
      .limit(1);
    expect(appt31001).toBeDefined();
    expect(appt31001!.startsAt.toISOString()).toBe("2026-12-31T11:00:00.000Z");
    expect(appt31001!.endsAt.toISOString()).toBe("2026-12-31T11:45:00.000Z");
    expect(
      utcToZonedDateMinute(appt31001!.startsAt, "America/Cuiaba"),
    ).toEqual({ dateIso: "2026-12-31", minuteOfDay: 420, weekday: 4 });
    expect(appt31001!.isSqueezeIn).toBe(true);
    expect(appt31001!.legacyExceptionFlags).toContain("outside_weekly_schedule");
    expect(appt31001!.legacyExceptionFlags).toContain(
      "wall_clock_offset_adjusted",
    );
    expect(appt31001!.legacyCommandCode).toBe("50001");
    expect(appt31001!.notes).toBe(
      "Atendimento antecipado combinado com recepcao",
    );

    // ------------------------------------------------------------------------
    // 3) RETRY IDEMPOTENTE (MESMO MANIFESTO) -> ZERO NOVAS LINHAS
    // ------------------------------------------------------------------------
    const retryRes = await runMigration05CCli(
      [
        "--mode",
        "apply",
        "--confirm-local-write",
        "--derive-location-hours-if-empty",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--payment-types",
        files.paymentTypesPath,
        "--schedules",
        files.schedulesPath,
        "--habilitacoes",
        files.habilitacoesPath,
        "--agenda",
        files.agendaPath,
        "--preflight-ref",
        files.preflightRefPath,
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );
    expect(retryRes.exitCode).toBe(0);
    expect(retryRes.output?.applyResult?.deduplicated).toBe(true);
    expect(retryRes.output?.wroteToDatabase).toBe(false);
    expect(await countRows(appointments)).toBe(31);
    expect(await countRows(professionalScheduleExceptions)).toBe(6);

    // ------------------------------------------------------------------------
    // 4) REPRODUÇÃO FIEL DA AGENDA 31/12 NO QUADRO DIÁRIO (HOMOLOGAÇÃO)
    // ------------------------------------------------------------------------
    const board = await getDayAgendaBoard({
      actor,
      organizationSlug: "escovato-ensaio-05c",
      locationSlug: "matriz",
      date: "2026-12-31",
    });

    // Exibe exatamente os 9 recursos da agenda 31/12 (somente leitura, sem ativar admin/recepção/contabilidade!)
    expect(board.professionals).toHaveLength(9);
    expect(board.professionals.every((p) => p.acceptsBookings === false)).toBe(
      true,
    );
    expect(board.appointments).toHaveLength(31);
    const totalBlocksOnBoard = board.professionals.reduce(
      (acc, p) => acc + p.blockedIntervals.length,
      0,
    );
    expect(totalBlocksOnBoard).toBe(6);
    const boardAppt31001 = board.appointments.find(
      (a) => a.legacyAppointmentId === "31001",
    );
    expect(boardAppt31001?.startMinute).toBe(7 * 60);
    expect(boardAppt31001?.endMinute).toBe(7 * 60 + 45);
    expect(boardAppt31001?.legacyCommandCode).toBe("50001");
    const boardAppt31002 = board.appointments.find(
      (a) => a.legacyAppointmentId === "31002",
    );
    expect(boardAppt31002?.status).toBe("confirmed"); // promovido por confirmado=true
    expect(boardAppt31002?.legacyPackageRef).toBe("pacote_legado");
    expect(board.bookableServices).toHaveLength(0); // nenhum serviço liberado por inferência!

    // ------------------------------------------------------------------------
    // 5) VALIDAÇÃO DE NOVAS RESERVAS NÃO AFROUXADA + PROTEÇÃO ANTI-DUPLICAÇÃO DE COMANDA
    // ------------------------------------------------------------------------
    const prof9001Id = seeded.professionalIdByLegacyId.get("9001")!;
    const svc8001Id = seeded.serviceIdByLegacyId.get("8001")!;
    const cust7001Id = seeded.customerIdByLegacyId.get("7001")!;

    // 5a) Profissional ainda com acceptsBookings=false -> bloqueia nova reserva!
    await expect(
      createAppointment({
        actor,
        organizationSlug: "escovato-ensaio-05c",
        locationSlug: "matriz",
        input: {
          customerProfileId: cust7001Id,
          professionalProfileId: prof9001Id,
          serviceId: svc8001Id,
          date: "2026-12-31",
          startTime: "15:30",
        },
      }),
    ).rejects.toThrow(/indisponível|não está ativo/i);

    // 5b) Habilita explicitamente prof 9001 e serviço 8001 para testar validação rígida de bloqueio/jornada/sobreposição
    await db
      .update(professionalProfiles)
      .set({ acceptsBookings: true })
      .where(eq(professionalProfiles.id, prof9001Id));
    await db
      .update(services)
      .set({ bookable: true })
      .where(eq(services.id, svc8001Id));

    // Dentro do bloqueio importado 12:00–13:00 -> REJEITA!
    await expect(
      createAppointment({
        actor,
        organizationSlug: "escovato-ensaio-05c",
        locationSlug: "matriz",
        input: {
          customerProfileId: cust7001Id,
          professionalProfileId: prof9001Id,
          serviceId: svc8001Id,
          date: "2026-12-31",
          startTime: "12:15",
        },
      }),
    ).rejects.toThrow(/indisponível/i);

    // Fora da jornada semanal (07:00) sem Encaixe -> REJEITA!
    await expect(
      createAppointment({
        actor,
        organizationSlug: "escovato-ensaio-05c",
        locationSlug: "matriz",
        input: {
          customerProfileId: cust7001Id,
          professionalProfileId: prof9001Id,
          serviceId: svc8001Id,
          date: "2026-12-31",
          startTime: "07:00",
        },
      }),
    ).rejects.toThrow(/indisponível/i);

    // Sobrepondo agendamento importado 08:30–09:15 sem Encaixe -> REJEITA!
    await expect(
      createAppointment({
        actor,
        organizationSlug: "escovato-ensaio-05c",
        locationSlug: "matriz",
        input: {
          customerProfileId: cust7001Id,
          professionalProfileId: prof9001Id,
          serviceId: svc8001Id,
          date: "2026-12-31",
          startTime: "08:45",
        },
      }),
    ).rejects.toThrow(/indisponível|ocupado/i);

    // 5c) Proteção anti-duplicação de faturamento em agendamento com comanda/pacote legado
    await expect(
      openCommand({
        actor,
        organizationSlug: "escovato-ensaio-05c",
        locationSlug: "matriz",
        input: {
          customerProfileId: appt31001!.customerProfileId,
          appointmentIds: [appt31001!.id],
        },
      }),
    ).rejects.toThrow(/duplicação de faturamento/i);

    const [appt31002] = await db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, seeded.organizationId),
          eq(appointments.legacyAppointmentId, "31002"),
        ),
      )
      .limit(1);
    await expect(
      openCommand({
        actor,
        organizationSlug: "escovato-ensaio-05c",
        locationSlug: "matriz",
        input: {
          customerProfileId: appt31002!.customerProfileId,
          appointmentIds: [appt31002!.id],
        },
      }),
    ).rejects.toThrow(/duplicação de faturamento/i);

    // 5d) Agendamento futuro/importado SEM referência de comanda ou pacote (31031) PODE abrir comanda normalmente!
    const [appt31031] = await db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, seeded.organizationId),
          eq(appointments.legacyAppointmentId, "31031"),
        ),
      )
      .limit(1);
    const openedCmd = await openCommand({
      actor,
      organizationSlug: "escovato-ensaio-05c",
      locationSlug: "matriz",
      input: {
        customerProfileId: appt31031!.customerProfileId,
        appointmentIds: [appt31031!.id],
      },
    });
    expect(openedCmd.command.items).toHaveLength(1);

    // 5e) Lote delta com manifesto diferente contendo 31 agendamentos já existentes + 1 novo (31099):
    // reutiliza os 31 existentes por ID estável e cria apenas o 1 novo!
    const deltaAgendaPath = path.join(tmpDir, "agenda_delta_05c.json");
    const deltaAgenda = structuredClone(files.bundle.agendaJson) as {
      records: Array<Record<string, unknown>>;
    };
    deltaAgenda.records.push({
      id: "31099",
      tipo: "agendamento",
      resourceId: "9001",
      start: "2026-12-31T16:00:00-03:00",
      end: "2026-12-31T16:45:00-03:00",
      extendedProps: {
        legacy_customer_id: "7010",
        legacy_professional_id: "9001",
        legacy_service_id: "8001",
        status: "Confirmado",
        confirmado: true,
        observacao: "Delta pos-captura inicial",
      },
    });
    await writeFile(deltaAgendaPath, JSON.stringify(deltaAgenda), "utf8");
    const deltaRes = await runMigration05CCli(
      [
        "--mode",
        "apply",
        "--batch-kind",
        "delta_05c",
        "--confirm-local-write",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--agenda",
        deltaAgendaPath,
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );
    expect(deltaRes.exitCode).toBe(0);
    expect(deltaRes.output?.applyResult?.created.appointments).toBe(1);
    expect(deltaRes.output?.applyResult?.reusedExisting.appointments).toBe(31);
    expect(deltaRes.output?.applyResult?.created.scheduleExceptions).toBe(0);
    expect(deltaRes.output?.applyResult?.reusedExisting.scheduleExceptions).toBe(6);
    expect(await countRows(appointments)).toBe(32);

    // Rollback do lote delta remove apenas o 1 agendamento novo!
    const deltaRb = await runMigration05CCli(
      [
        "--mode",
        "rollback",
        "--confirm-local-write",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--batch-id",
        deltaRes.output!.applyResult!.batchId,
        "--reason",
        "Rollback do lote delta de teste",
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );
    expect(deltaRb.output?.rollbackResult?.deleted.appointments).toBe(1);
    expect(await countRows(appointments)).toBe(31);

    // ------------------------------------------------------------------------
    // 6) ROLLBACK CIRÚRGICO E REAPPLY LIMPO (preserva o 1 agendamento já usado em comanda nova!)
    // ------------------------------------------------------------------------
    const rollbackRes = await runMigration05CCli(
      [
        "--mode",
        "rollback",
        "--confirm-local-write",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--batch-id",
        applyResult.batchId,
        "--reason",
        "Teste de rollback cirurgico 05C",
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );

    expect(rollbackRes.exitCode).toBe(0);
    const rb = rollbackRes.output!.rollbackResult!;
    expect(rb.status).toBe("rolled_back");
    // 30 removidos e 1 (31031) preservado porque foi vinculado a comanda operacional nova!
    expect(rb.deleted.appointments).toBe(30);
    expect(rb.preservedInUse.appointments).toBe(1);
    expect(rb.deleted.scheduleExceptions).toBe(6);
    expect(rb.deleted.commissionRuleProposals).toBe(120);
    expect(rb.deleted.professionalServices).toBe(597);
    expect(rb.deleted.professionalWeeklySchedules).toBeGreaterThanOrEqual(96);
    expect(rb.deleted.locationOperatingHours).toBe(6);
    expect(rb.deleted.paymentMethods).toBe(5);

    expect(await countRows(appointments)).toBe(1);
    expect(await countRows(professionalScheduleExceptions)).toBe(0);
    expect(await countRows(commissionRules)).toBe(0);
    expect(await countRows(professionalServices)).toBe(0);
    expect(await countRows(professionalWeeklySchedules)).toBe(0);
    expect(await countRows(locationOperatingHours)).toBe(0);
    expect(await countRows(paymentMethods)).toBe(0);
    // Base 05A intacta!
    expect(await countRows(professionalProfiles)).toBe(22);
    expect(await countRows(services)).toBe(126);

    // Reapply após rollback funciona limpo: recria 30 e reutiliza o 1 preservado!
    const reapplyRes = await runMigration05CCli(
      [
        "--mode",
        "apply",
        "--confirm-local-write",
        "--derive-location-hours-if-empty",
        "--org",
        "escovato-ensaio-05c",
        "--location",
        "matriz",
        "--payment-types",
        files.paymentTypesPath,
        "--schedules",
        files.schedulesPath,
        "--habilitacoes",
        files.habilitacoesPath,
        "--agenda",
        files.agendaPath,
        "--preflight-ref",
        files.preflightRefPath,
      ],
      { DATABASE_URL: TEST_DATABASE_URL },
    );
    expect(reapplyRes.exitCode).toBe(0);
    expect(reapplyRes.output?.applyResult?.deduplicated).toBe(false);
    expect(reapplyRes.output?.applyResult?.created.appointments).toBe(30);
    expect(reapplyRes.output?.applyResult?.reusedExisting.appointments).toBe(1);
    expect(await countRows(appointments)).toBe(31);
  });

  it("coexiste com 05B (reutiliza meios de pagamento, preserva 6º tipo inativo, reconcilia ponteiro command_item sem duplicar cobrança) e reverte limpo", async () => {
    const db = getDb();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05c-coex-"));
    tempDirs.push(tmpDir);
    const files = await writeSynthetic05CFixturesToDir(tmpDir);
    const seeded = await seedSynthetic05ABaseFor05C({
      db,
      orgSlug: "escovato-coex-05c",
      locationSlug: "matriz",
      bundle: files.bundle,
    });

    // Simula 05B já tendo criado 2 meios de pagamento (cash + 6º tipo histórico "Outros" inativo)
    // e uma comanda histórica fechada com item `60001` (`appointmentId = null`).
    const [pmCash] = await db
      .insert(paymentMethods)
      .values({
        organizationId: seeded.organizationId,
        locationId: seeded.locationId,
        name: "Dinheiro",
        methodType: "cash",
        destinationLabel: "Caixa da unidade",
        status: "active",
        defaultFeeBps: 0,
        defaultSettlementDays: 0,
      })
      .returning({ id: paymentMethods.id });
    const [pmOther] = await db
      .insert(paymentMethods)
      .values({
        organizationId: seeded.organizationId,
        locationId: seeded.locationId,
        name: "Outros (Legado)",
        methodType: "other",
        destinationLabel: "Outros recebimentos legados",
        status: "inactive",
      })
      .returning({ id: paymentMethods.id });
    await db.insert(legacyEntityMappings).values([
      {
        organizationId: seeded.organizationId,
        sourceSystem: "appbeleza",
        entityType: "payment_method",
        legacyId: "legacy-pm:cash",
        idKind: "official_id",
        sourceDataset: "payment_methods_base",
        targetEntityId: pmCash!.id,
        targetTable: "payment_methods",
        rowFingerprint: "fp-pm-cash",
        resolutionStatus: "active",
      },
      {
        organizationId: seeded.organizationId,
        sourceSystem: "appbeleza",
        entityType: "payment_method",
        legacyId: "legacy-pm:other",
        idKind: "official_id",
        sourceDataset: "payment_methods_base",
        targetEntityId: pmOther!.id,
        targetTable: "payment_methods",
        rowFingerprint: "fp-pm-other",
        resolutionStatus: "active",
      },
    ]);

    const [histCmd] = await db
      .insert(commands)
      .values({
        organizationId: seeded.organizationId,
        locationId: seeded.locationId,
        commandNumber: 1,
        commandKind: "customer",
        customerProfileId: seeded.customerIdByLegacyId.get("7001")!,
        isLegacyImport: true,
        legacyCommandCode: "50001",
        originType: "walk_in",
        status: "closed",
        financialStatus: "settled",
        subtotalServicesCents: 6000,
        grossSubtotalCents: 6000,
        netTotalCents: 6000,
      })
      .returning({ id: commands.id });

    const [histItem] = await db
      .insert(commandItems)
      .values({
        organizationId: seeded.organizationId,
        locationId: seeded.locationId,
        commandId: histCmd!.id,
        itemType: "service",
        originType: "manual",
        status: "active",
        appointmentId: null,
        appointmentLinkActive: false,
        serviceId: seeded.serviceIdByLegacyId.get("8001")!,
        professionalProfileId: seeded.professionalIdByLegacyId.get("9001")!,
        descriptionSnapshot: "MANICURE",
        quantity: 1,
        unitPriceCents: 6000,
        grossAmountCents: 6000,
        discountCents: 0,
        netAmountCents: 6000,
      })
      .returning({ id: commandItems.id });

    await db.insert(legacyEntityMappings).values({
      organizationId: seeded.organizationId,
      sourceSystem: "appbeleza",
      entityType: "command_item",
      legacyId: "60001",
      idKind: "official_id",
      sourceDataset: "command_items",
      targetEntityId: histItem!.id,
      targetTable: "command_items",
      rowFingerprint: "fp-item-60001",
      resolutionStatus: "active",
    });

    const existing = await loadExistingTenantStateFor05C({
      db,
      organizationId: seeded.organizationId,
      locationId: seeded.locationId,
    });
    const plan = await analyzeCutover05CFromDisk({
      paymentTypesJsonPath: files.paymentTypesPath,
      schedulesJsonPath: files.schedulesPath,
      habilitacoesJsonPath: files.habilitacoesPath,
      agendaJsonPath: files.agendaPath,
      knownCustomerLegacyIds: new Set(existing.customerByLegacyId.keys()),
      knownProfessionalLegacyIds: new Set(existing.professionalByLegacyId.keys()),
      knownServiceLegacyIds: new Set(existing.serviceByLegacyId.keys()),
      baseServiceCommissionsFromDb: existing.baseServiceCommissionsFrom05A,
    });

    const applied = await executeApply05C({
      db,
      organizationId: seeded.organizationId,
      locationId: seeded.locationId,
      plan,
      options: { deriveLocationOperatingHoursIfEmpty: true },
    });

    // Reutilizou Dinheiro de 05B, criou apenas os 4 restantes, manteve Outros inativo!
    expect(applied.reusedExisting.paymentMethods).toBe(1);
    expect(applied.created.paymentMethods).toBe(4);
    const [otherAfter] = await db
      .select({ status: paymentMethods.status })
      .from(paymentMethods)
      .where(eq(paymentMethods.id, pmOther!.id))
      .limit(1);
    expect(otherAfter?.status).toBe("inactive");

    // Reconciliou ponteiro do command_item 60001 sem criar nova comanda nem alterar valor!
    expect(applied.reconciledExistingCommandItems).toBe(1);
    expect(await countRows(commands)).toBe(1);
    const [linkedItem] = await db
      .select({
        appointmentId: commandItems.appointmentId,
        appointmentLinkActive: commandItems.appointmentLinkActive,
        netAmountCents: commandItems.netAmountCents,
      })
      .from(commandItems)
      .where(eq(commandItems.id, histItem!.id))
      .limit(1);
    expect(linkedItem?.appointmentId).toBeTruthy();
    expect(linkedItem?.appointmentLinkActive).toBe(true);
    expect(linkedItem?.netAmountCents).toBe(6000);

    // Rollback desvincula o ponteiro sem apagar a comanda histórica nem os meios 05B!
    const rb = await executeRollback05C({
      db,
      organizationId: seeded.organizationId,
      locationId: seeded.locationId,
      batchId: applied.batchId,
      reason: "Teste rollback preservando 05B",
    });
    expect(rb.unlinkedCommandItems).toBe(1);
    expect(rb.deleted.paymentMethods).toBe(4);
    expect(await countRows(commands)).toBe(1);
    expect(await countRows(paymentMethods)).toBe(2); // cash + other de 05B preservados!

    const [unlinkedItem] = await db
      .select({
        appointmentId: commandItems.appointmentId,
        appointmentLinkActive: commandItems.appointmentLinkActive,
      })
      .from(commandItems)
      .where(eq(commandItems.id, histItem!.id))
      .limit(1);
    expect(unlinkedItem?.appointmentId).toBeNull();
    expect(unlinkedItem?.appointmentLinkActive).toBe(false);
  });

  it("garante atomicidade transacional em falha parcial, fail-closed em ID faltante e isolamento multi-tenant", async () => {
    const db = getDb();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05c-iso-"));
    tempDirs.push(tmpDir);
    const files = await writeSynthetic05CFixturesToDir(tmpDir);

    const orgA = await seedSynthetic05ABaseFor05C({
      db,
      orgSlug: "escovato-org-a",
      locationSlug: "matriz",
      bundle: files.bundle,
    });
    const orgB = await seedSynthetic05ABaseFor05C({
      db,
      orgSlug: "escovato-org-b",
      locationSlug: "matriz",
      bundle: files.bundle,
    });

    const plan = await analyzeCutover05CFromDisk({
      paymentTypesJsonPath: files.paymentTypesPath,
      schedulesJsonPath: files.schedulesPath,
      habilitacoesJsonPath: files.habilitacoesPath,
      agendaJsonPath: files.agendaPath,
    });

    // 1) Falha injetada no meio da transação -> 0 linhas parciais na Org A!
    await expect(
      executeApply05C({
        db,
        organizationId: orgA.organizationId,
        locationId: orgA.locationId,
        plan,
        options: { _testInjectFailureAfterStep: "blocks" },
      }),
    ).rejects.toThrow(/INJECTED_TEST_FAILURE_AFTER_BLOCKS/);

    expect(await countRows(appointments)).toBe(0);
    expect(await countRows(professionalScheduleExceptions)).toBe(0);
    expect(await countRows(professionalServices)).toBe(0);
    expect(await countRows(paymentMethods)).toBe(0);

    // 2) Fail-closed quando um registro referencia cliente inexistente no banco alvo
    const brokenAgendaPath = path.join(tmpDir, "agenda_broken.json");
    const brokenAgenda = structuredClone(files.bundle.agendaJson) as {
      records: Array<Record<string, unknown>>;
    };
    const firstReg = brokenAgenda.records[0]!;
    firstReg.codCliente = "9999999";
    await writeFile(brokenAgendaPath, JSON.stringify(brokenAgenda), "utf8");
    const brokenPlan = await analyzeCutover05CFromDisk({
      agendaJsonPath: brokenAgendaPath,
    });
    await expect(
      executeApply05C({
        db,
        organizationId: orgA.organizationId,
        locationId: orgA.locationId,
        plan: brokenPlan,
      }),
    ).rejects.toThrow(/fail-closed/i);
    expect(await countRows(appointments)).toBe(0);

    await writeFile(brokenAgendaPath, JSON.stringify({records: [null]}), "utf8");
    const malformedPlan = await analyzeCutover05CFromDisk({agendaJsonPath: brokenAgendaPath});
    await expect(executeApply05C({
      db,
      organizationId: orgA.organizationId,
      locationId: orgA.locationId,
      plan: malformedPlan,
    })).rejects.toThrow(/bloqueada por erros de prévia/i);
    expect(await countRows(appointments)).toBe(0);

    // 3) Multi-tenant: mesmos IDs legados aplicados em Org A e Org B convivem sem colisão nem vazamento!
    const resA = await executeApply05C({
      db,
      organizationId: orgA.organizationId,
      locationId: orgA.locationId,
      plan,
    });
    const resB = await executeApply05C({
      db,
      organizationId: orgB.organizationId,
      locationId: orgB.locationId,
      plan,
    });
    expect(resA.created.appointments).toBe(31);
    expect(resB.created.appointments).toBe(31);
    expect(await countRows(appointments)).toBe(62);

    // Rollback da Org A NÃO afeta a Org B!
    await executeRollback05C({
      db,
      organizationId: orgA.organizationId,
      locationId: orgA.locationId,
      batchId: resA.batchId,
      reason: "Teste isolamento multi-tenant",
    });
    const remainingB = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(eq(appointments.organizationId, orgB.organizationId));
    expect(remainingB).toHaveLength(31);

    const batchesA = await db
      .select({ status: legacyMigrationBatches.status })
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, orgA.organizationId),
          eq(legacyMigrationBatches.id, resA.batchId),
        ),
      );
    expect(batchesA[0]?.status).toBe("rolled_back");
  });
});
