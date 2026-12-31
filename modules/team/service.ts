import "server-only";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  customerProfiles,
  locations,
  persons,
  professionalProfiles,
  staffLocationLinks,
  staffMembers,
} from "@/db/schema";
import {
  extractDigits,
  formatCpfForDisplay,
  formatPhoneOrPending,
  normalizePhoneNumber,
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
  createTeamMemberInputSchema,
  listTeamQuerySchema,
  setTeamMemberStatusInputSchema,
  teamMemberIdParamSchema,
  updateTeamMemberInputSchema,
  type EligibleProfessionalDTO,
  type LinkablePersonDTO,
  type ListTeamResultDTO,
  type StaffLocationSummaryDTO,
  type TeamMemberDetailDTO,
  type TeamMemberSummaryDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

function escapeIlike(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

function getPgError(error: unknown): { code?: string; constraint?: string } {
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

async function listActiveOrgLocations(
  db: DbOrTx,
  organizationId: string,
): Promise<StaffLocationSummaryDTO[]> {
  const rows = await db
    .select({
      locationId: locations.id,
      locationName: locations.name,
      locationSlug: locations.slug,
    })
    .from(locations)
    .where(
      and(
        eq(locations.organizationId, organizationId),
        eq(locations.status, "active"),
      ),
    )
    .orderBy(asc(locations.name));
  return rows;
}

async function loadTeamMemberDetailInOrg(
  db: DbOrTx,
  organizationId: string,
  staffId: string,
): Promise<TeamMemberDetailDTO | null> {
  const [row] = await db
    .select({
      id: staffMembers.id,
      personId: persons.id,
      fullName: persons.fullName,
      phoneE164: persons.phoneE164,
      contactStatus: persons.contactStatus,
      email: persons.email,
      cpf: persons.cpf,
      address: persons.address,
      userId: persons.userId,
      jobTitle: staffMembers.jobTitle,
      notes: staffMembers.notes,
      status: staffMembers.status,
      version: staffMembers.version,
      createdAt: staffMembers.createdAt,
      updatedAt: staffMembers.updatedAt,
      inactivatedAt: staffMembers.inactivatedAt,
      profId: professionalProfiles.id,
      profDisplayName: professionalProfiles.displayName,
      profSpecialty: professionalProfiles.specialty,
      profColorToken: professionalProfiles.colorToken,
      profAcceptsBookings: professionalProfiles.acceptsBookings,
      profStatus: professionalProfiles.status,
      profVersion: professionalProfiles.version,
      customerProfileId: customerProfiles.id,
    })
    .from(staffMembers)
    .innerJoin(
      persons,
      and(
        eq(persons.id, staffMembers.personId),
        eq(persons.organizationId, staffMembers.organizationId),
      ),
    )
    .leftJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.staffMemberId, staffMembers.id),
        eq(professionalProfiles.organizationId, staffMembers.organizationId),
      ),
    )
    .leftJoin(
      customerProfiles,
      and(
        eq(customerProfiles.personId, persons.id),
        eq(customerProfiles.organizationId, staffMembers.organizationId),
      ),
    )
    .where(
      and(
        eq(staffMembers.organizationId, organizationId),
        eq(staffMembers.id, staffId),
      ),
    )
    .limit(1);

  if (!row) return null;

  const [linkedLocations, orgLocations] = await Promise.all([
    db
      .select({
        locationId: locations.id,
        locationName: locations.name,
        locationSlug: locations.slug,
      })
      .from(staffLocationLinks)
      .innerJoin(
        locations,
        and(
          eq(locations.id, staffLocationLinks.locationId),
          eq(locations.organizationId, staffLocationLinks.organizationId),
        ),
      )
      .where(
        and(
          eq(staffLocationLinks.organizationId, organizationId),
          eq(staffLocationLinks.staffMemberId, staffId),
          eq(staffLocationLinks.status, "active"),
        ),
      )
      .orderBy(asc(locations.name)),
    listActiveOrgLocations(db, organizationId),
  ]);

  const { openPendings, resolvedPendings } = await loadPersonPendingsHistory(
    db,
    organizationId,
    "professional",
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
    email: row.email,
    cpfDisplay: row.cpf ? formatCpfForDisplay(row.cpf) : null,
    cpfRaw: row.cpf,
    jobTitle: row.jobTitle,
    notes: row.notes,
    address: row.address ?? null,
    status: row.status,
    version: row.version,
    hasLinkedUserAccount: row.userId !== null,
    isAlsoCustomer: row.customerProfileId !== null,
    customerProfileId: row.customerProfileId ?? null,
    locations: linkedLocations,
    organizationLocations: orgLocations,
    professional: row.profId
      ? {
          id: row.profId,
          displayName: row.profDisplayName!,
          specialty: row.profSpecialty,
          colorToken: row.profColorToken!,
          acceptsBookings: row.profAcceptsBookings!,
          status: row.profStatus!,
          version: row.profVersion!,
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    inactivatedAt: row.inactivatedAt ? row.inactivatedAt.toISOString() : null,
    openPendings,
    resolvedPendings,
  };
}

/**
 * Helper reutilizável por Serviços (03) e Agenda (03B): retorna somente profissionais
 * ativos que aceitam agendamentos e possuem vínculo ativo na unidade solicitada.
 * Não exige login (Better Auth) e nunca inclui recepcionistas sem perfil profissional.
 */
export async function listEligibleProfessionalsForLocation(params: {
  organizationId: string;
  locationId: string;
  dbClient?: DbOrTx;
  /** Atendimento já prestado não requer habilitação para agenda futura. */
  includeNonBookable?: boolean;
}): Promise<EligibleProfessionalDTO[]> {
  const db = params.dbClient ?? getDb();
  const rows = await db
    .select({
      professionalProfileId: professionalProfiles.id,
      staffMemberId: staffMembers.id,
      personId: persons.id,
      userId: persons.userId,
      displayName: professionalProfiles.displayName,
      fullName: persons.fullName,
      specialty: professionalProfiles.specialty,
      colorToken: professionalProfiles.colorToken,
    })
    .from(professionalProfiles)
    .innerJoin(
      staffMembers,
      and(
        eq(staffMembers.id, professionalProfiles.staffMemberId),
        eq(staffMembers.organizationId, professionalProfiles.organizationId),
        eq(staffMembers.status, "active"),
      ),
    )
    .innerJoin(
      staffLocationLinks,
      and(
        eq(staffLocationLinks.staffMemberId, staffMembers.id),
        eq(staffLocationLinks.organizationId, staffMembers.organizationId),
        eq(staffLocationLinks.locationId, params.locationId),
        eq(staffLocationLinks.status, "active"),
      ),
    )
    .innerJoin(
      persons,
      and(
        eq(persons.id, professionalProfiles.personId),
        eq(persons.organizationId, professionalProfiles.organizationId),
      ),
    )
    .where(
      and(
        eq(professionalProfiles.organizationId, params.organizationId),
        eq(professionalProfiles.status, "active"),
        params.includeNonBookable ? undefined : eq(professionalProfiles.acceptsBookings, true),
      ),
    )
    .orderBy(asc(professionalProfiles.displayName));

  return rows;
}

export async function listTeamMembers(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  query?: unknown;
}): Promise<ListTeamResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:view",
  });

  const parsed = listTeamQuerySchema.safeParse(params.query ?? {});
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Filtros de busca inválidos.",
    );
  }

  const {
    search,
    status,
    roleFilter,
    locationFilter,
    pendingFilter,
    page,
    pageSize,
  } = parsed.data;
  const db = getDb();

  const conditions = [eq(staffMembers.organizationId, scope.organizationId)];

  if (status !== "all") {
    conditions.push(eq(staffMembers.status, status));
  }

  const openPendingExistsSql = sql`EXISTS (
    SELECT 1 FROM person_registration_pendings prp
    WHERE prp.organization_id = ${staffMembers.organizationId}
      AND prp.person_id = ${staffMembers.personId}
      AND prp.entity_scope = 'professional'
      AND prp.status = 'open'
  )`;

  if (pendingFilter === "pending") {
    conditions.push(openPendingExistsSql);
  } else if (pendingFilter === "ok") {
    conditions.push(sql`NOT ${openPendingExistsSql}`);
  }

  if (roleFilter === "professional") {
    conditions.push(
      and(
        sql`${professionalProfiles.id} IS NOT NULL`,
        eq(professionalProfiles.status, "active"),
      )!,
    );
  } else if (roleFilter === "non_professional") {
    conditions.push(
      or(
        sql`${professionalProfiles.id} IS NULL`,
        eq(professionalProfiles.status, "inactive"),
      )!,
    );
  }

  if (locationFilter === "current") {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM staff_location_links sll
        WHERE sll.organization_id = ${staffMembers.organizationId}
          AND sll.staff_member_id = ${staffMembers.id}
          AND sll.location_id = ${scope.locationId}
          AND sll.status = 'active'
      )`,
    );
  }

  if (search.length > 0) {
    const norm = normalizeSearchText(search);
    const digits = extractDigits(search);
    const clauses = [];
    if (norm.length > 0) {
      const pat = `%${escapeIlike(norm)}%`;
      clauses.push(ilike(persons.fullNameNormalized, pat));
      clauses.push(ilike(persons.email, pat));
      clauses.push(ilike(staffMembers.jobTitle, `%${escapeIlike(search)}%`));
      clauses.push(
        ilike(professionalProfiles.displayName, `%${escapeIlike(search)}%`),
      );
      clauses.push(
        ilike(professionalProfiles.specialty, `%${escapeIlike(search)}%`),
      );
    }
    if (digits.length >= 3) {
      const dPat = `%${escapeIlike(digits)}%`;
      clauses.push(ilike(persons.phoneE164, dPat));
    }
    if (clauses.length > 0) {
      const orClause = or(...clauses);
      if (orClause) conditions.push(orClause);
    }
  }

  const combinedWhere = and(...conditions);

  const pendingCountConditions = [
    eq(staffMembers.organizationId, scope.organizationId),
    openPendingExistsSql,
  ];
  if (status !== "all") {
    pendingCountConditions.push(eq(staffMembers.status, status));
  }
  if (locationFilter === "current") {
    pendingCountConditions.push(
      sql`EXISTS (
        SELECT 1 FROM staff_location_links sll
        WHERE sll.organization_id = ${staffMembers.organizationId}
          AND sll.staff_member_id = ${staffMembers.id}
          AND sll.location_id = ${scope.locationId}
          AND sll.status = 'active'
      )`,
    );
  }

  const [countRows, summaryCountsRows, pendingCountRows, rows, orgLocations] =
    await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(staffMembers)
        .innerJoin(
          persons,
          and(
            eq(persons.id, staffMembers.personId),
            eq(persons.organizationId, staffMembers.organizationId),
          ),
        )
        .leftJoin(
          professionalProfiles,
          and(
            eq(professionalProfiles.staffMemberId, staffMembers.id),
            eq(professionalProfiles.organizationId, staffMembers.organizationId),
          ),
        )
        .where(combinedWhere),
      db
        .select({
          status: staffMembers.status,
          hasActiveProf: sql<boolean>`(${professionalProfiles.id} IS NOT NULL AND ${professionalProfiles.status} = 'active')`,
          count: sql<number>`count(*)::int`,
        })
        .from(staffMembers)
        .leftJoin(
          professionalProfiles,
          and(
            eq(professionalProfiles.staffMemberId, staffMembers.id),
            eq(professionalProfiles.organizationId, staffMembers.organizationId),
          ),
        )
        .where(eq(staffMembers.organizationId, scope.organizationId))
        .groupBy(
          staffMembers.status,
          sql`(${professionalProfiles.id} IS NOT NULL AND ${professionalProfiles.status} = 'active')`,
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(staffMembers)
        .where(and(...pendingCountConditions)),
      db
        .select({
          id: staffMembers.id,
          personId: persons.id,
          fullName: persons.fullName,
          phoneE164: persons.phoneE164,
          contactStatus: persons.contactStatus,
          email: persons.email,
          userId: persons.userId,
          jobTitle: staffMembers.jobTitle,
          status: staffMembers.status,
          version: staffMembers.version,
          createdAt: staffMembers.createdAt,
          updatedAt: staffMembers.updatedAt,
          inactivatedAt: staffMembers.inactivatedAt,
          profId: professionalProfiles.id,
          profDisplayName: professionalProfiles.displayName,
          profSpecialty: professionalProfiles.specialty,
          profColorToken: professionalProfiles.colorToken,
          profAcceptsBookings: professionalProfiles.acceptsBookings,
          profStatus: professionalProfiles.status,
          profVersion: professionalProfiles.version,
          customerProfileId: customerProfiles.id,
        })
        .from(staffMembers)
        .innerJoin(
          persons,
          and(
            eq(persons.id, staffMembers.personId),
            eq(persons.organizationId, staffMembers.organizationId),
          ),
        )
        .leftJoin(
          professionalProfiles,
          and(
            eq(professionalProfiles.staffMemberId, staffMembers.id),
            eq(professionalProfiles.organizationId, staffMembers.organizationId),
          ),
        )
        .leftJoin(
          customerProfiles,
          and(
            eq(customerProfiles.personId, persons.id),
            eq(customerProfiles.organizationId, staffMembers.organizationId),
          ),
        )
        .where(combinedWhere)
        .orderBy(desc(staffMembers.createdAt), asc(persons.fullNameNormalized))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      listActiveOrgLocations(db, scope.organizationId),
    ]);

  const openPendingsByPerson = await loadOpenPendingsMapByPersonIds(
    db,
    scope.organizationId,
    "professional",
    rows.map((r) => r.personId),
  );

  const staffIds = rows.map((r) => r.id);
  const linksMap = new Map<string, StaffLocationSummaryDTO[]>();
  if (staffIds.length > 0) {
    const linkRows = await db
      .select({
        staffMemberId: staffLocationLinks.staffMemberId,
        locationId: locations.id,
        locationName: locations.name,
        locationSlug: locations.slug,
      })
      .from(staffLocationLinks)
      .innerJoin(
        locations,
        and(
          eq(locations.id, staffLocationLinks.locationId),
          eq(locations.organizationId, staffLocationLinks.organizationId),
        ),
      )
      .where(
        and(
          eq(staffLocationLinks.organizationId, scope.organizationId),
          eq(staffLocationLinks.status, "active"),
          inArray(staffLocationLinks.staffMemberId, staffIds),
        ),
      )
      .orderBy(asc(locations.name));

    for (const l of linkRows) {
      const list = linksMap.get(l.staffMemberId) ?? [];
      list.push({
        locationId: l.locationId,
        locationName: l.locationName,
        locationSlug: l.locationSlug,
      });
      linksMap.set(l.staffMemberId, list);
    }
  }

  let activeCount = 0;
  let inactiveCount = 0;
  let professionalsActiveCount = 0;
  for (const row of summaryCountsRows) {
    if (row.status === "active") {
      activeCount += row.count;
      if (row.hasActiveProf) professionalsActiveCount += row.count;
    } else {
      inactiveCount += row.count;
    }
  }

  const total = countRows[0]?.count ?? 0;
  const pendingCorrectionCount = pendingCountRows[0]?.count ?? 0;
  const items: TeamMemberSummaryDTO[] = rows.map((row) => {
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
      email: row.email,
      jobTitle: row.jobTitle,
      status: row.status,
      version: row.version,
      hasLinkedUserAccount: row.userId !== null,
      isAlsoCustomer: row.customerProfileId !== null,
      locations: linksMap.get(row.id) ?? [],
      professional: row.profId
        ? {
            id: row.profId,
            displayName: row.profDisplayName!,
            specialty: row.profSpecialty,
            colorToken: row.profColorToken!,
            acceptsBookings: row.profAcceptsBookings!,
            status: row.profStatus!,
            version: row.profVersion!,
          }
        : null,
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
      professionalsActive: professionalsActiveCount,
      pendingCorrection: pendingCorrectionCount,
    },
    organizationLocations: orgLocations,
  };
}

/**
 * Permite vincular uma pessoa já cadastrada no mesmo salão (ex.: um cliente)
 * à equipe/profissional sem duplicar o registro em `persons`.
 */
export async function listLinkablePersonsForTeam(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<LinkablePersonDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:manage",
  });

  const db = getDb();
  const rows = await db
    .select({
      personId: persons.id,
      fullName: persons.fullName,
      phoneE164: persons.phoneE164,
      contactStatus: persons.contactStatus,
      email: persons.email,
      customerProfileId: customerProfiles.id,
    })
    .from(persons)
    .leftJoin(
      staffMembers,
      and(
        eq(staffMembers.personId, persons.id),
        eq(staffMembers.organizationId, persons.organizationId),
      ),
    )
    .leftJoin(
      customerProfiles,
      and(
        eq(customerProfiles.personId, persons.id),
        eq(customerProfiles.organizationId, persons.organizationId),
      ),
    )
    .where(
      and(
        eq(persons.organizationId, scope.organizationId),
        sql`${staffMembers.id} IS NULL`,
      ),
    )
    .orderBy(asc(persons.fullNameNormalized))
    .limit(50);

  return rows.map((r) => ({
    personId: r.personId,
    fullName: r.fullName,
    phoneDisplay: formatPhoneOrPending(r.phoneE164),
    email: r.email,
    isCustomer: r.customerProfileId !== null,
  }));
}

export async function getTeamMemberDetail(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  staffId: string;
}): Promise<TeamMemberDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:view",
  });

  const validId = teamMemberIdParamSchema.safeParse(params.staffId);
  if (!validId.success) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }

  const detail = await loadTeamMemberDetailInOrg(
    getDb(),
    scope.organizationId,
    validId.data,
  );
  if (!detail) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }
  return detail;
}

export async function createTeamMember(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<TeamMemberDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:manage",
  });

  const parsed = createTeamMemberInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do colaborador inválidos.",
    );
  }

  const data = parsed.data;
  const targetLocationIds =
    data.locationIds.length > 0
      ? Array.from(new Set(data.locationIds))
      : [scope.locationId];

  const db = getDb();

  try {
    return await db.transaction(async (tx) => {
      // Valida que TODAS as unidades pertencem à mesma organização e estão ativas
      const validLocs = await tx
        .select({ id: locations.id })
        .from(locations)
        .where(
          and(
            eq(locations.organizationId, scope.organizationId),
            eq(locations.status, "active"),
            inArray(locations.id, targetLocationIds),
          ),
        );

      if (validLocs.length !== targetLocationIds.length) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Uma ou mais unidades selecionadas não pertencem a este salão.",
        );
      }

      let personId: string;
      let resolvedFullName: string;

      if (data.existingPersonId) {
        const [existingPerson] = await tx
          .select({
            id: persons.id,
            fullName: persons.fullName,
          })
          .from(persons)
          .where(
            and(
              eq(persons.organizationId, scope.organizationId),
              eq(persons.id, data.existingPersonId),
            ),
          )
          .limit(1);

        if (!existingPerson) {
          throw new DomainError(
            "NOT_FOUND",
            "Pessoa selecionada não encontrada neste salão.",
          );
        }

        const [alreadyStaff] = await tx
          .select({ id: staffMembers.id })
          .from(staffMembers)
          .where(
            and(
              eq(staffMembers.organizationId, scope.organizationId),
              eq(staffMembers.personId, existingPerson.id),
            ),
          )
          .limit(1);

        if (alreadyStaff) {
          throw new DomainError(
            "CONFLICT",
            "Esta pessoa já está cadastrada na equipe deste salão.",
          );
        }

        personId = existingPerson.id;
        resolvedFullName = existingPerson.fullName;
      } else {
        const normalizedPhone = normalizePhoneNumber(data.phone ?? "");
        if (!normalizedPhone || !data.fullName) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Nome completo e celular válidos são obrigatórios.",
          );
        }

        if (data.cpf) {
          const [dupCpf] = await tx
            .select({ id: persons.id })
            .from(persons)
            .where(
              and(
                eq(persons.organizationId, scope.organizationId),
                eq(persons.cpf, data.cpf),
              ),
            )
            .limit(1);
          if (dupCpf) {
            throw new DomainError(
              "CONFLICT",
              "Já existe uma pessoa cadastrada com este CPF neste salão. Use a opção de vincular pessoa existente.",
            );
          }
        }

        const [insertedPerson] = await tx
          .insert(persons)
          .values({
            organizationId: scope.organizationId,
            userId: null,
            fullName: data.fullName,
            fullNameNormalized: normalizeSearchText(data.fullName),
            phoneRaw: normalizedPhone.formatted,
            phoneE164: normalizedPhone.e164,
            email: data.email,
            cpf: data.cpf,
            address: data.address,
            status: "active",
            version: 1,
          })
          .returning();

        personId = insertedPerson!.id;
        resolvedFullName = insertedPerson!.fullName;
      }

      const [staff] = await tx
        .insert(staffMembers)
        .values({
          organizationId: scope.organizationId,
          personId,
          jobTitle: data.jobTitle,
          notes: data.notes,
          status: "active",
          version: 1,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning();

      await tx.insert(staffLocationLinks).values(
        targetLocationIds.map((locationId) => ({
          organizationId: scope.organizationId,
          staffMemberId: staff!.id,
          locationId,
          status: "active" as const,
        })),
      );

      let professionalId: string | null = null;
      if (data.isProfessional) {
        const [prof] = await tx
          .insert(professionalProfiles)
          .values({
            organizationId: scope.organizationId,
            personId,
            staffMemberId: staff!.id,
            displayName: data.displayName ?? resolvedFullName,
            specialty: data.specialty,
            colorToken: data.colorToken,
            acceptsBookings: data.acceptsBookings,
            status: "active",
            version: 1,
            createdByUserId: params.actor.userId,
            updatedByUserId: params.actor.userId,
          })
          .returning();
        professionalId = prof!.id;
      }

      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "staff.created",
          targetType: "staff_member",
          targetId: staff!.id,
          outcome: "succeeded",
          metadata: {
            reusedExistingPerson: Boolean(data.existingPersonId),
            linkedLocationsCount: targetLocationIds.length,
            isProfessional: data.isProfessional,
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );

      if (professionalId) {
        await recordAuditEvent(
          {
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            actorUserId: params.actor.userId,
            action: "professional.enabled",
            targetType: "professional_profile",
            targetId: professionalId,
            outcome: "succeeded",
            metadata: {
              acceptsBookings: data.acceptsBookings,
              colorToken: data.colorToken,
            },
            ipAddress: params.ipAddress,
            userAgent: params.userAgent,
          },
          tx,
        );
      }

      const detail = await loadTeamMemberDetailInOrg(
        tx,
        scope.organizationId,
        staff!.id,
      );
      if (!detail) {
        throw new DomainError(
          "NOT_FOUND",
          "Não foi possível carregar o membro recém-cadastrado.",
        );
      }
      return detail;
    });
  } catch (error) {
    const pg = getPgError(error);
    if (pg.code === "23505") {
      if (pg.constraint === "persons_org_cpf_uidx") {
        throw new DomainError(
          "CONFLICT",
          "Já existe uma pessoa com este CPF neste salão.",
        );
      }
      if (pg.constraint === "staff_members_org_person_uq") {
        throw new DomainError(
          "CONFLICT",
          "Esta pessoa já pertence à equipe deste salão.",
        );
      }
    }
    throw error;
  }
}

export async function updateTeamMember(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  staffId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<TeamMemberDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:manage",
  });

  const validId = teamMemberIdParamSchema.safeParse(params.staffId);
  if (!validId.success) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }

  const parsed = updateTeamMemberInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do colaborador inválidos.",
    );
  }

  const data = parsed.data;
  const targetLocationIds = Array.from(new Set(data.locationIds));
  const db = getDb();

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: staffMembers.id,
          personId: staffMembers.personId,
          version: staffMembers.version,
        })
        .from(staffMembers)
        .where(
          and(
            eq(staffMembers.organizationId, scope.organizationId),
            eq(staffMembers.id, validId.data),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new DomainError(
          "NOT_FOUND",
          "Membro da equipe não encontrado neste salão.",
        );
      }

      const validLocs = await tx
        .select({ id: locations.id })
        .from(locations)
        .where(
          and(
            eq(locations.organizationId, scope.organizationId),
            eq(locations.status, "active"),
            inArray(locations.id, targetLocationIds),
          ),
        );

      if (validLocs.length !== targetLocationIds.length) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Uma ou mais unidades selecionadas não pertencem a este salão.",
        );
      }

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
      const [updatedStaff] = await tx
        .update(staffMembers)
        .set({
          jobTitle: data.jobTitle,
          notes: data.notes,
          updatedByUserId: params.actor.userId,
          updatedAt: now,
          version: sql`${staffMembers.version} + 1`,
        })
        .where(
          and(
            eq(staffMembers.organizationId, scope.organizationId),
            eq(staffMembers.id, validId.data),
            eq(staffMembers.version, data.expectedVersion),
          ),
        )
        .returning({ id: staffMembers.id, version: staffMembers.version });

      if (!updatedStaff) {
        throw new DomainError(
          "CONFLICT",
          "Este cadastro foi atualizado por outra pessoa. Recarregue antes de salvar novamente.",
        );
      }

      await tx
        .update(persons)
        .set({
          fullName: data.fullName,
          fullNameNormalized: normalizeSearchText(data.fullName),
          phoneRaw: data.phone.raw,
          phoneE164: data.phone.e164,
          contactStatus: "valid",
          email: data.email,
          cpf: data.cpf,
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
        address: data.address,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });

      // Sincroniza vínculos de unidade (soft-inativa desmarcados, reativa/cria marcados)
      const currentLinks = await tx
        .select({
          id: staffLocationLinks.id,
          locationId: staffLocationLinks.locationId,
          status: staffLocationLinks.status,
        })
        .from(staffLocationLinks)
        .where(
          and(
            eq(staffLocationLinks.organizationId, scope.organizationId),
            eq(staffLocationLinks.staffMemberId, existing.id),
          ),
        );

      const targetSet = new Set(targetLocationIds);
      const currentMap = new Map(currentLinks.map((l) => [l.locationId, l]));

      for (const link of currentLinks) {
        const shouldBeActive = targetSet.has(link.locationId);
        const desiredStatus = shouldBeActive ? "active" : "inactive";
        if (link.status !== desiredStatus) {
          await tx
            .update(staffLocationLinks)
            .set({ status: desiredStatus, updatedAt: now })
            .where(eq(staffLocationLinks.id, link.id));
        }
      }

      const toInsert = targetLocationIds.filter((locId) => !currentMap.has(locId));
      if (toInsert.length > 0) {
        await tx.insert(staffLocationLinks).values(
          toInsert.map((locationId) => ({
            organizationId: scope.organizationId,
            staffMemberId: existing.id,
            locationId,
            status: "active" as const,
          })),
        );
      }

      // Sincroniza perfil profissional
      const [existingProf] = await tx
        .select()
        .from(professionalProfiles)
        .where(
          and(
            eq(professionalProfiles.organizationId, scope.organizationId),
            eq(professionalProfiles.staffMemberId, existing.id),
          ),
        )
        .limit(1);

      if (data.isProfessional) {
        if (existingProf) {
          await tx
            .update(professionalProfiles)
            .set({
              displayName: data.displayName ?? data.fullName,
              specialty: data.specialty,
              colorToken: data.colorToken,
              acceptsBookings: data.acceptsBookings,
              status: "active",
              inactivatedAt: null,
              updatedByUserId: params.actor.userId,
              updatedAt: now,
              version: sql`${professionalProfiles.version} + 1`,
            })
            .where(eq(professionalProfiles.id, existingProf.id));

          await recordAuditEvent(
            {
              organizationId: scope.organizationId,
              locationId: scope.locationId,
              actorUserId: params.actor.userId,
              action:
                existingProf.status === "inactive"
                  ? "professional.restored"
                  : "professional.updated",
              targetType: "professional_profile",
              targetId: existingProf.id,
              outcome: "succeeded",
              metadata: {
                acceptsBookings: data.acceptsBookings,
                colorToken: data.colorToken,
              },
              ipAddress: params.ipAddress,
              userAgent: params.userAgent,
            },
            tx,
          );
        } else {
          const [createdProf] = await tx
            .insert(professionalProfiles)
            .values({
              organizationId: scope.organizationId,
              personId: existing.personId,
              staffMemberId: existing.id,
              displayName: data.displayName ?? data.fullName,
              specialty: data.specialty,
              colorToken: data.colorToken,
              acceptsBookings: data.acceptsBookings,
              status: "active",
              version: 1,
              createdByUserId: params.actor.userId,
              updatedByUserId: params.actor.userId,
            })
            .returning();

          await recordAuditEvent(
            {
              organizationId: scope.organizationId,
              locationId: scope.locationId,
              actorUserId: params.actor.userId,
              action: "professional.enabled",
              targetType: "professional_profile",
              targetId: createdProf!.id,
              outcome: "succeeded",
              metadata: {
                acceptsBookings: data.acceptsBookings,
                colorToken: data.colorToken,
              },
              ipAddress: params.ipAddress,
              userAgent: params.userAgent,
            },
            tx,
          );
        }
      } else if (existingProf && existingProf.status === "active") {
        await tx
          .update(professionalProfiles)
          .set({
            status: "inactive",
            inactivatedAt: now,
            updatedByUserId: params.actor.userId,
            updatedAt: now,
            version: sql`${professionalProfiles.version} + 1`,
          })
          .where(eq(professionalProfiles.id, existingProf.id));

        await recordAuditEvent(
          {
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            actorUserId: params.actor.userId,
            action: "professional.inactivated",
            targetType: "professional_profile",
            targetId: existingProf.id,
            outcome: "succeeded",
            metadata: {},
            ipAddress: params.ipAddress,
            userAgent: params.userAgent,
          },
          tx,
        );
      }

      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "staff.updated",
          targetType: "staff_member",
          targetId: existing.id,
          outcome: "succeeded",
          metadata: {
            newVersion: updatedStaff.version,
            linkedLocationsCount: targetLocationIds.length,
            isProfessional: data.isProfessional,
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );

      const detail = await loadTeamMemberDetailInOrg(
        tx,
        scope.organizationId,
        existing.id,
      );
      if (!detail) {
        throw new DomainError(
          "NOT_FOUND",
          "Membro da equipe não encontrado neste salão.",
        );
      }
      return detail;
    });
  } catch (error) {
    const pg = getPgError(error);
    if (pg.code === "23505" && pg.constraint === "persons_org_cpf_uidx") {
      throw new DomainError(
        "CONFLICT",
        "Já existe outro cadastro com este CPF neste salão.",
      );
    }
    throw error;
  }
}

export async function setTeamMemberStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  staffId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<TeamMemberDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:manage",
  });

  const validId = teamMemberIdParamSchema.safeParse(params.staffId);
  if (!validId.success) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }

  const parsed = setTeamMemberStatusInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Solicitação inválida.",
    );
  }

  const { status, expectedVersion } = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: staffMembers.id, status: staffMembers.status })
      .from(staffMembers)
      .where(
        and(
          eq(staffMembers.organizationId, scope.organizationId),
          eq(staffMembers.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Membro da equipe não encontrado neste salão.",
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(staffMembers)
      .set({
        status,
        inactivatedAt: status === "inactive" ? now : null,
        updatedAt: now,
        updatedByUserId: params.actor.userId,
        version: sql`${staffMembers.version} + 1`,
      })
      .where(
        and(
          eq(staffMembers.organizationId, scope.organizationId),
          eq(staffMembers.id, validId.data),
          eq(staffMembers.version, expectedVersion),
        ),
      )
      .returning({ id: staffMembers.id, version: staffMembers.version });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este cadastro foi atualizado por outra pessoa. Recarregue antes de alterar a situação.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action:
          status === "inactive" ? "staff.inactivated" : "staff.restored",
        targetType: "staff_member",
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

    const detail = await loadTeamMemberDetailInOrg(
      tx,
      scope.organizationId,
      existing.id,
    );
    if (!detail) {
      throw new DomainError(
        "NOT_FOUND",
        "Membro da equipe não encontrado neste salão.",
      );
    }
    return detail;
  });
}

/**
 * Resolve manualmente uma pendência revisada do cadastro de equipe/profissional.
 * Reutiliza `team:manage` (sem criar nova permissão) e bloqueia resolução de celular
 * ausente antes de salvar um telefone E.164 válido.
 */
export async function resolveTeamPending(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  staffId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<TeamMemberDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "team:manage",
  });

  const validId = teamMemberIdParamSchema.safeParse(params.staffId);
  if (!validId.success) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }

  const db = getDb();
  const [existing] = await db
    .select({
      id: staffMembers.id,
      personId: staffMembers.personId,
    })
    .from(staffMembers)
    .where(
      and(
        eq(staffMembers.organizationId, scope.organizationId),
        eq(staffMembers.id, validId.data),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }

  await resolveSinglePersonPending(db, {
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    personId: existing.personId,
    entityScope: "professional",
    actorUserId: params.actor.userId,
    input: params.input,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const detail = await loadTeamMemberDetailInOrg(
    db,
    scope.organizationId,
    existing.id,
  );
  if (!detail) {
    throw new DomainError(
      "NOT_FOUND",
      "Membro da equipe não encontrado neste salão.",
    );
  }
  return detail;
}
