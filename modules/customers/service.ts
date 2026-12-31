import "server-only";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  CONSENT_CHANNELS,
  CONSENT_PURPOSES,
  customerCommunicationConsents,
  customerProfiles,
  locations,
  persons,
  user,
} from "@/db/schema";
import {
  extractDigits,
  formatCpfForDisplay,
  formatPhoneForDisplay,
  formatPhoneOrPending,
  normalizeSearchText,
} from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import {
  autoResolvePendingsOnPersonSave,
  loadOpenPendingsMapByPersonIds,
  loadPersonPendingsHistory,
  resolveSinglePersonPending,
} from "@/modules/people/pendings";
import {
  ACQUISITION_ORIGINS,
  createCustomerInputSchema,
  customerIdParamSchema,
  listCustomersQuerySchema,
  recordCustomerConsentInputSchema,
  setCustomerStatusInputSchema,
  updateCustomerInputSchema,
  type AcquisitionOrigin,
  type CreateCustomerResultDTO,
  type CustomerConsentEventDTO,
  type CustomerDetailDTO,
  type CustomerEffectiveConsentDTO,
  type CustomerSummaryDTO,
  type DuplicateCustomerMatchDTO,
  type ListCustomersResultDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

function parseAcquisitionOrigin(value: string | null): AcquisitionOrigin | null {
  if (!value) return null;
  return (ACQUISITION_ORIGINS as readonly string[]).includes(value)
    ? (value as AcquisitionOrigin)
    : null;
}

function getPgErrorCode(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== "object") return {};
  const err = error as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  return {
    code: err.code ?? err.cause?.code,
    constraint: err.constraint ?? err.cause?.constraint,
  };
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

function buildEffectiveConsents(
  historyDesc: CustomerConsentEventDTO[],
): CustomerEffectiveConsentDTO[] {
  const latestByKey = new Map<string, CustomerConsentEventDTO>();
  for (const event of historyDesc) {
    const key = `${event.channel}:${event.purpose}`;
    if (!latestByKey.has(key)) {
      latestByKey.set(key, event);
    }
  }

  const effective: CustomerEffectiveConsentDTO[] = [];
  for (const channel of CONSENT_CHANNELS) {
    for (const purpose of CONSENT_PURPOSES) {
      const latest = latestByKey.get(`${channel}:${purpose}`);
      effective.push({
        channel,
        purpose,
        status: latest?.status ?? null,
        collectionSource: latest?.collectionSource ?? null,
        recordedAt: latest?.recordedAt ?? null,
      });
    }
  }
  return effective;
}

async function loadCustomerDetailInOrganization(
  db: DbOrTx,
  organizationId: string,
  customerId: string,
): Promise<CustomerDetailDTO | null> {
  const [row] = await db
    .select({
      id: customerProfiles.id,
      personId: persons.id,
      fullName: persons.fullName,
      phoneRaw: persons.phoneRaw,
      phoneE164: persons.phoneE164,
      contactStatus: persons.contactStatus,
      secondaryPhoneRaw: persons.secondaryPhoneRaw,
      secondaryPhoneE164: persons.secondaryPhoneE164,
      email: persons.email,
      cpf: persons.cpf,
      birthDate: persons.birthDate,
      address: persons.address,
      userId: persons.userId,
      acquisitionOrigin: customerProfiles.acquisitionOrigin,
      referralNote: customerProfiles.referralNote,
      notes: customerProfiles.notes,
      status: customerProfiles.status,
      version: customerProfiles.version,
      createdAt: customerProfiles.createdAt,
      updatedAt: customerProfiles.updatedAt,
      inactivatedAt: customerProfiles.inactivatedAt,
      originLocationName: locations.name,
    })
    .from(customerProfiles)
    .innerJoin(
      persons,
      and(
        eq(persons.id, customerProfiles.personId),
        eq(persons.organizationId, customerProfiles.organizationId),
      ),
    )
    .leftJoin(
      locations,
      and(
        eq(locations.id, customerProfiles.originLocationId),
        eq(locations.organizationId, customerProfiles.organizationId),
      ),
    )
    .where(
      and(
        eq(customerProfiles.organizationId, organizationId),
        eq(customerProfiles.id, customerId),
      ),
    )
    .limit(1);

  if (!row) return null;

  const consentRows = await db
    .select({
      id: customerCommunicationConsents.id,
      channel: customerCommunicationConsents.channel,
      purpose: customerCommunicationConsents.purpose,
      status: customerCommunicationConsents.status,
      collectionSource: customerCommunicationConsents.collectionSource,
      recordedAt: customerCommunicationConsents.recordedAt,
      recordedByName: user.name,
    })
    .from(customerCommunicationConsents)
    .leftJoin(
      user,
      eq(user.id, customerCommunicationConsents.recordedByUserId),
    )
    .where(
      and(
        eq(customerCommunicationConsents.organizationId, organizationId),
        eq(customerCommunicationConsents.customerProfileId, customerId),
      ),
    )
    .orderBy(desc(customerCommunicationConsents.recordedAt));

  const consentHistory: CustomerConsentEventDTO[] = consentRows.map((entry) => ({
    id: entry.id,
    channel: entry.channel,
    purpose: entry.purpose,
    status: entry.status,
    collectionSource: entry.collectionSource,
    recordedByName: entry.recordedByName ?? null,
    recordedAt: entry.recordedAt.toISOString(),
  }));

  const { openPendings, resolvedPendings } = await loadPersonPendingsHistory(
    db,
    organizationId,
    "customer",
    row.personId,
  );

  return {
    id: row.id,
    personId: row.personId,
    fullName: row.fullName,
    phoneDisplay: formatPhoneOrPending(row.phoneE164),
    phoneE164: row.phoneE164,
    contactStatus: row.contactStatus,
    hasPendingCorrection: openPendings.length > 0,
    openPendingsCount: openPendings.length,
    openPendingLabels: openPendings.map((p) => p.reasonLabel),
    secondaryPhoneDisplay: row.secondaryPhoneE164
      ? formatPhoneForDisplay(row.secondaryPhoneE164)
      : null,
    secondaryPhoneE164: row.secondaryPhoneE164,
    email: row.email,
    cpfDisplay: row.cpf ? formatCpfForDisplay(row.cpf) : null,
    cpfRaw: row.cpf,
    birthDate: row.birthDate,
    acquisitionOrigin: parseAcquisitionOrigin(row.acquisitionOrigin),
    originLocationName: row.originLocationName ?? null,
    referralNote: row.referralNote,
    notes: row.notes,
    address: row.address ?? null,
    status: row.status,
    version: row.version,
    hasLinkedUserAccount: row.userId !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    inactivatedAt: row.inactivatedAt ? row.inactivatedAt.toISOString() : null,
    effectiveConsents: buildEffectiveConsents(consentHistory),
    consentHistory,
    openPendings,
    resolvedPendings,
  };
}

/**
 * Lista clientes pertencentes à organização atual (visíveis a partir de qualquer
 * unidade do mesmo salão com permissão `clients:view`), com busca rápida por nome
 * sem acento, dígitos do celular/CPF ou e-mail e paginação.
 */
export async function listCustomers(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  query?: unknown;
}): Promise<ListCustomersResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:view",
  });

  const parsed = listCustomersQuerySchema.safeParse(params.query ?? {});
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Filtros de busca inválidos.",
    );
  }

  const { search, status, pendingFilter, page, pageSize } = parsed.data;
  const db = getDb();

  const whereConditions = [
    eq(customerProfiles.organizationId, scope.organizationId),
  ];

  if (status !== "all") {
    whereConditions.push(eq(customerProfiles.status, status));
  }

  const openPendingExistsSql = sql`EXISTS (
    SELECT 1 FROM person_registration_pendings prp
    WHERE prp.organization_id = ${customerProfiles.organizationId}
      AND prp.person_id = ${customerProfiles.personId}
      AND prp.entity_scope = 'customer'
      AND prp.status = 'open'
  )`;

  if (pendingFilter === "pending") {
    whereConditions.push(openPendingExistsSql);
  } else if (pendingFilter === "ok") {
    whereConditions.push(sql`NOT ${openPendingExistsSql}`);
  }

  if (search.length > 0) {
    const normalizedTerm = normalizeSearchText(search);
    const digitsTerm = extractDigits(search);
    const searchClauses = [];

    if (normalizedTerm.length > 0) {
      const escapedText = escapeIlikePattern(normalizedTerm);
      searchClauses.push(
        ilike(persons.fullNameNormalized, `%${escapedText}%`),
      );
      searchClauses.push(ilike(persons.email, `%${escapedText}%`));
    }

    if (digitsTerm.length >= 3) {
      const escapedDigits = escapeIlikePattern(digitsTerm);
      searchClauses.push(ilike(persons.phoneE164, `%${escapedDigits}%`));
      searchClauses.push(
        ilike(persons.secondaryPhoneE164, `%${escapedDigits}%`),
      );
      searchClauses.push(ilike(persons.cpf, `%${escapedDigits}%`));
    }

    if (searchClauses.length > 0) {
      const searchFilter = or(...searchClauses);
      if (searchFilter) {
        whereConditions.push(searchFilter);
      }
    }
  }

  const combinedWhere = and(...whereConditions);

  const pendingCountConditions = [
    eq(customerProfiles.organizationId, scope.organizationId),
    openPendingExistsSql,
  ];
  if (status !== "all") {
    pendingCountConditions.push(eq(customerProfiles.status, status));
  }

  const [countRows, statusCountsRows, pendingCountRows, rows] =
    await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(customerProfiles)
        .innerJoin(
          persons,
          and(
            eq(persons.id, customerProfiles.personId),
            eq(persons.organizationId, customerProfiles.organizationId),
          ),
        )
        .where(combinedWhere),
      db
        .select({
          status: customerProfiles.status,
          count: sql<number>`count(*)::int`,
        })
        .from(customerProfiles)
        .where(eq(customerProfiles.organizationId, scope.organizationId))
        .groupBy(customerProfiles.status),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(customerProfiles)
        .where(and(...pendingCountConditions)),
      db
        .select({
          id: customerProfiles.id,
          personId: persons.id,
          fullName: persons.fullName,
          phoneE164: persons.phoneE164,
          contactStatus: persons.contactStatus,
          secondaryPhoneE164: persons.secondaryPhoneE164,
          email: persons.email,
          cpf: persons.cpf,
          birthDate: persons.birthDate,
          acquisitionOrigin: customerProfiles.acquisitionOrigin,
          originLocationName: locations.name,
          status: customerProfiles.status,
          version: customerProfiles.version,
          createdAt: customerProfiles.createdAt,
          updatedAt: customerProfiles.updatedAt,
          inactivatedAt: customerProfiles.inactivatedAt,
        })
        .from(customerProfiles)
        .innerJoin(
          persons,
          and(
            eq(persons.id, customerProfiles.personId),
            eq(persons.organizationId, customerProfiles.organizationId),
          ),
        )
        .leftJoin(
          locations,
          and(
            eq(locations.id, customerProfiles.originLocationId),
            eq(locations.organizationId, customerProfiles.organizationId),
          ),
        )
        .where(combinedWhere)
        .orderBy(desc(customerProfiles.createdAt), asc(persons.fullNameNormalized))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
    ]);

  const openPendingsByPerson = await loadOpenPendingsMapByPersonIds(
    db,
    scope.organizationId,
    "customer",
    rows.map((r) => r.personId),
  );

  const total = countRows[0]?.count ?? 0;
  let activeCount = 0;
  let inactiveCount = 0;
  for (const row of statusCountsRows) {
    if (row.status === "active") activeCount = row.count;
    if (row.status === "inactive") inactiveCount = row.count;
  }
  const pendingCorrectionCount = pendingCountRows[0]?.count ?? 0;

  const items: CustomerSummaryDTO[] = rows.map((row) => {
    const openPendings = openPendingsByPerson.get(row.personId) ?? [];
    return {
      id: row.id,
      personId: row.personId,
      fullName: row.fullName,
      phoneDisplay: formatPhoneOrPending(row.phoneE164),
      phoneE164: row.phoneE164,
      contactStatus: row.contactStatus,
      hasPendingCorrection: openPendings.length > 0,
      openPendingsCount: openPendings.length,
      openPendingLabels: openPendings.map((p) => p.reasonLabel),
      secondaryPhoneDisplay: row.secondaryPhoneE164
        ? formatPhoneForDisplay(row.secondaryPhoneE164)
        : null,
      email: row.email,
      cpfDisplay: row.cpf ? formatCpfForDisplay(row.cpf) : null,
      birthDate: row.birthDate,
      acquisitionOrigin: parseAcquisitionOrigin(row.acquisitionOrigin),
      originLocationName: row.originLocationName ?? null,
      status: row.status,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      inactivatedAt: row.inactivatedAt ? row.inactivatedAt.toISOString() : null,
    };
  });

  return {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    counts: {
      active: activeCount,
      inactive: inactiveCount,
      all: activeCount + inactiveCount,
      pendingCorrection: pendingCorrectionCount,
    },
  };
}

export async function getCustomerDetail(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
}): Promise<CustomerDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:view",
  });

  const validId = customerIdParamSchema.safeParse(params.customerId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  const detail = await loadCustomerDetailInOrganization(
    getDb(),
    scope.organizationId,
    validId.data,
  );

  if (!detail) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  return detail;
}

/**
 * Cria um novo cliente na organização atual com cadastro rápido (nome + celular)
 * e campos opcionais. Detecta potenciais duplicidades dentro da mesma organização
 * sem bloquear telefone compartilhado entre familiares quando confirmado explicitamente.
 */
export async function createCustomer(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CreateCustomerResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:manage",
  });

  const parsed = createCustomerInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do cliente inválidos.",
    );
  }

  const data = parsed.data;
  const fullNameNormalized = normalizeSearchText(data.fullName);
  const db = getDb();

  // 1) Bloqueio determinístico de CPF duplicado na mesma organização
  if (data.cpf) {
    const [existingByCpf] = await db
      .select({ id: persons.id })
      .from(persons)
      .where(
        and(
          eq(persons.organizationId, scope.organizationId),
          eq(persons.cpf, data.cpf),
        ),
      )
      .limit(1);

    if (existingByCpf) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um cadastro com este CPF neste salão.",
      );
    }
  }

  // 2) Alerta humanizado de potencial duplicidade (somente na mesma organização)
  if (!data.confirmDuplicate) {
    const matchConditions = [
      eq(persons.phoneE164, data.phone.e164),
      eq(persons.secondaryPhoneE164, data.phone.e164),
      eq(persons.fullNameNormalized, fullNameNormalized),
    ];

    if (data.email) {
      matchConditions.push(eq(persons.email, data.email));
    }

    const candidates = await db
      .select({
        id: customerProfiles.id,
        fullName: persons.fullName,
        fullNameNormalized: persons.fullNameNormalized,
        phoneE164: persons.phoneE164,
        secondaryPhoneE164: persons.secondaryPhoneE164,
        email: persons.email,
        status: customerProfiles.status,
      })
      .from(customerProfiles)
      .innerJoin(
        persons,
        and(
          eq(persons.id, customerProfiles.personId),
          eq(persons.organizationId, customerProfiles.organizationId),
        ),
      )
      .where(
        and(
          eq(customerProfiles.organizationId, scope.organizationId),
          or(...matchConditions),
        ),
      )
      .limit(5);

    if (candidates.length > 0) {
      const duplicateMatches: DuplicateCustomerMatchDTO[] = candidates.map(
        (candidate) => {
          const reasons: string[] = [];
          if (
            candidate.phoneE164 === data.phone.e164 ||
            candidate.secondaryPhoneE164 === data.phone.e164
          ) {
            reasons.push("Mesmo telefone");
          }
          if (data.email && candidate.email === data.email) {
            reasons.push("Mesmo e-mail");
          }
          if (candidate.fullNameNormalized === fullNameNormalized) {
            reasons.push("Mesmo nome");
          }
          return {
            id: candidate.id,
            fullName: candidate.fullName,
            phoneDisplay: formatPhoneOrPending(candidate.phoneE164),
            email: candidate.email,
            status: candidate.status,
            matchReasons: reasons,
          };
        },
      );

      return {
        created: false,
        duplicateMatches,
      };
    }
  }

  // 3) Criação atômica de Person + CustomerProfile + Consentimentos iniciais + Auditoria
  try {
    const customer = await db.transaction(async (tx) => {
      const [person] = await tx
        .insert(persons)
        .values({
          organizationId: scope.organizationId,
          userId: null,
          fullName: data.fullName,
          fullNameNormalized,
          phoneRaw: data.phone.raw,
          phoneE164: data.phone.e164,
          secondaryPhoneRaw: data.secondaryPhone?.raw ?? null,
          secondaryPhoneE164: data.secondaryPhone?.e164 ?? null,
          email: data.email,
          cpf: data.cpf,
          birthDate: data.birthDate,
          address: data.address,
          status: "active",
          version: 1,
        })
        .returning();

      const [profile] = await tx
        .insert(customerProfiles)
        .values({
          organizationId: scope.organizationId,
          personId: person!.id,
          originLocationId: scope.locationId,
          acquisitionOrigin: data.acquisitionOrigin,
          referralNote: data.referralNote,
          notes: data.notes,
          status: "active",
          version: 1,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning();

      if (data.consents.length > 0) {
        await tx.insert(customerCommunicationConsents).values(
          data.consents.map((consent) => ({
            organizationId: scope.organizationId,
            customerProfileId: profile!.id,
            channel: consent.channel,
            purpose: consent.purpose,
            status: consent.status,
            collectionSource: consent.collectionSource,
            recordedByUserId: params.actor.userId,
          })),
        );
      }

      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "customer.created",
          targetType: "customer",
          targetId: profile!.id,
          outcome: "succeeded",
          metadata: {
            hasOptionalDocument: data.cpf !== null,
            hasAddress: data.address !== null,
            consentsRecordedCount: data.consents.length,
            confirmedPotentialDuplicate: data.confirmDuplicate,
            acquisitionOrigin: data.acquisitionOrigin ?? null,
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );

      const createdDetail = await loadCustomerDetailInOrganization(
        tx,
        scope.organizationId,
        profile!.id,
      );

      if (!createdDetail) {
        throw new DomainError(
          "NOT_FOUND",
          "Não foi possível carregar o cliente recém-cadastrado.",
        );
      }

      return createdDetail;
    });

    return {
      created: true,
      customer,
    };
  } catch (error) {
    const pgError = getPgErrorCode(error);
    if (
      pgError.code === "23505" &&
      pgError.constraint === "persons_org_cpf_uidx"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um cadastro com este CPF neste salão.",
      );
    }
    throw error;
  }
}

/**
 * Atualiza os dados cadastrais do cliente com concorrência otimista (`expectedVersion`)
 * para impedir sobrescrita silenciosa entre dois atendentes editando simultaneamente.
 */
export async function updateCustomer(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CustomerDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:manage",
  });

  const validId = customerIdParamSchema.safeParse(params.customerId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  const parsed = updateCustomerInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do cliente inválidos.",
    );
  }

  const data = parsed.data;
  const fullNameNormalized = normalizeSearchText(data.fullName);
  const db = getDb();

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: customerProfiles.id,
          personId: customerProfiles.personId,
          version: customerProfiles.version,
        })
        .from(customerProfiles)
        .where(
          and(
            eq(customerProfiles.organizationId, scope.organizationId),
            eq(customerProfiles.id, validId.data),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new DomainError(
          "NOT_FOUND",
          "Cliente não encontrado neste salão.",
        );
      }

      // Verifica CPF duplicado em outra pessoa da mesma organização
      if (data.cpf) {
        const [cpfConflict] = await tx
          .select({ id: persons.id })
          .from(persons)
          .where(
            and(
              eq(persons.organizationId, scope.organizationId),
              eq(persons.cpf, data.cpf),
              sql`${persons.id} <> ${existing.personId}`,
            ),
          )
          .limit(1);

        if (cpfConflict) {
          throw new DomainError(
            "CONFLICT",
            "Já existe outro cadastro com este CPF neste salão.",
          );
        }
      }

      const now = new Date();
      const [updatedProfile] = await tx
        .update(customerProfiles)
        .set({
          acquisitionOrigin: data.acquisitionOrigin,
          referralNote: data.referralNote,
          notes: data.notes,
          updatedByUserId: params.actor.userId,
          updatedAt: now,
          version: sql`${customerProfiles.version} + 1`,
        })
        .where(
          and(
            eq(customerProfiles.organizationId, scope.organizationId),
            eq(customerProfiles.id, validId.data),
            eq(customerProfiles.version, data.expectedVersion),
          ),
        )
        .returning({
          id: customerProfiles.id,
          version: customerProfiles.version,
        });

      if (!updatedProfile) {
        throw new DomainError(
          "CONFLICT",
          "Este cadastro foi atualizado por outra pessoa enquanto você editava. Recarregue a ficha antes de salvar novamente.",
        );
      }

      await tx
        .update(persons)
        .set({
          fullName: data.fullName,
          fullNameNormalized,
          phoneRaw: data.phone.raw,
          phoneE164: data.phone.e164,
          contactStatus: "valid",
          secondaryPhoneRaw: data.secondaryPhone?.raw ?? null,
          secondaryPhoneE164: data.secondaryPhone?.e164 ?? null,
          email: data.email,
          cpf: data.cpf,
          birthDate: data.birthDate,
          address: data.address,
          updatedAt: now,
          version: sql`${persons.version} + 1`,
        })
        .where(
          and(
            eq(persons.organizationId, scope.organizationId),
            eq(persons.id, existing.personId),
          ),
        );

      await autoResolvePendingsOnPersonSave(tx, {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        personId: existing.personId,
        actorUserId: params.actor.userId,
        contactStatus: "valid",
        phoneE164: data.phone.e164,
        cpf: data.cpf,
        email: data.email,
        birthDate: data.birthDate,
        secondaryPhoneE164: data.secondaryPhone?.e164 ?? null,
        address: data.address,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });

      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "customer.updated",
          targetType: "customer",
          targetId: existing.id,
          outcome: "succeeded",
          metadata: {
            newVersion: updatedProfile.version,
            hasOptionalDocument: data.cpf !== null,
            hasAddress: data.address !== null,
            acquisitionOrigin: data.acquisitionOrigin ?? null,
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );

      const updatedDetail = await loadCustomerDetailInOrganization(
        tx,
        scope.organizationId,
        existing.id,
      );
      if (!updatedDetail) {
        throw new DomainError(
          "NOT_FOUND",
          "Cliente não encontrado neste salão.",
        );
      }
      return updatedDetail;
    });
  } catch (error) {
    const pgError = getPgErrorCode(error);
    if (
      pgError.code === "23505" &&
      pgError.constraint === "persons_org_cpf_uidx"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Já existe outro cadastro com este CPF neste salão.",
      );
    }
    throw error;
  }
}

/**
 * Inativa ou reativa o perfil de cliente preservando todo o histórico cadastral
 * e de consentimentos (sem exclusão física). Usa concorrência otimista (`expectedVersion`).
 */
export async function setCustomerStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CustomerDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:manage",
  });

  const validId = customerIdParamSchema.safeParse(params.customerId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  const parsed = setCustomerStatusInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Solicitação de situação inválida.",
    );
  }

  const { status, expectedVersion } = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: customerProfiles.id,
        status: customerProfiles.status,
      })
      .from(customerProfiles)
      .where(
        and(
          eq(customerProfiles.organizationId, scope.organizationId),
          eq(customerProfiles.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
    }

    const now = new Date();
    const [updated] = await tx
      .update(customerProfiles)
      .set({
        status,
        inactivatedAt: status === "inactive" ? now : null,
        updatedAt: now,
        updatedByUserId: params.actor.userId,
        version: sql`${customerProfiles.version} + 1`,
      })
      .where(
        and(
          eq(customerProfiles.organizationId, scope.organizationId),
          eq(customerProfiles.id, validId.data),
          eq(customerProfiles.version, expectedVersion),
        ),
      )
      .returning({
        id: customerProfiles.id,
        version: customerProfiles.version,
      });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este cadastro foi atualizado por outra pessoa. Recarregue a ficha antes de alterar a situação.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action:
          status === "inactive" ? "customer.inactivated" : "customer.restored",
        targetType: "customer",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          previousStatus: existing.status,
          newStatus: status,
          newVersion: updated.version,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const detail = await loadCustomerDetailInOrganization(
      tx,
      scope.organizationId,
      existing.id,
    );
    if (!detail) {
      throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
    }
    return detail;
  });
}

/**
 * Registra um novo evento append-only de consentimento ou opt-out de comunicação
 * para o cliente, preservando integralmente o histórico anterior.
 */
export async function recordCustomerConsent(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CustomerDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:manage",
  });

  const validId = customerIdParamSchema.safeParse(params.customerId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  const parsed = recordCustomerConsentInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de consentimento inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: customerProfiles.id,
        contactStatus: persons.contactStatus,
        phoneE164: persons.phoneE164,
      })
      .from(customerProfiles)
      .innerJoin(
        persons,
        and(
          eq(persons.id, customerProfiles.personId),
          eq(persons.organizationId, customerProfiles.organizationId),
        ),
      )
      .where(
        and(
          eq(customerProfiles.organizationId, scope.organizationId),
          eq(customerProfiles.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
    }

    if (
      data.status === "granted" &&
      (data.channel === "whatsapp" || data.channel === "sms") &&
      (existing.contactStatus !== "valid" || !existing.phoneE164)
    ) {
      throw new DomainError(
        "CONFLICT",
        "Não é possível autorizar contato via WhatsApp ou SMS enquanto o celular estiver pendente de correção.",
      );
    }

    await tx.insert(customerCommunicationConsents).values({
      organizationId: scope.organizationId,
      customerProfileId: existing.id,
      channel: data.channel,
      purpose: data.purpose,
      status: data.status,
      collectionSource: data.collectionSource,
      recordedByUserId: params.actor.userId,
    });

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "customer.consent_recorded",
        targetType: "customer",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          channel: data.channel,
          purpose: data.purpose,
          consentStatus: data.status,
          collectionSource: data.collectionSource,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const detail = await loadCustomerDetailInOrganization(
      tx,
      scope.organizationId,
      existing.id,
    );
    if (!detail) {
      throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
    }
    return detail;
  });
}

/**
 * Resolve manualmente uma pendência revisada do cadastro de cliente
 * (nunca permite resolver `missing_valid_phone` sem celular válido salvo).
 */
export async function resolveCustomerPending(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CustomerDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:manage",
  });

  const validId = customerIdParamSchema.safeParse(params.customerId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  const db = getDb();
  const [existing] = await db
    .select({
      id: customerProfiles.id,
      personId: customerProfiles.personId,
    })
    .from(customerProfiles)
    .where(
      and(
        eq(customerProfiles.organizationId, scope.organizationId),
        eq(customerProfiles.id, validId.data),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }

  await resolveSinglePersonPending(db, {
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    personId: existing.personId,
    entityScope: "customer",
    actorUserId: params.actor.userId,
    input: params.input,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const detail = await loadCustomerDetailInOrganization(
    db,
    scope.organizationId,
    existing.id,
  );
  if (!detail) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrado neste salão.");
  }
  return detail;
}
