import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { utcToZonedDateMinute } from "@/lib/time-slots";
import { parseCli05CArgs, runMigration05CCli } from "./cli-runner";
import {
  analyzeCutover05CFromDisk,
  parseAgendaOperational05CPayload,
  parsePaymentTypes05CPayload,
  parseProfessionalSchedules05CPayload,
  parseProfessionalServices05CPayload,
} from "./parser";
import {
  buildSynthetic05CFixtures,
  writeSynthetic05CFixturesToDir,
} from "./synthetic-fixtures";
import { resolveWallClockRangeInTimezone } from "./wall-clock";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("05C — Preservação de hora de parede America/Cuiaba", () => {
  it("preserva hora de parede 09:00–10:00 apesar do offset -03:00 da fonte (não desloca 1h para 08:00)", () => {
    const resolved = resolveWallClockRangeInTimezone({
      rawStart: "2026-12-31T09:00:00-03:00",
      rawEnd: "2026-12-31T10:00:00-03:00",
      targetTimezone: "America/Cuiaba",
    });

    expect(resolved.dateIso).toBe("2026-12-31");
    expect(resolved.weekday).toBe(4); // Quinta-feira
    expect(resolved.startMinute).toBe(9 * 60);
    expect(resolved.endMinute).toBe(10 * 60);
    expect(resolved.rawDurationMinutes).toBe(60);
    expect(resolved.sourceOffsetRaw).toBe("-03:00");
    expect(resolved.wallClockOffsetAdjusted).toBe(true);
    // America/Cuiaba é UTC-04:00 -> 09:00 parede = 13:00 UTC
    expect(resolved.startsAtUtc.toISOString()).toBe("2026-12-31T13:00:00.000Z");
    expect(resolved.endsAtUtc.toISOString()).toBe("2026-12-31T14:00:00.000Z");

    const backStart = utcToZonedDateMinute(
      resolved.startsAtUtc,
      "America/Cuiaba",
    );
    const backEnd = utcToZonedDateMinute(resolved.endsAtUtc, "America/Cuiaba");
    expect(backStart).toEqual({
      dateIso: "2026-12-31",
      minuteOfDay: 540,
      weekday: 4,
    });
    expect(backEnd).toEqual({
      dateIso: "2026-12-31",
      minuteOfDay: 600,
      weekday: 4,
    });
  });

  it("aceita data+hora separadas, formato pt-BR e bloco de dia inteiro até 00:00 do dia seguinte", () => {
    const br = resolveWallClockRangeInTimezone({
      rawDate: "31/12/2026",
      rawStartTime: "07:00",
      rawEndTime: "07:45",
      rawStart: "2026-12-31T07:00:00-03:00",
      targetTimezone: "America/Cuiaba",
    });
    expect(br.startsAtUtc.toISOString()).toBe("2026-12-31T11:00:00.000Z");
    expect(br.endsAtUtc.toISOString()).toBe("2026-12-31T11:45:00.000Z");
    expect(br.wallClockOffsetAdjusted).toBe(true);

    const fullDay = resolveWallClockRangeInTimezone({
      rawStart: "2026-12-31T00:00:00-03:00",
      rawEnd: "2027-01-01T00:00:00-03:00",
      isFullDayHint: true,
      targetTimezone: "America/Cuiaba",
    });
    expect(fullDay.startMinute).toBe(0);
    expect(fullDay.endMinute).toBe(1440);
    expect(fullDay.isFullDay).toBe(true);
    expect(fullDay.durationClamped).toBe(true);
    expect(fullDay.clampedDurationMinutes).toBe(600);
  });
});

describe("05C — Contratos de entrada, reconciliação e saída agregada ZERO PII", () => {
  it("analisa os 5 contratos sintéticos equivalentes à coleta 31/12 com paridade 100% e zero PII", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05c-unit-"));
    tempDirs.push(tmpDir);
    const files = await writeSynthetic05CFixturesToDir(tmpDir);

    const plan = await analyzeCutover05CFromDisk({
      paymentTypesJsonPath: files.paymentTypesPath,
      schedulesJsonPath: files.schedulesPath,
      habilitacoesJsonPath: files.habilitacoesPath,
      agendaJsonPath: files.agendaPath,
      preflightReferenceJsonPath: files.preflightRefPath,
      servicesCommissionsJsonPath: files.servicesCommissionsPath,
      timezone: "America/Cuiaba",
    });

    const s = plan.summary;

    // 5 tipos oficiais de pagamento sem taxas/prazos/bandeiras inventados
    expect(s.paymentTypes.provided).toBe(true);
    expect(s.paymentTypes.officialCount).toBe(5);
    expect(s.paymentTypes.withUnconfirmedFeesOrTermsCount).toBe(5);
    expect(s.paymentTypes.excludedHistoricalOtherCount).toBe(0);
    for (const pm of plan.paymentTypes) {
      expect(pm.defaultFeeBps).toBe(0);
      expect(pm.defaultSettlementDays).toBe(0);
      expect(pm.allowedBrands).toEqual([]);
      expect(pm.acceptsCardBrand).toBe(false);
      expect(pm.maxInstallments).toBe(1);
    }

    // 22 profissionais (17 com 96 jornadas, 5 vazios)
    expect(s.schedules.totalProfessionalsInFile).toBe(22);
    expect(s.schedules.professionalsWithSchedulesCount).toBe(17);
    expect(s.schedules.professionalsEmptyCount).toBe(5);
    expect(s.schedules.totalScheduleEntries).toBe(96);
    expect(s.schedules.invalidEntriesCount).toBe(0);

    // 597/597 vínculos de serviços, 1 override explícito 60%, 596 em branco
    expect(s.habilitacoes.totalProfessionalsInFile).toBe(22);
    expect(s.habilitacoes.totalLinks).toBe(597);
    expect(s.habilitacoes.explicitCommissionOverridesCount).toBe(1);
    expect(s.habilitacoes.blankCommissionOverridesCount).toBe(596);
    expect(s.habilitacoes.override100PercentReviewCount).toBe(0);

    // Comissões base como proposta inativa + 100% e em branco retidos em staging
    expect(s.commissionProposals.baseServicesEvaluated).toBe(126);
    expect(s.commissionProposals.baseProposalsInactiveCount).toBe(119);
    expect(s.commissionProposals.base100PercentHeldForReviewCount).toBe(4);
    expect(s.commissionProposals.baseBlankUnconfiguredCount).toBe(3);
    expect(s.commissionProposals.overrideProposalsInactiveCount).toBe(1);
    expect(s.commissionProposals.activeCommissionRulesCreated).toBe(0);
    expect(s.commissionProposals.pastCommissionsRecalculated).toBe(0);

    // 37 registros na agenda 31/12 (31 agendados + 6 bloqueios)
    expect(s.agenda.targetDates).toEqual(["2026-12-31"]);
    expect(s.agenda.totalUniqueRecords).toBe(37);
    expect(s.agenda.appointmentsCount).toBe(31);
    expect(s.agenda.blocksCount).toBe(6);
    expect(s.agenda.distinctCustomerIdsCount).toBe(22);
    expect(s.agenda.distinctProfessionalIdsCount).toBe(9);
    expect(s.agenda.distinctServiceIdsCount).toBe(14);
    expect(s.agenda.associatedCommandsCount).toBe(23);
    expect(s.agenda.associatedPackageRecordsCount).toBe(3);
    expect(s.agenda.appointmentsOutsideWeeklyScheduleCount).toBe(3);
    expect(s.agenda.overlappingPairsCount).toBe(3);
    expect(s.agenda.overlappingRecordsCount).toBe(5);
    expect(s.agenda.unprovenServiceLinkCount).toBe(0);
    expect(s.agenda.wallClockOffsetAdjustedCount).toBe(37);
    expect(s.agenda.confirmedPromotedCount).toBe(12);
    expect(s.commissionProposals.baseRateCounts).toEqual({"6000": 84, "5000": 35, "10000": 4, blank: 3});

    // Paridade 100% com o preflight de referência
    expect(s.preflightReferenceComparison.provided).toBe(true);
    expect(s.preflightReferenceComparison.matchesAllExpected).toBe(true);
    expect(s.preflightReferenceComparison.checks.length).toBe(7);
    expect(s.preflightReferenceComparison.checks.every((c) => c.matched)).toBe(
      true,
    );

    // Invariantes de segurança
    expect(s.safetyInvariants).toEqual({
      activatesProfessionalBookings: false,
      activatesInternalServices: false,
      createsAuthUsersOrInvitations: false,
      createsCommandsOrBilling: false,
      createsPaymentsOrLedger: false,
      createsStockMovements: false,
      createsFiscalDocumentsOrJobs: false,
      sendsCustomerNotifications: false,
      recalculatesPastCommissions: false,
      weakensLiveBookingValidation: false,
    });

    // ZERO PII em todo o relatório agregado serializado
    const serialized = JSON.stringify(s);
    for (const canary of files.bundle.catalogMeta.canaryPiiStrings) {
      expect(serialized).not.toContain(canary);
    }
  });

  it("reconhece domingo ISO 7 e bloqueia perda de registros e referência sem métricas", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05c-invalid-"));
    tempDirs.push(tmpDir);
    const files = await writeSynthetic05CFixturesToDir(tmpDir);
    const parsed = parseProfessionalSchedules05CPayload({records: [
      {legacyPersonId: "9001", days: [{dayOfWeekISO: 7, start1: "08:00", end1: "12:00", start2: "", end2: ""}]},
      {legacyPersonId: "9002", days: [{dayOfWeekISO: 8, start1: "08:00", end1: "12:00"}]},
      {legacyPersonId: "9003", days: [{dayOfWeekISO: 1, start1: "08:00", end1: "12:00", start2: "13:00", end2: "invalido"}]},
    ]});
    expect(parsed.intervals.map(row => row.weekday)).toEqual([0]);
    expect(parsed.invalidEntriesCount).toBe(2);
    await writeFile(files.agendaPath, JSON.stringify({records: [null, {id: "123", status: "Agendado"}]}));
    await writeFile(files.preflightRefPath, JSON.stringify({summary: {desconhecido: 0}}));
    const plan = await analyzeCutover05CFromDisk({agendaJsonPath: files.agendaPath, preflightReferenceJsonPath: files.preflightRefPath});
    expect(plan.summary.agenda.invalidRecordsCount).toBe(2);
    expect(plan.summary.preflightReferenceComparison.matchesAllExpected).toBe(false);
    expect(plan.summary.preflightReferenceComparison.checks).toEqual([]);
    expect(plan.summary.blockingErrors).toHaveLength(2);
  });

  it("exclui sexto tipo histórico 'Outros' e suporta envelopes planos/alternativos com sanitização HTML", () => {
    const pmRes = parsePaymentTypes05CPayload([
      { id: "1", nome: "Dinheiro" },
      { id: "2", nome: "PIX" },
      { id: "3", nome: "Outros (Legado)", historico: true },
    ]);
    expect(pmRes.paymentTypes).toHaveLength(2);
    expect(pmRes.excludedHistoricalOtherCount).toBe(1);

    const schedRes = parseProfessionalSchedules05CPayload({
      records: [
        {
          Pes_Codigo: "9001",
          dia_semana: "Quinta",
          entrada1: "08:00",
          saida1: "12:00",
          entrada2: "13:30",
          saida2: "18:00",
        },
        { Pes_Codigo: "9018", sem_jornada: true },
      ],
    });
    expect(schedRes.groups).toHaveLength(2);
    expect(schedRes.intervals).toHaveLength(2);

    const habRes = parseProfessionalServices05CPayload([
      {
        Pes_Codigo: "9001",
        Ser_Codigo: "8001",
        comissao: "60,0",
        senha: "secret-should-be-dropped",
      },
      { Pes_Codigo: "9001", Ser_Codigo: "8002", comissao: "" },
    ]);
    expect(habRes.links).toHaveLength(2);
    expect(habRes.links[0]!.commissionOverrideBps).toBe(6000);
    expect(habRes.links[1]!.commissionOverrideBps).toBeNull();
    expect(habRes.links[1]!.commissionOverrideWasBlank).toBe(true);

    const agendaRes = parseAgendaOperational05CPayload({
      timezone: "America/Cuiaba",
      parsed: {
        agendamentos: [
          {
            Age_Codigo: "777",
            Cliente_Codigo: "7001",
            Profissional_Codigo: "9001",
            Ser_Codigo: "8001",
            inicio: "2026-12-31T14:00:00-03:00",
            fim: "2026-12-31T15:00:00-03:00",
            status: "Agendado",
            confirmado: true,
            observacao: "<b>Cliente</b> pediu <i>escova lisa</i>",
            Com_Codigo: "55001",
            ExistePacote: "1",
          },
        ],
        bloqueios: [
          {
            Age_Codigo: "778",
            Profissional_Codigo: "9001",
            inicio: "2026-12-31T12:00:00-03:00",
            fim: "2026-12-31T13:00:00-03:00",
            motivo: "<span>Almoço</span>",
          },
        ],
      },
    });
    expect(agendaRes.appointments).toHaveLength(1);
    expect(agendaRes.appointments[0]!.status).toBe("confirmed");
    expect(agendaRes.appointments[0]!.notes).toBe("Cliente pediu escova lisa");
    expect(agendaRes.appointments[0]!.hasLegacyPackage).toBe(true);
    expect(agendaRes.appointments[0]!.legacyPackageRef).toBe("pacote_legado");
    expect(agendaRes.blocks).toHaveLength(1);
    expect(agendaRes.blocks[0]!.reason).toBe("Almoço");
  });
});

describe("05C — Guardrails da CLI local", () => {
  it("recusa apply sem --confirm-local-write, recusa apply --offline e recusa banco remoto", async () => {
    expect(() =>
      parseCli05CArgs([
        "--mode",
        "apply",
        "--org",
        "escovato-ensaio",
        "--location",
        "matriz",
        "--agenda",
        "x.json",
      ]),
    ).toThrow(/confirm-local-write/);

    expect(() =>
      parseCli05CArgs([
        "--mode",
        "apply",
        "--offline",
        "--confirm-local-write",
        "--org",
        "escovato-ensaio",
        "--location",
        "matriz",
        "--agenda",
        "x.json",
      ]),
    ).toThrow(/offline/i);

    await expect(
      runMigration05CCli(
        [
          "--mode",
          "dry-run",
          "--org",
          "escovato",
          "--location",
          "matriz",
          "--agenda",
          "x.json",
          "--database-url",
          "postgresql://user:pass@ep-cool-neon.us-east-2.aws.neon.tech/neondb?sslmode=require",
        ],
        {},
      ),
    ).rejects.toThrow(/PostgreSQL local isolado/);
  });

  it("executa dry-run offline pela CLI com saída 100% agregada e zero PII", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05c-cli-"));
    tempDirs.push(tmpDir);
    const files = await writeSynthetic05CFixturesToDir(tmpDir);
    const outReport = path.join(tmpDir, "report.json");

    const res = await runMigration05CCli([
      "--mode",
      "dry-run",
      "--offline",
      "--org",
      "escovato-ensaio",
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
      "--services-commissions",
      files.servicesCommissionsPath,
      "--output-report",
      outReport,
    ]);

    expect(res.exitCode).toBe(0);
    expect(res.output?.wroteToDatabase).toBe(false);
    expect(res.output?.previewSummary?.agenda.totalUniqueRecords).toBe(37);
    for (const canary of buildSynthetic05CFixtures().catalogMeta.canaryPiiStrings) {
      expect(res.stdout).not.toContain(canary);
    }
  });
});
