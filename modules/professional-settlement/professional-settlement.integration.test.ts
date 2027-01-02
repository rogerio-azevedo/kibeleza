import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import {
  appointments,
  commandPayments,
  commands,
  commissionEntries,
  commissionPayouts,
  commissionRules,
  customerProfiles,
  financialAccounts,
  fiscalDocuments,
  ledgerEntries,
  locationOperatingHours,
  locations,
  memberships,
  organizationCommissionSettings,
  organizations,
  paymentMethods,
  persons,
  products,
  professionalAdvanceInstallments,
  professionalAdvances,
  professionalConsumptionDebits,
  professionalProfiles,
  professionalServices,
  professionalSettlementAdjustments,
  professionalSettlementDeductions,
  professionalWeeklySchedules,
  receivables,
  roleAssignments,
  services,
  staffLocationLinks,
  staffMembers,
  tipPayoutEntries,
  user,
} from "@/db/schema";
import { isDomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import {
  createAppointment,
  getDayAgendaBoard,
} from "@/modules/appointments/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  addCommandItem,
  getCommandDetail,
  listLocationCommandsPage,
  openCommand,
} from "@/modules/commands/service";
import { upsertPersonCommercialCondition } from "@/modules/commercial-conditions/service";
import {
  closeCommandCheckout,
  getFinanceDashboard,
  refundClosedCommand,
} from "@/modules/finance/service";
import { recordCommandPayment } from "@/modules/payments/service";
import { getOwnAgenda } from "@/modules/professional-portal/service";
import { getCommissionsReport } from "@/modules/commissions/service";
import {
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { getFortnightKeyForDate, nextFortnightKey, parseFortnightKey } from "./engine";
import {
  cancelProfessionalAdvance,
  confirmFortnightlySettlement,
  createProfessionalAdvance,
  createProfessionalSettlementAdjustment,
  getProfessionalSettlementWorkspace,
  previewFortnightlySettlement,
  reverseFortnightlySettlement,
} from "./service";

async function seed04JFixture(suffix: string) {
  const db = getDb();
  const [org] = await db
    .insert(organizations)
    .values({ slug: `salao-04j-${suffix}`, name: `Salão Sintético ${suffix}` })
    .returning();
  const [loc] = await db
    .insert(locations)
    .values({
      organizationId: org!.id,
      slug: `unidade-${suffix}`,
      name: `Unidade ${suffix}`,
      timezone: "America/Cuiaba",
    })
    .returning();

  const ownerUserId = `u-owner-${suffix}`;
  const recepUserId = `u-recep-${suffix}`;
  const profAUserId = `u-profa-${suffix}`;
  const profBUserId = `u-profb-${suffix}`;

  await db.insert(user).values([
    { id: ownerUserId, name: "Gestora Teste", email: `owner-${suffix}@exemplo.local` },
    { id: recepUserId, name: "Recepção Teste", email: `recep-${suffix}@exemplo.local` },
    { id: profAUserId, name: "Executora Ana", email: `profa-${suffix}@exemplo.local` },
    { id: profBUserId, name: "Consumidora Bia", email: `profb-${suffix}@exemplo.local` },
  ]);

  const [mOwner, mRecep, mProfA, mProfB] = await db
    .insert(memberships)
    .values([
      {
        userId: ownerUserId,
        organizationId: org!.id,
        locationId: loc!.id,
        scopeType: "location",
        status: "active",
      },
      {
        userId: recepUserId,
        organizationId: org!.id,
        locationId: loc!.id,
        scopeType: "location",
        status: "active",
      },
      {
        userId: profAUserId,
        organizationId: org!.id,
        locationId: loc!.id,
        scopeType: "location",
        status: "active",
      },
      {
        userId: profBUserId,
        organizationId: org!.id,
        locationId: loc!.id,
        scopeType: "location",
        status: "active",
      },
    ])
    .returning();

  await db.insert(roleAssignments).values([
    { organizationId: org!.id, locationId: loc!.id, membershipId: mOwner!.id, roleCode: "proprietario" },
    { organizationId: org!.id, locationId: loc!.id, membershipId: mRecep!.id, roleCode: "recepcionista" },
    { organizationId: org!.id, locationId: loc!.id, membershipId: mProfA!.id, roleCode: "profissional" },
    { organizationId: org!.id, locationId: loc!.id, membershipId: mProfB!.id, roleCode: "profissional" },
  ]);

  const [custPerson, profAPerson, profBPerson] = await db
    .insert(persons)
    .values([
      {
        organizationId: org!.id,
        fullName: "Cliente Clara",
        fullNameNormalized: "cliente clara",
        phoneRaw: "(65) 99910-1001",
        phoneE164: "+5565999101001",
      },
      {
        organizationId: org!.id,
        userId: profAUserId,
        fullName: "Executora Ana",
        fullNameNormalized: "executora ana",
        phoneRaw: "(65) 99910-2001",
        phoneE164: "+5565999102001",
      },
      {
        organizationId: org!.id,
        userId: profBUserId,
        fullName: "Consumidora Bia",
        fullNameNormalized: "consumidora bia",
        phoneRaw: "(65) 99910-2002",
        phoneE164: "+5565999102002",
      },
    ])
    .returning();

  const [cust] = await db
    .insert(customerProfiles)
    .values({
      organizationId: org!.id,
      personId: custPerson!.id,
      originLocationId: loc!.id,
    })
    .returning();

  const [staffA, staffB] = await db
    .insert(staffMembers)
    .values([
      { organizationId: org!.id, personId: profAPerson!.id, jobTitle: "Cabeleireira" },
      { organizationId: org!.id, personId: profBPerson!.id, jobTitle: "Manicure" },
    ])
    .returning();

  await db.insert(staffLocationLinks).values([
    { organizationId: org!.id, staffMemberId: staffA!.id, locationId: loc!.id },
    { organizationId: org!.id, staffMemberId: staffB!.id, locationId: loc!.id },
  ]);

  const [profA, profB] = await db
    .insert(professionalProfiles)
    .values([
      {
        organizationId: org!.id,
        personId: profAPerson!.id,
        staffMemberId: staffA!.id,
        displayName: "Executora Ana",
        acceptsBookings: true,
      },
      {
        organizationId: org!.id,
        personId: profBPerson!.id,
        staffMemberId: staffB!.id,
        displayName: "Consumidora Bia",
        acceptsBookings: true,
      },
    ])
    .returning();

  // Horários de funcionamento e jornada semanal para todos os dias (0..6)
  for (let wd = 0; wd <= 6; wd += 1) {
    await db.insert(locationOperatingHours).values({
      organizationId: org!.id,
      locationId: loc!.id,
      weekday: wd,
      startMinute: 480,
      endMinute: 1200,
    });
    await db.insert(professionalWeeklySchedules).values([
      {
        organizationId: org!.id,
        locationId: loc!.id,
        professionalProfileId: profA!.id,
        weekday: wd,
        startMinute: 480,
        endMinute: 1200,
      },
      {
        organizationId: org!.id,
        locationId: loc!.id,
        professionalProfileId: profB!.id,
        weekday: wd,
        startMinute: 480,
        endMinute: 1200,
      },
    ]);
  }

  const [service] = await db
    .insert(services)
    .values({
      organizationId: org!.id,
      name: "Escova Modelada",
      nameNormalized: "escova modelada",
      durationMinutes: 60,
      priceCents: 10000, // R$ 100,00
      bookable: true,
    })
    .returning();

  await db.insert(professionalServices).values([
    {
      organizationId: org!.id,
      locationId: loc!.id,
      professionalProfileId: profA!.id,
      serviceId: service!.id,
    },
    {
      organizationId: org!.id,
      locationId: loc!.id,
      professionalProfileId: profB!.id,
      serviceId: service!.id,
    },
  ]);

  const [product] = await db
    .insert(products)
    .values({
      organizationId: org!.id,
      name: "Máscara Capilar",
      nameNormalized: "mascara capilar",
      purpose: "resale",
      priceCents: 8000,
    })
    .returning();

  await db.insert(organizationCommissionSettings).values({
    organizationId: org!.id,
    calculationBase: "net_service",
    recognitionPolicy: "on_close",
  });

  await db.insert(commissionRules).values({
    organizationId: org!.id,
    scopeType: "service_default",
    serviceId: service!.id,
    ruleKind: "percentage",
    rateBps: 5000, // 50%
    effectiveFrom: "2020-01-01",
    status: "active",
  });

  const [bankAcc] = await db
    .insert(financialAccounts)
    .values({
      organizationId: org!.id,
      locationId: loc!.id,
      name: "Conta Bancária Teste",
      accountType: "bank_account",
      status: "active",
    })
    .returning();

  const [pixMethod, creditMethod] = await db
    .insert(paymentMethods)
    .values([
      {
        organizationId: org!.id,
        locationId: loc!.id,
        name: "PIX Teste",
        methodType: "pix",
        destinationLabel: "Conta Bancária Teste",
        destinationAccountId: bankAcc!.id,
        requiresOpenCashSession: false,
        acceptsCardBrand: false,
        allowedBrands: [],
        maxInstallments: 1,
        defaultSettlementDays: 0,
        defaultFeeBps: 0,
        effectiveFrom: "2020-01-01",
      },
      {
        organizationId: org!.id,
        locationId: loc!.id,
        name: "Fiado / A Prazo",
        methodType: "credit_receivable",
        destinationLabel: "Conta Bancária Teste",
        destinationAccountId: bankAcc!.id,
        requiresOpenCashSession: false,
        acceptsCardBrand: false,
        allowedBrands: [],
        maxInstallments: 3,
        defaultSettlementDays: 30,
        defaultFeeBps: 0,
        effectiveFrom: "2020-01-01",
      },
    ])
    .returning();

  const sessionExpiresAt = new Date(Date.now() + 86_400_000);
  const ownerActor: AuthenticatedActor = {
    userId: ownerUserId,
    email: `owner-${suffix}@exemplo.local`,
    name: "Gestora Teste",
    accountStatus: "active",
    sessionId: `sess-owner-${suffix}`,
    sessionExpiresAt,
  };
  const recepActor: AuthenticatedActor = {
    userId: recepUserId,
    email: `recep-${suffix}@exemplo.local`,
    name: "Recepção Teste",
    accountStatus: "active",
    sessionId: `sess-recep-${suffix}`,
    sessionExpiresAt,
  };
  const profAActor: AuthenticatedActor = {
    userId: profAUserId,
    email: `profa-${suffix}@exemplo.local`,
    name: "Executora Ana",
    accountStatus: "active",
    sessionId: `sess-profa-${suffix}`,
    sessionExpiresAt,
  };
  const profBActor: AuthenticatedActor = {
    userId: profBUserId,
    email: `profb-${suffix}@exemplo.local`,
    name: "Consumidora Bia",
    accountStatus: "active",
    sessionId: `sess-profb-${suffix}`,
    sessionExpiresAt,
  };

  return {
    org: org!,
    loc: loc!,
    custPerson: custPerson!,
    cust: cust!,
    profAPerson: profAPerson!,
    profBPerson: profBPerson!,
    profA: profA!,
    profB: profB!,
    service: service!,
    product: product!,
    bankAcc: bankAcc!,
    pixMethod: pixMethod!,
    creditMethod: creditMethod!,
    ownerActor,
    recepActor,
    profAActor,
    profBActor,
  };
}

describe("Integração Plano 04J — consumo profissional, abatimento, adiantamentos e acerto quinzenal", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  it("agenda + comanda consumo profissional (50% desc via 04K): não duplica pessoa, separa da receita e suporta pagamento normal vs descontar da comissão", async () => {
    const f = await seed04JFixture("fluxo");
    const db = getDb();
    const todayIso = getTodayIsoInTimeZone("America/Cuiaba");

    // Configura 50% de desconto permanente e Somente comissão OFF na ficha da Profissional B (consumidora)
    await upsertPersonCommercialCondition({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        personId: f.profBPerson.id,
        permanentDiscountBps: 5000,
        commissionOnly: false,
        reason: "Política sintética de consumo da equipe (50%)",
      },
    });

    const personsBefore = await db
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.organizationId, f.org.id));
    const customersBefore = await db
      .select({ id: customerProfiles.id })
      .from(customerProfiles)
      .where(eq(customerProfiles.organizationId, f.org.id));

    // 1) Bloqueia auto-atendimento (consumidor == executor) na agenda
    await expect(
      createAppointment({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          appointmentKind: "professional_consumption",
          consumerProfessionalProfileId: f.profB.id,
          professionalProfileId: f.profB.id,
          serviceId: f.service.id,
          date: todayIso,
          startTime: "09:00",
        },
      }),
    ).rejects.toThrow(/não pode ser o mesmo profissional executor/i);

    // 2) Agenda consumo profissional da Bia executada pela Ana (09:00)
    const { appointment } = await createAppointment({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        appointmentKind: "professional_consumption",
        consumerProfessionalProfileId: f.profB.id,
        professionalProfileId: f.profA.id,
        serviceId: f.service.id,
        date: todayIso,
        startTime: "09:00",
      },
    });

    expect(appointment.appointmentKind).toBe("professional_consumption");
    expect(appointment.customerProfileId).toBeNull();
    expect(appointment.consumerProfessionalProfileId).toBe(f.profB.id);
    expect(appointment.customerName).toBe("Consumidora Bia");

    // Confirma que NENHUMA pessoa nem ficha de cliente foi duplicada!
    const personsAfter = await db
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.organizationId, f.org.id));
    const customersAfter = await db
      .select({ id: customerProfiles.id })
      .from(customerProfiles)
      .where(eq(customerProfiles.organizationId, f.org.id));
    expect(personsAfter).toHaveLength(personsBefore.length);
    expect(customersAfter).toHaveLength(customersBefore.length);

    // Aparece no quadro da agenda e na agenda própria da executora Ana
    const board = await getDayAgendaBoard({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      date: todayIso,
    });
    expect(board.appointments.some((a) => a.id === appointment.id)).toBe(true);
    expect(board.activeUnitProfessionals.map((p) => p.professionalProfileId)).toEqual(
      expect.arrayContaining([f.profA.id, f.profB.id]),
    );

    const ownAgendaAna = await getOwnAgenda({
      actor: f.profAActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      date: todayIso,
    });
    expect(ownAgendaAna.appointments).toHaveLength(1);
    expect(ownAgendaAna.appointments[0]?.customerName).toContain("Consumidora Bia");

    // 3) Abre comanda a partir do agendamento -> 04K aplica automaticamente 50% (R$ 100 -> R$ 50, executor R$ 25, salão R$ 25)
    const { command: cmd } = await openCommand({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        appointmentIds: [appointment.id],
      },
    });
    expect(cmd.commandKind).toBe("professional_consumption");
    expect(cmd.consumerProfessionalProfileId).toBe(f.profB.id);
    expect(cmd.netTotalCents).toBe(5000);

    // Lista padrão de comandas retorna SOMENTE clientes; filtro `professional_consumption` retorna consumo profissional
    const customerList = await listLocationCommandsPage({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
    });
    expect(customerList.items).toHaveLength(0);

    const consumptionList = await listLocationCommandsPage({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      filters: { commandKind: "professional_consumption" },
    });
    expect(consumptionList.items).toHaveLength(1);
    expect(consumptionList.items[0]?.id).toBe(cmd.id);

    // Bloqueia gorjeta, produto e auto-execução na comanda de consumo profissional
    await expect(
      addCommandItem({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: cmd.id,
        input: {
          expectedVersion: cmd.version,
          itemType: "tip",
          professionalProfileId: f.profA.id,
          unitPriceCents: 1000,
        },
      }),
    ).rejects.toThrow(/Gorjetas não são permitidas/i);

    await expect(
      addCommandItem({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: cmd.id,
        input: {
          expectedVersion: cmd.version,
          itemType: "product",
          productId: f.product.id,
          quantity: 1,
        },
      }),
    ).rejects.toThrow(/Produtos de revenda/i);

    // Bloqueia pagamento a prazo (credit_receivable) — deve usar "Descontar da comissão"
    await expect(
      recordCommandPayment({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: cmd.id,
        input: {
          expectedCommandVersion: cmd.version,
          paymentMethodId: f.creditMethod.id,
          appliedAmountCents: 5000,
          dueDate: todayIso,
        },
      }),
    ).rejects.toThrow(/Descontar da comissão/i);

    // 4) Fecha na modalidade "Descontar da comissão" (auto-realiza o serviço, cria débito único para Bia, ZERO caixa, ZERO fiscal, comissão R$ 25 para Ana)
    const closed = await closeCommandCheckout({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: cmd.id,
      input: {
        expectedCommandVersion: cmd.version,
        checkoutIdempotencyKey: "chk-cons-1",
        settlementMode: "commission_deduction",
      },
    });
    expect(closed.command.status).toBe("closed");
    expect(closed.command.consumptionSettlementMode).toBe("commission_deduction");
    const reportScope = { organizationSlug: f.org.slug, locationSlug: f.loc.slug,
      startDate: todayIso, endDate: todayIso };
    const managerReport = await getCommissionsReport({ ...reportScope, actor: f.ownerActor });
    expect(managerReport.entries.find(entry => entry.commandId === cmd.id)).toMatchObject({
      professionalProfileId: f.profA.id,
      consumer: { kind: "professional_consumption", name: "Consumidora Bia" },
      commissionCents: 2500,
    });
    const ownReport = await getCommissionsReport({ ...reportScope, actor: f.profAActor });
    expect(ownReport.entries.find(entry => entry.commandId === cmd.id)?.consumer).toBeUndefined();


    // Idempotência: retry com mesma chave não duplica débito nem comissão
    const retryClosed = await closeCommandCheckout({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: cmd.id,
      input: {
        expectedCommandVersion: cmd.version,
        checkoutIdempotencyKey: "chk-cons-1",
        settlementMode: "commission_deduction",
      },
    });
    expect(retryClosed.deduplicated).toBe(true);

    // Confirma efeitos exatos no banco
    const debits = await db
      .select()
      .from(professionalConsumptionDebits)
      .where(eq(professionalConsumptionDebits.organizationId, f.org.id));
    expect(debits).toHaveLength(1);
    expect(debits[0]).toMatchObject({
      professionalProfileId: f.profB.id, // CONSUMIDORA Bia!
      commandId: cmd.id,
      originalAmountCents: 5000,
      remainingAmountCents: 5000,
      status: "open",
    });

    const payRows = await db
      .select()
      .from(commandPayments)
      .where(eq(commandPayments.commandId, cmd.id));
    expect(payRows).toHaveLength(0);

    const ledgerRows = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.commandId, cmd.id));
    expect(ledgerRows).toHaveLength(0); // Sem entrada fictícia no caixa!

    const recRows = await db
      .select()
      .from(receivables)
      .where(eq(receivables.commandId, cmd.id));
    expect(recRows).toHaveLength(0);

    const fiscalRows = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, cmd.id));
    expect(fiscalRows).toHaveLength(0); // Sem emissão nem simulação fiscal!

    // Comissão da EXECUTORA Ana (R$ 25,00), NUNCA da Bia!
    const commRows = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.commandId, cmd.id));
    expect(commRows).toHaveLength(1);
    expect(commRows[0]).toMatchObject({
      professionalProfileId: f.profA.id,
      commissionCents: 2500,
      dueCents: 2500,
      commercialSalonShareCents: 2500,
      status: "due",
    });

    // 5) Segunda comanda de consumo profissional (walk-in) paga NORMALMENTE no PIX:
    // entra no banco real (affectsRevenue = false), NÃO infla receita de clientes, NÃO cria débito na comissão!
    const { command: cmdDirect } = await openCommand({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        commandKind: "professional_consumption",
        consumerProfessionalProfileId: f.profB.id,
      },
    });
    const cmdDirectWithSvc = await addCommandItem({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: cmdDirect.id,
      input: {
        expectedVersion: cmdDirect.version,
        itemType: "service",
        serviceId: f.service.id,
        professionalProfileId: f.profA.id,
        quantity: 1,
      },
    });
    expect(cmdDirectWithSvc.netTotalCents).toBe(5000);

    const payRes = await recordCommandPayment({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: cmdDirect.id,
      input: {
        expectedCommandVersion: cmdDirectWithSvc.version,
        paymentMethodId: f.pixMethod.id,
        appliedAmountCents: 5000,
      },
    });

    // Com pagamento lançado, NÃO pode fechar como "Descontar da comissão" (evita cobrança duplicada!)
    await expect(
      closeCommandCheckout({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: cmdDirect.id,
        input: {
          expectedCommandVersion: payRes.commandVersion,
          settlementMode: "commission_deduction",
        },
      }),
    ).rejects.toThrow(/Remova os pagamentos lançados/i);

    // Fecha pagamento normal (PIX)
    const closedDirect = await closeCommandCheckout({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: cmdDirect.id,
      input: {
        expectedCommandVersion: payRes.commandVersion,
        settlementMode: "standard_payment",
      },
    });
    expect(closedDirect.command.consumptionSettlementMode).toBe("direct_payment");

    // Continua havendo APENAS 1 débito (da comanda anterior, jamais da paga no PIX)
    const debitsAfterDirect = await db
      .select()
      .from(professionalConsumptionDebits)
      .where(eq(professionalConsumptionDebits.organizationId, f.org.id));
    expect(debitsAfterDirect).toHaveLength(1);

    // Financeiro gerencial: saldo bancário subiu R$ 50,00 reais, mas salesRevenueCents de clientes = R$ 0,00!
    const finance = await getFinanceDashboard({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
    });
    expect(finance.metrics?.salesRevenueCents).toBe(0);
    expect(finance.metrics?.availableCashAndBankCents).toBe(5000);
  });

  it("acerto quinzenal, adiantamentos parcelados com centavos, carry-forward sem negativo, digest drift, concorrência e estorno compensatório", async () => {
    const f = await seed04JFixture("acerto");
    const db = getDb();
    const todayIso = getTodayIsoInTimeZone("America/Cuiaba");
    const currentFn = getFortnightKeyForDate(todayIso);
    const nextFn = nextFortnightKey(currentFn);

    // 1) Adiantamento de R$ 100,00 em 3x para Bia saindo da conta bancária (1 única saída real no razão)
    const { advance } = await createProfessionalAdvance({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        professionalProfileId: f.profB.id,
        totalAmountCents: 10000,
        installmentsCount: 3,
        firstFortnightKey: currentFn,
        disbursementDate: todayIso,
        financialAccountId: f.bankAcc.id,
        reason: "Adiantamento sintético 3x",
        idempotencyKey: "adv-bia-1",
      },
    });
    expect(advance.installments.map((i) => i.amountCents)).toEqual([3333, 3333, 3334]);
    expect(advance.ledgerEntryId).toBeTruthy();

    // Idempotência: retry não cria segunda saída no banco
    const retryAdv = await createProfessionalAdvance({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        professionalProfileId: f.profB.id,
        totalAmountCents: 10000,
        installmentsCount: 3,
        firstFortnightKey: currentFn,
        disbursementDate: todayIso,
        financialAccountId: f.bankAcc.id,
        reason: "Adiantamento sintético 3x",
        idempotencyKey: "adv-bia-1",
      },
    });
    expect(retryAdv.deduplicated).toBe(true);
    const advLedgers = await db
      .select()
      .from(ledgerEntries)
      .where(
        and(
          eq(ledgerEntries.organizationId, f.org.id),
          eq(ledgerEntries.entryType, "professional_advance"),
        ),
      );
    expect(advLedgers).toHaveLength(1);
    expect(advLedgers[0]?.signedAmountCents).toBe(-10000);
    expect(advLedgers[0]?.affectsRevenue).toBe(false);

    // 2) Gera consumo profissional da Bia (R$ 50,00 com 50% desc) executado pela Ana -> débito R$ 50,00 para Bia
    await upsertPersonCommercialCondition({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        personId: f.profBPerson.id,
        permanentDiscountBps: 5000,
        commissionOnly: false,
        reason: "Desconto equipe 50%",
      },
    });
    const { command: consCmd } = await openCommand({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { commandKind: "professional_consumption", consumerProfessionalProfileId: f.profB.id },
    });
    const consCmd2 = await addCommandItem({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: consCmd.id,
      input: {
        expectedVersion: consCmd.version,
        itemType: "service",
        serviceId: f.service.id,
        professionalProfileId: f.profA.id,
        quantity: 1,
      },
    });
    await closeCommandCheckout({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: consCmd.id,
      input: {
        expectedCommandVersion: consCmd2.version,
        settlementMode: "commission_deduction",
      },
    });

    // 3) Bia atende uma cliente (serviço R$ 100 -> comissão R$ 50 + gorjeta R$ 10 = R$ 60 disponíveis!)
    // Total devido por Bia nesta quinzena = R$ 50,00 (consumo) + R$ 33,33 (1ª parcela) = R$ 83,33 > R$ 60,00!
    // Resultado esperado: líquido = R$ 0,00 (nunca negativo!), consumo R$ 50,00 quitado, parcela 1 abatida em R$ 10,00 (carrega R$ 23,33)!
    const { command: custCmd } = await openCommand({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { customerProfileId: f.cust.id },
    });
    const c1 = await addCommandItem({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: custCmd.id,
      input: {
        expectedVersion: custCmd.version,
        itemType: "service",
        serviceId: f.service.id,
        professionalProfileId: f.profB.id,
        quantity: 1,
      },
    });
    const c2 = await addCommandItem({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: custCmd.id,
      input: {
        expectedVersion: c1.version,
        itemType: "tip",
        professionalProfileId: f.profB.id,
        unitPriceCents: 1000,
      },
    });
    const pCust = await recordCommandPayment({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: custCmd.id,
      input: {
        expectedCommandVersion: c2.version,
        paymentMethodId: f.pixMethod.id,
        appliedAmountCents: 11000,
      },
    });
    await closeCommandCheckout({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: custCmd.id,
      input: { expectedCommandVersion: pCust.commandVersion },
    });

    // Ajustes de sinais opostos não se escondem na visão resumida.
    for (const adjustmentKind of ["manual_credit", "manual_debit"] as const) {
      await createProfessionalSettlementAdjustment({
        actor: f.ownerActor, organizationSlug: f.org.slug, locationSlug: f.loc.slug,
        input: { professionalProfileId: f.profB.id, adjustmentKind, amountCents:200,
          occurredDate:todayIso, reason:"Ajuste sintético para validar resumo separado" },
      });
    }
    // Prévia da Bia nesta quinzena
    const preview = await previewFortnightlySettlement({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { professionalProfileId: f.profB.id, fortnightKey: currentFn },
    });
    expect(preview.canConfirm).toBe(true);
    expect(preview.totalCommissionCents).toBe(5000);
    expect(preview.totalTipsCents).toBe(1000);
    expect(preview.totalConsumptionDeductionsCents).toBe(5000);
    expect(preview.totalAdvanceDeductionsCents).toBe(1000);
    expect(preview.totalPayoutCents).toBe(0); // Nunca negativo!
    expect(preview.carryForwardDebtCents).toBe(2333); // R$ 33,33 - R$ 10,00
    expect(preview.futureAdvanceInstallmentsCents).toBe(6667); // 3333 + 3334 futuras
    // A mesma base, sem paginação ou atribuição indevida de abatimentos ao executor.
    const fn = parseFortnightKey(currentFn);
    const reportParams = { actor: f.ownerActor, organizationSlug: f.org.slug, locationSlug: f.loc.slug,
      period: "custom" as const, startDate: fn.startDate, endDate: fn.endDate, pageSize: 25 as const };
    const getSummary = async () => (await getCommissionsReport(reportParams)).byProfessional.find(p => p.professionalProfileId === f.profB.id)?.settlementSummary;
    expect(await getSummary()).toEqual({ consumptionCents: 5000, adjustmentDebitCents: 200, advanceCents: 1000, netCents: 0, otherCreditsCents: 1200 });
    const partial = await getCommissionsReport({...reportParams, startDate: todayIso, endDate: todayIso});
    expect(partial.byProfessional.every(p => p.settlementSummary === undefined)).toBe(true);


    // 4) Rejeita digest desatualizado (409 CONFLICT)
    await expect(
      confirmFortnightlySettlement({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          professionalProfileId: f.profB.id,
          fortnightKey: currentFn,
          previewDigest: "0000000000000000000000000000000000000000000000000000000000000000",
        },
      }),
    ).rejects.toThrow(/mudaram após a prévia/i);

    // 5) Concorrência real: duas confirmações simultâneas com chaves distintas -> apenas 1 vence!
    const race = await Promise.allSettled([
      confirmFortnightlySettlement({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          professionalProfileId: f.profB.id,
          fortnightKey: currentFn,
          previewDigest: preview.previewDigest,
          idempotencyKey: "race-k1",
          paymentReference: "ACERTO-Q1",
        },
      }),
      confirmFortnightlySettlement({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          professionalProfileId: f.profB.id,
          fortnightKey: currentFn,
          previewDigest: preview.previewDigest,
          idempotencyKey: "race-k2",
          paymentReference: "ACERTO-Q1",
        },
      }),
    ]);
    const fulfilled = race.filter((r) => r.status === "fulfilled");
    const rejected = race.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const settlementId = fulfilled[0]!.value.settlement.id;
    expect(await getSummary()).toEqual({ consumptionCents: 5000, adjustmentDebitCents: 200, advanceCents: 1000, netCents: 0, otherCreditsCents: 1200 });


    // Adiantamento já teve parcela parcialmente abatida -> NÃO pode mais cancelar!
    await expect(
      cancelProfessionalAdvance({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: { advanceId: advance.id, reason: "Tentativa indevida" },
      }),
    ).rejects.toThrow(/já possui parcela abatida/i);

    // 6) Verifica carry-forward na PRÓXIMA quinzena (`nextFn`):
    // Bia ganha R$ 100 de comissão em `nextFn`; precisa abater R$ 23,33 (saldo carregado da parcela 1) + R$ 33,33 (parcela 2) = R$ 56,66 -> líquido = R$ 43,34!
    const [nextFnDate] = [
      `${nextFn.slice(0, 7)}-${nextFn.endsWith("Q1") ? "05" : "20"}`,
    ];
    // Cria comissão direta na próxima quinzena para Bia (simulando atendimento fechado em nextFn)
    const [dummyCmd] = await db
      .insert(commands)
      .values({
        organizationId: f.org.id,
        locationId: f.loc.id,
        commandNumber: 999,
        commandKind: "customer",
        customerProfileId: f.cust.id,
        originType: "walk_in",
        status: "closed",
        financialStatus: "settled",
        subtotalServicesCents: 20000,
        grossSubtotalCents: 20000,
        netTotalCents: 20000,
      })
      .returning();
    const { commandItems } = await import("@/db/schema");
    const [dummyItem] = await db
      .insert(commandItems)
      .values({
        organizationId: f.org.id,
        locationId: f.loc.id,
        commandId: dummyCmd!.id,
        itemType: "service",
        originType: "manual",
        serviceId: f.service.id,
        professionalProfileId: f.profB.id,
        descriptionSnapshot: "Escova Modelada",
        professionalNameSnapshot: "Consumidora Bia",
        quantity: 2,
        unitPriceCents: 10000,
        grossAmountCents: 20000,
        netAmountCents: 20000,
      })
      .returning();
    await db.insert(commissionEntries).values({
      organizationId: f.org.id,
      locationId: f.loc.id,
      commandId: dummyCmd!.id,
      commandItemId: dummyItem!.id,
      professionalProfileId: f.profB.id,
      serviceId: f.service.id,
      entryKind: "original",
      commandNumberSnapshot: 999,
      serviceNameSnapshot: "Escova Modelada",
      professionalNameSnapshot: "Consumidora Bia",
      quantitySnapshot: 2,
      grossServiceCents: 20000,
      calculationBaseCents: 20000,
      calculationBasePolicy: "net_service",
      ruleScopeSnapshot: "service_default",
      ruleKindSnapshot: "percentage",
      rateBpsSnapshot: 5000,
      recognitionPolicySnapshot: "on_close",
      commissionCents: 10000,
      dueCents: 10000,
      status: "due",
      occurredDate: nextFnDate,
      closedAt: new Date(),
    });

    const nextPreview = await previewFortnightlySettlement({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { professionalProfileId: f.profB.id, fortnightKey: nextFn },
    });
    expect(nextPreview.totalCommissionCents).toBe(10000);
    expect(nextPreview.totalAdvanceDeductionsCents).toBe(2333 + 3333);
    expect(nextPreview.totalPayoutCents).toBe(10000 - 5666);
    expect(nextPreview.carryForwardDebtCents).toBe(0);
    expect(nextPreview.futureAdvanceInstallmentsCents).toBe(3334); // Parcela 3 permanece futura!

    // 7) Estorno da comanda de consumo JÁ abatida em acerto confirmado gera CRÉDITO COMPENSATÓRIO sem mutar acerto passado!
    const consCmdClosed = await getCommandDetail({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: consCmd.id,
    });
    await refundClosedCommand({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: consCmd.id,
      input: {
        expectedCommandVersion: consCmdClosed.version,
        reason: "Serviço de consumo cancelado após acerto",
      },
    });
    const compCredits = await db
      .select()
      .from(professionalSettlementAdjustments)
      .where(and(eq(professionalSettlementAdjustments.organizationId, f.org.id),
        eq(professionalSettlementAdjustments.adjustmentKind, "consumption_refund_credit")));
    expect(compCredits).toHaveLength(1);
    expect(compCredits[0]).toMatchObject({
      professionalProfileId: f.profB.id,
      adjustmentKind: "consumption_refund_credit",
      signedAmountCents: 5000,
      status: "open",
    });

    // 8) Estorno do acerto quinzenal confirmado restaura comissão, gorjeta, parcelas e anula o crédito compensatório aberto!
    await reverseFortnightlySettlement({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { payoutId: settlementId, reason: "Correção gerencial de fechamento" },
    });

    const [reversedPayout] = await db
      .select()
      .from(commissionPayouts)
      .where(eq(commissionPayouts.id, settlementId));
    expect(reversedPayout?.status).toBe("reversed");

    const instsAfterReverse = await db
      .select()
      .from(professionalAdvanceInstallments)
      .where(eq(professionalAdvanceInstallments.advanceId, advance.id));
    expect(instsAfterReverse.every((i) => i.deductedCents === 0 && i.status === "open")).toBe(true);

    // Agora que nenhuma parcela está abatida, cancelar o adiantamento volta a ser permitido e restaura o saldo bancário!
    await cancelProfessionalAdvance({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { advanceId: advance.id, reason: "Cancelamento após estorno do acerto" },
    });
    const [advCancelled] = await db
      .select()
      .from(professionalAdvances)
      .where(eq(professionalAdvances.id, advance.id));
    expect(advCancelled?.status).toBe("cancelled");
  });

  it("preserva proteção de corte legado (pré-16/12 pago + 16-31/12 retido) e isola permissões e tenants", async () => {
    const fA = await seed04JFixture("tenant-a");
    const fB = await seed04JFixture("tenant-b");
    const db = getDb();
    const { commandItems } = await import("@/db/schema");

    // 1) Cria comissão legada retida (16-31/12/2026) para Profissional A no Tenant A
    const [legCmd] = await db
      .insert(commands)
      .values({
        organizationId: fA.org.id,
        locationId: fA.loc.id,
        commandNumber: 500,
        commandKind: "customer",
        customerProfileId: fA.cust.id,
        isLegacyImport: true,
        legacyCommandCode: "170000500",
        originType: "walk_in",
        status: "closed",
        financialStatus: "settled",
        subtotalServicesCents: 10000,
        grossSubtotalCents: 10000,
        netTotalCents: 10000,
      })
      .returning();
    const [legItem] = await db
      .insert(commandItems)
      .values({
        organizationId: fA.org.id,
        locationId: fA.loc.id,
        commandId: legCmd!.id,
        itemType: "service",
        originType: "manual",
        serviceId: fA.service.id,
        professionalProfileId: fA.profA.id,
        descriptionSnapshot: "Escova Legada",
        professionalNameSnapshot: "Executora Ana",
        quantity: 1,
        unitPriceCents: 10000,
        grossAmountCents: 10000,
        netAmountCents: 10000,
      })
      .returning();
    await db.insert(commissionEntries).values({
      organizationId: fA.org.id,
      locationId: fA.loc.id,
      commandId: legCmd!.id,
      commandItemId: legItem!.id,
      professionalProfileId: fA.profA.id,
      serviceId: fA.service.id,
      entryKind: "original",
      commandNumberSnapshot: 500,
      serviceNameSnapshot: "Escova Legada",
      professionalNameSnapshot: "Executora Ana",
      quantitySnapshot: 1,
      grossServiceCents: 10000,
      calculationBaseCents: 10000,
      calculationBasePolicy: "net_service",
      ruleScopeSnapshot: "service_default",
      ruleKindSnapshot: "percentage",
      rateBpsSnapshot: 5000,
      recognitionPolicySnapshot: "on_close",
      commissionCents: 5000,
      dueCents: 5000,
      status: "due",
      isLegacyImport: true,
      occurredDate: "2026-12-20",
      closedAt: new Date("2026-12-20T15:00:00Z"),
    });

    const legacyPreview = await previewFortnightlySettlement({
      actor: fA.ownerActor,
      organizationSlug: fA.org.slug,
      locationSlug: fA.loc.slug,
      input: {
        professionalProfileId: fA.profA.id,
        fortnightKey: "2026-12-Q2",
      },
    });
    expect(legacyPreview.canConfirm).toBe(false);
    expect(legacyPreview.legacyDueHeldCount).toBe(1);
    expect(legacyPreview.legacyDueHeldCents).toBe(5000);

    await expect(
      confirmFortnightlySettlement({
        actor: fA.ownerActor,
        organizationSlug: fA.org.slug,
        locationSlug: fA.loc.slug,
        input: {
          professionalProfileId: fA.profA.id,
          fortnightKey: "2026-12-Q2",
          previewDigest: legacyPreview.previewDigest,
        },
      }),
    ).rejects.toThrow(/legadas retidas/i);

    // 2) RBAC estrito: Recepção e Profissional são bloqueados em acerto e adiantamentos (403)
    for (const actor of [fA.recepActor, fA.profAActor]) {
      try {
        await getProfessionalSettlementWorkspace({
          actor,
          organizationSlug: fA.org.slug,
          locationSlug: fA.loc.slug,
        });
        expect.unreachable("Deveria bloquear acesso sem commissions:view_all");
      } catch (err) {
        expect(isDomainError(err) && err.code === "FORBIDDEN").toBe(true);
      }

      try {
        await createProfessionalAdvance({
          actor,
          organizationSlug: fA.org.slug,
          locationSlug: fA.loc.slug,
          input: {
            professionalProfileId: fA.profA.id,
            totalAmountCents: 5000,
            installmentsCount: 1,
            firstFortnightKey: "2027-01-Q1",
            disbursementDate: "2027-01-05",
            reason: "Tentativa sem permissão",
          },
        });
        expect.unreachable("Deveria bloquear adiantamento sem commissions:payout_manage");
      } catch (err) {
        expect(isDomainError(err) && err.code === "FORBIDDEN").toBe(true);
      }
    }

    // 3) Isolamento multi-tenant: Gestor do Tenant B não pode gerar prévia ou adiantamento de profissional do Tenant A
    await expect(
      previewFortnightlySettlement({
        actor: fB.ownerActor,
        organizationSlug: fB.org.slug,
        locationSlug: fB.loc.slug,
        input: {
          professionalProfileId: fA.profA.id,
          fortnightKey: "2027-01-Q1",
        },
      }),
    ).rejects.toThrow(/não encontrado/i);

    await expect(
      createProfessionalAdvance({
        actor: fB.ownerActor,
        organizationSlug: fB.org.slug,
        locationSlug: fB.loc.slug,
        input: {
          professionalProfileId: fA.profA.id,
          totalAmountCents: 5000,
          installmentsCount: 1,
          firstFortnightKey: "2027-01-Q1",
          disbursementDate: "2027-01-05",
          reason: "Tentativa cross-tenant",
        },
      }),
    ).rejects.toThrow(/não encontrado|inativo/i);

    // Verifica que nenhuma dedução espúria foi criada
    const deds = await db.select().from(professionalSettlementDeductions);
    expect(deds).toHaveLength(0);
    const tips = await db.select().from(tipPayoutEntries);
    expect(tips).toHaveLength(0);
    const appts = await db.select().from(appointments);
    expect(appts).toHaveLength(0);
  });
});
