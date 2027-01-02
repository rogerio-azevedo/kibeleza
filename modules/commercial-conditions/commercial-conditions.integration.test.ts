import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import {
  auditEvents,
  commissionEntries,
  commissionRules,
  customerProfiles,
  financialAccounts,
  locations,
  memberships,
  organizationCommissionSettings,
  organizations,
  paymentMethods,
  personCommercialConditionRevisions,
  persons,
  products,
  professionalProfiles,
  professionalServices,
  roleAssignments,
  services,
  staffLocationLinks,
  staffMembers,
  user,
} from "@/db/schema";
import { isDomainError } from "@/lib/errors";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  addCommandItem,
  getCommandDetail,
  openCommand,
  revalidateCommandCommercialConditions,
  updateCommandGlobalDiscount,
  updateCommandItem,
} from "@/modules/commands/service";
import { recalculateCommissions } from "@/modules/commissions/recalculation";
import { closeCommandCheckout } from "@/modules/finance/service";
import { recordCommandPayment } from "@/modules/payments/service";
import {
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import {
  getPersonCommercialCondition,
  previewCommandCommercialItem,
  upsertPersonCommercialCondition,
} from "./service";

async function seedFixture(suffix: string) {
  const db = getDb();
  const [org] = await db
    .insert(organizations)
    .values({ slug: `salao-04k-${suffix}`, name: `Salão Sintético ${suffix}` })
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
  const profUserId = `u-prof-${suffix}`;
  await db.insert(user).values([
    { id: ownerUserId, name: "Gestora Teste", email: `owner-${suffix}@exemplo.local` },
    { id: recepUserId, name: "Recepção Teste", email: `recep-${suffix}@exemplo.local` },
    { id: profUserId, name: "Profissional Teste", email: `prof-${suffix}@exemplo.local` },
  ]);

  const [mOwner] = await db
    .insert(memberships)
    .values({
      userId: ownerUserId,
      organizationId: org!.id,
      locationId: loc!.id,
      scopeType: "location",
      status: "active",
    })
    .returning();
  const [mRecep] = await db
    .insert(memberships)
    .values({
      userId: recepUserId,
      organizationId: org!.id,
      locationId: loc!.id,
      scopeType: "location",
      status: "active",
    })
    .returning();
  const [mProf] = await db
    .insert(memberships)
    .values({
      userId: profUserId,
      organizationId: org!.id,
      locationId: loc!.id,
      scopeType: "location",
      status: "active",
    })
    .returning();

  await db.insert(roleAssignments).values([
    {
      organizationId: org!.id,
      locationId: loc!.id,
      membershipId: mOwner!.id,
      roleCode: "proprietario",
    },
    {
      organizationId: org!.id,
      locationId: loc!.id,
      membershipId: mRecep!.id,
      roleCode: "recepcionista",
    },
    {
      organizationId: org!.id,
      locationId: loc!.id,
      membershipId: mProf!.id,
      roleCode: "profissional",
    },
  ]);

  const [custPerson] = await db
    .insert(persons)
    .values({
      organizationId: org!.id,
      fullName: "Cliente Sintética",
      fullNameNormalized: "cliente sintetica",
      phoneRaw: "(65) 99900-1001",
      phoneE164: "+5565999001001",
    })
    .returning();
  const [cust] = await db
    .insert(customerProfiles)
    .values({
      organizationId: org!.id,
      personId: custPerson!.id,
      originLocationId: loc!.id,
    })
    .returning();

  const [profAPerson, profBPerson] = await db
    .insert(persons)
    .values([
      {
        organizationId: org!.id,
        userId: profUserId,
        fullName: "Profissional A",
        fullNameNormalized: "profissional a",
        phoneRaw: "(65) 99900-2001",
        phoneE164: "+5565999002001",
      },
      {
        organizationId: org!.id,
        fullName: "Profissional B",
        fullNameNormalized: "profissional b",
        phoneRaw: "(65) 99900-2002",
        phoneE164: "+5565999002002",
      },
    ])
    .returning();

  const [staffA, staffB] = await db
    .insert(staffMembers)
    .values([
      { organizationId: org!.id, personId: profAPerson!.id, jobTitle: "Cabeleireira" },
      { organizationId: org!.id, personId: profBPerson!.id, jobTitle: "Especialista" },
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
        displayName: "Profissional A",
      },
      {
        organizationId: org!.id,
        personId: profBPerson!.id,
        staffMemberId: staffB!.id,
        displayName: "Profissional B",
      },
    ])
    .returning();

  const [svc, svcNoRule] = await db
    .insert(services)
    .values([
      {
        organizationId: org!.id,
        name: "Escova Especial",
        nameNormalized: "escova especial",
        durationMinutes: 60,
        priceCents: 10000,
      },
      {
        organizationId: org!.id,
        name: "Serviço Sem Regra",
        nameNormalized: "servico sem regra",
        durationMinutes: 30,
        priceCents: 8000,
      },
    ])
    .returning();

  await db.insert(professionalServices).values([
    {
      organizationId: org!.id,
      locationId: loc!.id,
      professionalProfileId: profA!.id,
      serviceId: svc!.id,
    },
    {
      organizationId: org!.id,
      locationId: loc!.id,
      professionalProfileId: profB!.id,
      serviceId: svc!.id,
      customPriceCents: 12000,
    },
    {
      organizationId: org!.id,
      locationId: loc!.id,
      professionalProfileId: profA!.id,
      serviceId: svcNoRule!.id,
    },
  ]);

  const [prod] = await db
    .insert(products)
    .values({
      organizationId: org!.id,
      name: "Shampoo Sintético",
      nameNormalized: "shampoo sintetico",
      purpose: "resale",
      priceCents: 5000,
    })
    .returning();

  await db.insert(organizationCommissionSettings).values({
    organizationId: org!.id,
    calculationBase: "net_service",
    recognitionPolicy: "on_close",
  });

  const [ruleDefault50, ruleSpecB60] = await db
    .insert(commissionRules)
    .values([
      {
        organizationId: org!.id,
        scopeType: "service_default",
        serviceId: svc!.id,
        ruleKind: "percentage",
        rateBps: 5000,
        effectiveFrom: "2026-01-01",
      },
      {
        organizationId: org!.id,
        scopeType: "professional_service",
        serviceId: svc!.id,
        professionalProfileId: profB!.id,
        ruleKind: "percentage",
        rateBps: 6000,
        effectiveFrom: "2026-01-01",
      },
    ])
    .returning();

  const [bankAcc] = await db
    .insert(financialAccounts)
    .values({
      organizationId: org!.id,
      locationId: loc!.id,
      name: "Banco Sintético",
      accountType: "bank_account",
    })
    .returning();

  const [pixMethod] = await db
    .insert(paymentMethods)
    .values({
      organizationId: org!.id,
      locationId: loc!.id,
      name: "PIX",
      methodType: "pix",
      destinationLabel: "Banco Sintético",
      destinationAccountId: bankAcc!.id,
      defaultSettlementDays: 0,
      defaultFeeBps: 0,
    })
    .returning();

  const sessionExpiresAt = new Date(Date.now() + 86_400_000);
  const ownerActor: AuthenticatedActor = {
    userId: ownerUserId,
    sessionId: `sess-owner-${suffix}`,
    name: "Gestora Teste",
    email: `owner-${suffix}@exemplo.local`,
    accountStatus: "active",
    sessionExpiresAt,
  };
  const recepActor: AuthenticatedActor = {
    userId: recepUserId,
    sessionId: `sess-recep-${suffix}`,
    name: "Recepção Teste",
    email: `recep-${suffix}@exemplo.local`,
    accountStatus: "active",
    sessionExpiresAt,
  };
  const profActor: AuthenticatedActor = {
    userId: profUserId,
    sessionId: `sess-prof-${suffix}`,
    name: "Profissional Teste",
    email: `prof-${suffix}@exemplo.local`,
    accountStatus: "active",
    sessionExpiresAt,
  };

  return {
    org: org!,
    loc: loc!,
    ownerActor,
    recepActor,
    profActor,
    custPerson: custPerson!,
    cust: cust!,
    profA: profA!,
    profB: profB!,
    svc: svc!,
    svcNoRule: svcNoRule!,
    prod: prod!,
    ruleDefault50: ruleDefault50!,
    ruleSpecB60: ruleSpecB60!,
    pixMethod: pixMethod!,
  };
}

describe("Integração 04K — Condições comerciais especiais, RBAC, revalidação e imutabilidade", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  it("aplica os 4 casos canônicos de ponta a ponta (R$ 100 / 50% / 20%) preservando regra original, revisões e imutabilidade histórica", async () => {
    const f = await seedFixture("4casos");
    const db = getDb();

    // RBAC: recepção e profissional NÃO podem configurar condição comercial
    await expect(
      upsertPersonCommercialCondition({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          personId: f.custPerson.id,
          permanentDiscountBps: 2000,
          commissionOnly: false,
          reason: "Tentativa indevida recepção",
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      upsertPersonCommercialCondition({
        actor: f.profActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          personId: f.custPerson.id,
          permanentDiscountBps: 2000,
          commissionOnly: false,
          reason: "Tentativa indevida profissional",
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const runCase = async (
      label: string,
      discountBps: number,
      commissionOnly: boolean,
      expectedVersion: number,
      expectedCharge: number,
      expectedExecutor: number,
      expectedEffectiveBps: number | null,
      expectedSalon: number,
    ) => {
      if (expectedVersion > 0 || discountBps > 0 || commissionOnly) {
        const saved = await upsertPersonCommercialCondition({
          actor: f.ownerActor,
          organizationSlug: f.org.slug,
          locationSlug: f.loc.slug,
          input: {
            personId: f.custPerson.id,
            expectedVersion,
            permanentDiscountBps: discountBps,
            commissionOnly,
            reason: `Cenário ${label}`,
          },
        });
        expect(saved.version).toBe(expectedVersion + 1);
      }

      const opened = await openCommand({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: { customerProfileId: f.cust.id },
      });

      // Prévia para recepção não vaza split de comissão; para gestão exibe completo
      const recepPrev = await previewCommandCommercialItem({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          commandId: opened.command.id,
          serviceId: f.svc.id,
          professionalProfileId: f.profA.id,
          quantity: 1,
        },
      });
      expect(recepPrev.blocked).toBe(false);
      expect(recepPrev.finalChargeCents).toBe(expectedCharge);
      expect(recepPrev.commissionBreakdown).toBeNull();

      const ownerPrev = await previewCommandCommercialItem({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        input: {
          commandId: opened.command.id,
          serviceId: f.svc.id,
          professionalProfileId: f.profA.id,
          quantity: 1,
        },
      });
      if (discountBps > 0 || commissionOnly) {
        expect(ownerPrev.commissionBreakdown?.executorCommissionCents).toBe(
          expectedExecutor,
        );
        expect(ownerPrev.commissionBreakdown?.salonShareCents).toBe(expectedSalon);
      }

      const withItem = await addCommandItem({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: opened.command.id,
        input: {
          expectedVersion: opened.command.version,
          itemType: "service",
          serviceId: f.svc.id,
          professionalProfileId: f.profA.id,
          quantity: 1,
          servicePerformed: true,
        },
      });
      expect(withItem.netTotalCents).toBe(expectedCharge);

      const paid = await recordCommandPayment({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: withItem.id,
        input: {
          expectedCommandVersion: withItem.version,
          paymentMethodId: f.pixMethod.id,
          appliedAmountCents: expectedCharge,
        },
      });

      const closed = await closeCommandCheckout({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: withItem.id,
        input: {
          expectedCommandVersion: paid.commandVersion,
          checkoutIdempotencyKey: `chk-${label}`,
        },
      });
      expect(closed.command.status).toBe("closed");

      const [entry] = await db
        .select()
        .from(commissionEntries)
        .where(eq(commissionEntries.commandId, withItem.id));

      expect(entry).toBeDefined();
      expect(entry!.commissionCents).toBe(expectedExecutor);
      expect(entry!.rateBpsSnapshot).toBe(5000); // Regra original NUNCA confundida com 100%!
      if (expectedEffectiveBps !== null) {
        expect(entry!.commercialEffectiveCommissionBps).toBe(expectedEffectiveBps);
        expect(entry!.commercialSalonShareCents).toBe(expectedSalon);
      }
      return { commandId: withItem.id, entryId: entry!.id };
    };

    // Caso 1: Normal (sem condição -> paga 100 / pro 50)
    const c1 = await runCase("normal", 0, false, 0, 10000, 5000, null, 5000);
    // Caso 2: Desconto somente 20% -> paga 80 / pro 40 / salão 40
    const c2 = await runCase("desconto-20", 2000, false, 0, 8000, 4000, 5000, 4000);
    // Caso 3: Somente comissão -> paga 50 / pro 50 (100% efetivo, regra original 50%) / salão 0
    const c3 = await runCase("somente-comissao", 0, true, 1, 5000, 5000, 10000, 0);
    // Caso 4: Ambas (20% + Somente comissão) -> primeiro 50, depois -20% => paga 40 / pro 40 / salão 0
    const c4 = await runCase("ambas", 2000, true, 2, 4000, 4000, 10000, 0);

    // Histórico de revisões append-only e auditoria preservados
    const revisions = await db
      .select()
      .from(personCommercialConditionRevisions)
      .where(eq(personCommercialConditionRevisions.personId, f.custPerson.id));
    expect(revisions).toHaveLength(3);

    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "commercial_condition.updated"));
    expect(audits).toHaveLength(3);

    // Imutabilidade: alterar condição depois NÃO altera snapshots já fechados (c1..c4)
    await upsertPersonCommercialCondition({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        personId: f.custPerson.id,
        expectedVersion: 3,
        permanentDiscountBps: 0,
        commissionOnly: false,
        reason: "Desligando condição após testes",
      },
    });

    for (const [id, expected] of [
      [c1.entryId, 5000],
      [c2.entryId, 4000],
      [c3.entryId, 5000],
      [c4.entryId, 4000],
    ] as const) {
      const [row] = await db
        .select({ commissionCents: commissionEntries.commissionCents })
        .from(commissionEntries)
        .where(eq(commissionEntries.id, id));
      expect(row!.commissionCents).toBe(expected);
    }

    // Usa a competência efetivamente gravada pelo fechamento de teste, sem
    // restringir a execução do teste a dezembro de 2026.
    const [closedEntry] = await db.select({ occurredDate: commissionEntries.occurredDate })
      .from(commissionEntries).where(eq(commissionEntries.id, c4.entryId));
    expect(closedEntry).toBeDefined();
    // Recálculo em massa protege lançamentos 04K (não reaplica 50% sobre R$ 40 nem R$ 50!)
    const recalc = await recalculateCommissions({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        operation: "preview",
        filters: {
          startDate: closedEntry!.occurredDate,
          endDate: closedEntry!.occurredDate,
          ruleDate: closedEntry!.occurredDate,
          professionalProfileId: null,
          serviceId: null,
        },
      },
    });
    if ("rows" in recalc) {
      const rowC4 = recalc.rows.find((r) => r.entryId === c4.entryId);
      expect(rowC4?.outcome).toBe("held");
      expect(rowC4?.explanation).toContain("04K");
    }
  });

  it("revalida mudança de executor/exceção, bloqueia checkout se regra/condição mudou e bloqueia casos incompatíveis e cross-tenant", async () => {
    const f = await seedFixture("reval");
    const other = await seedFixture("other");
    const db = getDb();

    // Multi-tenant: gestão do Salão A não pode ler nem editar pessoa do Salão B
    await expect(
      getPersonCommercialCondition({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        personId: other.custPerson.id,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Configura Somente comissão + 20% desconto para a cliente
    await upsertPersonCommercialCondition({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        personId: f.custPerson.id,
        expectedVersion: 0,
        permanentDiscountBps: 2000,
        commissionOnly: true,
        reason: "Benefício especial teste",
      },
    });

    const opened = await openCommand({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: { customerProfileId: f.cust.id },
    });

    // 1) Serviço sem regra de comissão -> BLOQUEIA
    await expect(
      addCommandItem({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: opened.command.id,
        input: {
          expectedVersion: opened.command.version,
          itemType: "service",
          serviceId: f.svcNoRule.id,
          professionalProfileId: f.profA.id,
          quantity: 1,
        },
      }),
    ).rejects.toThrow(/sem regra de comissão vigente/i);

    // 2) Produto em comanda com condição comercial ativa -> BLOQUEIA
    await expect(
      addCommandItem({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: opened.command.id,
        input: {
          expectedVersion: opened.command.version,
          itemType: "product",
          productId: f.prod.id,
          quantity: 1,
        },
      }),
    ).rejects.toThrow(/Produtos de revenda não possuem regra definida/i);

    // 3) Desconto manual adicional -> BLOQUEIA
    await expect(
      addCommandItem({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: opened.command.id,
        input: {
          expectedVersion: opened.command.version,
          itemType: "service",
          serviceId: f.svc.id,
          professionalProfileId: f.profA.id,
          quantity: 1,
          discountCents: 500,
          discountReason: "Extra manual",
        },
      }),
    ).rejects.toThrow(/descontos manuais adicionais são bloqueados/i);

    // Inclui serviço com Prof A (tabela R$ 100, regra 50% -> orig 50 -> -20% = R$ 40)
    const withA = await addCommandItem({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: opened.command.id,
      input: {
        expectedVersion: opened.command.version,
        itemType: "service",
        serviceId: f.svc.id,
        professionalProfileId: f.profA.id,
        quantity: 1,
      },
    });
    expect(withA.netTotalCents).toBe(4000);

    // 4) Desconto global sobre condição 04K -> BLOQUEIA
    await expect(
      updateCommandGlobalDiscount({
        actor: f.ownerActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: withA.id,
        input: {
          expectedVersion: withA.version,
          globalDiscountCents: 500,
          reason: "Tentativa global",
        },
      }),
    ).rejects.toThrow(/Desconto global não pode ser acumulado/i);

    // 5) Trocar executor para Prof B (preço customizado R$ 120, exceção 60% -> orig 72 -> -20% = R$ 57,60 = 5760c)
    const withB = await updateCommandItem({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: withA.id,
      itemId: withA.items[0]!.id,
      input: {
        expectedVersion: withA.version,
        professionalProfileId: f.profB.id,
        professionalChangeReason: "Troca para especialista",
      },
    });
    expect(withB.netTotalCents).toBe(5760);

    // 6) Gestão altera a condição da pessoa (v2: 10% desconto + Somente comissão) enquanto comanda está aberta
    // Novo valor esperado: orig 72 - 10% = R$ 64,80 (6480c)
    await upsertPersonCommercialCondition({
      actor: f.ownerActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      input: {
        personId: f.custPerson.id,
        expectedVersion: 1,
        permanentDiscountBps: 1000,
        commissionOnly: true,
        reason: "Ajuste para 10%",
      },
    });

    const staleDetail = await getCommandDetail({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: withB.id,
    });
    expect(staleDetail.commercialRevalidationRequired).toBe(true);

    // Tentativa de fechar com valor antigo (5760c) -> BLOQUEADA no checkout por 409 CONFLICT!
    const paidOld = await recordCommandPayment({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: withB.id,
      input: {
        expectedCommandVersion: withB.version,
        paymentMethodId: f.pixMethod.id,
        appliedAmountCents: 5760,
      },
    });
    try {
      await closeCommandCheckout({
        actor: f.recepActor,
        organizationSlug: f.org.slug,
        locationSlug: f.loc.slug,
        commandId: withB.id,
        input: {
          expectedCommandVersion: paidOld.commandVersion,
          checkoutIdempotencyKey: "chk-stale-fail",
        },
      });
      throw new Error("expected conflict");
    } catch (err) {
      expect(isDomainError(err)).toBe(true);
      if (isDomainError(err)) expect(err.code).toBe("CONFLICT");
    }

    // Revalida valores na comanda -> recalcula para R$ 64,80 (6480c) e permite complementar pagamento e fechar!
    const revalidated = await revalidateCommandCommercialConditions({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: withB.id,
      expectedVersion: paidOld.commandVersion,
    });
    expect(revalidated.netTotalCents).toBe(6480);
    expect(revalidated.commercialRevalidationRequired).toBeFalsy();

    const paidDiff = await recordCommandPayment({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: revalidated.id,
      input: {
        expectedCommandVersion: revalidated.version,
        paymentMethodId: f.pixMethod.id,
        appliedAmountCents: 6480 - 5760,
      },
    });
    const closed = await closeCommandCheckout({
      actor: f.recepActor,
      organizationSlug: f.org.slug,
      locationSlug: f.loc.slug,
      commandId: revalidated.id,
      input: {
        expectedCommandVersion: paidDiff.commandVersion,
        checkoutIdempotencyKey: "chk-revalidated-ok",
      },
    });
    expect(closed.command.status).toBe("closed");

    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.commandId, revalidated.id));
    expect(entry!.commissionCents).toBe(6480);
    expect(entry!.rateBpsSnapshot).toBe(6000);
    expect(entry!.commercialEffectiveCommissionBps).toBe(10000);
    expect(entry!.commercialOriginalCommissionCents).toBe(7200);
    expect(entry!.commercialSalonShareCents).toBe(0);
  });
});
