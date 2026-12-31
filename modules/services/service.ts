import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  professionalProfiles,
  professionalServices,
  serviceCategories,
  services,
  staffLocationLinks,
  staffMembers,
} from "@/db/schema";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import {
  createServiceCategorySchema,
  createServiceSchema,
  serviceIdParamSchema,
  setServiceStatusSchema,
  updateServiceSchema,
  upsertProfessionalServiceSchema,
  type LocationServicesCatalogDTO,
  type ServiceCatalogItemDTO,
  type ServiceCategoryDTO,
  type ServiceEnabledProfessionalDTO,
} from "./schemas";

export async function listLocationServicesCatalog(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  includeInactive?: boolean;
}): Promise<LocationServicesCatalogDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:view",
  });

  const db = getDb();

  const [catRows, svcRows, linkRows] = await Promise.all([
    db
      .select()
      .from(serviceCategories)
      .where(
        and(
          eq(serviceCategories.organizationId, scope.organizationId),
          eq(serviceCategories.status, "active"),
        ),
      )
      .orderBy(asc(serviceCategories.sortOrder), asc(serviceCategories.name)),
    db
      .select({
        id: services.id,
        name: services.name,
        description: services.description,
        categoryId: services.categoryId,
        categoryName: serviceCategories.name,
        durationMinutes: services.durationMinutes,
        priceCents: services.priceCents,
        suggestedReturnDays: services.suggestedReturnDays,
        bookable: services.bookable,
        status: services.status,
        version: services.version,
      })
      .from(services)
      .leftJoin(
        serviceCategories,
        and(
          eq(serviceCategories.id, services.categoryId),
          eq(serviceCategories.organizationId, services.organizationId),
        ),
      )
      .where(
        params.includeInactive
          ? eq(services.organizationId, scope.organizationId)
          : and(
              eq(services.organizationId, scope.organizationId),
              eq(services.status, "active"),
            ),
      )
      .orderBy(asc(services.nameNormalized)),
    db
      .select({
        id: professionalServices.id,
        professionalProfileId: professionalServices.professionalProfileId,
        professionalDisplayName: professionalProfiles.displayName,
        serviceId: professionalServices.serviceId,
        serviceName: services.name,
        baseDurationMinutes: services.durationMinutes,
        basePriceCents: services.priceCents,
        customDurationMinutes: professionalServices.customDurationMinutes,
        customPriceCents: professionalServices.customPriceCents,
        status: professionalServices.status,
      })
      .from(professionalServices)
      .innerJoin(
        professionalProfiles,
        and(
          eq(
            professionalProfiles.id,
            professionalServices.professionalProfileId,
          ),
          eq(
            professionalProfiles.organizationId,
            professionalServices.organizationId,
          ),
        ),
      )
      .innerJoin(
        services,
        and(
          eq(services.id, professionalServices.serviceId),
          eq(services.organizationId, professionalServices.organizationId),
        ),
      )
      .where(
        and(
          eq(professionalServices.organizationId, scope.organizationId),
          eq(professionalServices.locationId, scope.locationId),
          eq(professionalServices.status, "active"),
        ),
      )
      .orderBy(
        asc(professionalProfiles.displayName),
        asc(services.nameNormalized),
      ),
  ]);

  const profCountByService = new Map<string, number>();
  for (const l of linkRows) {
    profCountByService.set(
      l.serviceId,
      (profCountByService.get(l.serviceId) ?? 0) + 1,
    );
  }

  return {
    categories: catRows.map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      status: c.status,
    })),
    services: svcRows.map((s) => ({
      ...s,
      categoryName: s.categoryName ?? null,
      enabledProfessionalsCount: profCountByService.get(s.id) ?? 0,
    })),
    professionalLinks: linkRows.map((l) => ({
      ...l,
      effectiveDurationMinutes:
        l.customDurationMinutes ?? l.baseDurationMinutes,
      effectivePriceCents: l.customPriceCents ?? l.basePriceCents,
    })),
  };
}

export async function listEnabledProfessionalsForService(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  serviceId: string;
}): Promise<ServiceEnabledProfessionalDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:view",
  });

  const validSvcId = serviceIdParamSchema.safeParse(params.serviceId);
  if (!validSvcId.success) {
    throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
  }

  const db = getDb();
  const rows = await db
    .select({
      professionalProfileId: professionalProfiles.id,
      displayName: professionalProfiles.displayName,
      specialty: professionalProfiles.specialty,
      colorToken: professionalProfiles.colorToken,
      baseDuration: services.durationMinutes,
      basePrice: services.priceCents,
      customDuration: professionalServices.customDurationMinutes,
      customPrice: professionalServices.customPriceCents,
    })
    .from(professionalServices)
    .innerJoin(
      services,
      and(
        eq(services.id, professionalServices.serviceId),
        eq(services.organizationId, professionalServices.organizationId),
        eq(services.status, "active"),
        eq(services.bookable, true),
      ),
    )
    .innerJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.id, professionalServices.professionalProfileId),
        eq(
          professionalProfiles.organizationId,
          professionalServices.organizationId,
        ),
        eq(professionalProfiles.status, "active"),
        eq(professionalProfiles.acceptsBookings, true),
      ),
    )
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
        eq(staffLocationLinks.locationId, scope.locationId),
        eq(staffLocationLinks.status, "active"),
      ),
    )
    .where(
      and(
        eq(professionalServices.organizationId, scope.organizationId),
        eq(professionalServices.locationId, scope.locationId),
        eq(professionalServices.serviceId, validSvcId.data),
        eq(professionalServices.status, "active"),
      ),
    )
    .orderBy(asc(professionalProfiles.displayName));

  return rows.map((r) => ({
    professionalProfileId: r.professionalProfileId,
    displayName: r.displayName,
    specialty: r.specialty,
    colorToken: r.colorToken,
    effectiveDurationMinutes: r.customDuration ?? r.baseDuration,
    effectivePriceCents: r.customPrice ?? r.basePrice,
  }));
}

export async function createServiceCategory(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ServiceCategoryDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const parsed = createServiceCategorySchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da categoria inválidos.",
    );
  }

  const nameNormalized = normalizeSearchText(parsed.data.name);
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: serviceCategories.id })
      .from(serviceCategories)
      .where(
        and(
          eq(serviceCategories.organizationId, scope.organizationId),
          eq(serviceCategories.nameNormalized, nameNormalized),
        ),
      )
      .limit(1);

    if (existing) {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma categoria com este nome neste salão.",
      );
    }

    const [created] = await tx
      .insert(serviceCategories)
      .values({
        organizationId: scope.organizationId,
        name: parsed.data.name,
        nameNormalized,
        status: "active",
      })
      .returning();

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "service_category.created",
        targetType: "service_category",
        targetId: created!.id,
        outcome: "succeeded",
        metadata: { categoryName: created!.name },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      id: created!.id,
      name: created!.name,
      sortOrder: created!.sortOrder,
      status: created!.status,
    };
  });
}

export async function createService(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ServiceCatalogItemDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const parsed = createServiceSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do serviço inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    let categoryName: string | null = null;
    if (data.categoryId) {
      const [cat] = await tx
        .select({ id: serviceCategories.id, name: serviceCategories.name })
        .from(serviceCategories)
        .where(
          and(
            eq(serviceCategories.organizationId, scope.organizationId),
            eq(serviceCategories.id, data.categoryId),
          ),
        )
        .limit(1);
      if (!cat) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Categoria selecionada não pertence a este salão.",
        );
      }
      categoryName = cat.name;
    }

    const [created] = await tx
      .insert(services)
      .values({
        organizationId: scope.organizationId,
        categoryId: data.categoryId,
        name: data.name,
        nameNormalized: normalizeSearchText(data.name),
        description: data.description,
        durationMinutes: data.durationMinutes,
        priceCents: data.priceCents,
        suggestedReturnDays: data.suggestedReturnDays,
        bookable: data.bookable,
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
        action: "service.created",
        targetType: "service",
        targetId: created!.id,
        outcome: "succeeded",
        metadata: {
          durationMinutes: created!.durationMinutes,
          hasPrice: created!.priceCents !== null,
          bookable: created!.bookable,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      id: created!.id,
      name: created!.name,
      description: created!.description,
      categoryId: created!.categoryId,
      categoryName,
      durationMinutes: created!.durationMinutes,
      priceCents: created!.priceCents,
      suggestedReturnDays: created!.suggestedReturnDays,
      bookable: created!.bookable,
      status: created!.status,
      version: created!.version,
      enabledProfessionalsCount: 0,
    };
  });
}

export async function updateService(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  serviceId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ServiceCatalogItemDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const validId = serviceIdParamSchema.safeParse(params.serviceId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
  }

  const parsed = updateServiceSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do serviço inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
    }

    let categoryName: string | null = null;
    if (data.categoryId) {
      const [cat] = await tx
        .select({ id: serviceCategories.id, name: serviceCategories.name })
        .from(serviceCategories)
        .where(
          and(
            eq(serviceCategories.organizationId, scope.organizationId),
            eq(serviceCategories.id, data.categoryId),
          ),
        )
        .limit(1);
      if (!cat) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Categoria selecionada não pertence a este salão.",
        );
      }
      categoryName = cat.name;
    }

    const [updated] = await tx
      .update(services)
      .set({
        categoryId: data.categoryId,
        name: data.name,
        nameNormalized: normalizeSearchText(data.name),
        description: data.description,
        durationMinutes: data.durationMinutes,
        priceCents: data.priceCents,
        suggestedReturnDays: data.suggestedReturnDays,
        bookable: data.bookable,
        updatedByUserId: params.actor.userId,
        updatedAt: new Date(),
        version: sql`${services.version} + 1`,
      })
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.id, existing.id),
          eq(services.version, data.expectedVersion),
        ),
      )
      .returning();

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este serviço foi atualizado por outra pessoa. Recarregue antes de salvar.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "service.updated",
        targetType: "service",
        targetId: updated.id,
        outcome: "succeeded",
        metadata: {
          newVersion: updated.version,
          durationMinutes: updated.durationMinutes,
          bookable: updated.bookable,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      id: updated.id,
      name: updated.name,
      description: updated.description,
      categoryId: updated.categoryId,
      categoryName,
      durationMinutes: updated.durationMinutes,
      priceCents: updated.priceCents,
      suggestedReturnDays: updated.suggestedReturnDays,
      bookable: updated.bookable,
      status: updated.status,
      version: updated.version,
      enabledProfessionalsCount: 0,
    };
  });
}

export async function setServiceStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  serviceId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ id: string; status: "active" | "inactive"; version: number }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const validId = serviceIdParamSchema.safeParse(params.serviceId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
  }

  const parsed = setServiceStatusSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", "Solicitação inválida.");
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.id, validId.data),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
    }

    const now = new Date();
    const [updated] = await tx
      .update(services)
      .set({
        status: parsed.data.status,
        inactivatedAt: parsed.data.status === "inactive" ? now : null,
        updatedAt: now,
        updatedByUserId: params.actor.userId,
        version: sql`${services.version} + 1`,
      })
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.id, existing.id),
          eq(services.version, parsed.data.expectedVersion),
        ),
      )
      .returning({
        id: services.id,
        status: services.status,
        version: services.version,
      });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este serviço foi atualizado por outra pessoa. Recarregue antes de continuar.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action:
          parsed.data.status === "inactive"
            ? "service.inactivated"
            : "service.restored",
        targetType: "service",
        targetId: updated.id,
        outcome: "succeeded",
        metadata: { newStatus: updated.status, newVersion: updated.version },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return updated;
  });
}

export async function upsertProfessionalServiceLink(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ ok: true }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const parsed = upsertProfessionalServiceSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da habilitação inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    // Valida profissional vinculado à unidade e serviço da mesma organização
    const [validProf] = await tx
      .select({ id: professionalProfiles.id })
      .from(professionalProfiles)
      .innerJoin(
        staffMembers,
        and(
          eq(staffMembers.id, professionalProfiles.staffMemberId),
          eq(staffMembers.organizationId, professionalProfiles.organizationId),
        ),
      )
      .innerJoin(
        staffLocationLinks,
        and(
          eq(staffLocationLinks.staffMemberId, staffMembers.id),
          eq(staffLocationLinks.organizationId, staffMembers.organizationId),
          eq(staffLocationLinks.locationId, scope.locationId),
          eq(staffLocationLinks.status, "active"),
        ),
      )
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.id, data.professionalProfileId),
        ),
      )
      .limit(1);

    if (!validProf) {
      throw new DomainError(
        "NOT_FOUND",
        "Profissional não encontrado ou não vinculado a esta unidade.",
      );
    }

    const [validSvc] = await tx
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.id, data.serviceId),
        ),
      )
      .limit(1);

    if (!validSvc) {
      throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
    }

    const [existing] = await tx
      .select({ id: professionalServices.id })
      .from(professionalServices)
      .where(
        and(
          eq(professionalServices.organizationId, scope.organizationId),
          eq(professionalServices.locationId, scope.locationId),
          eq(
            professionalServices.professionalProfileId,
            data.professionalProfileId,
          ),
          eq(professionalServices.serviceId, data.serviceId),
        ),
      )
      .limit(1);

    const nextStatus = data.enabled ? "active" : "inactive";
    if (existing) {
      await tx
        .update(professionalServices)
        .set({
          customDurationMinutes: data.customDurationMinutes,
          customPriceCents: data.customPriceCents,
          status: nextStatus,
          updatedAt: new Date(),
        })
        .where(eq(professionalServices.id, existing.id));
    } else if (data.enabled) {
      await tx.insert(professionalServices).values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId: data.professionalProfileId,
        serviceId: data.serviceId,
        customDurationMinutes: data.customDurationMinutes,
        customPriceCents: data.customPriceCents,
        status: "active",
      });
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_service.updated",
        targetType: "professional_service",
        targetId: `${data.professionalProfileId}:${data.serviceId}`,
        outcome: "succeeded",
        metadata: {
          enabled: data.enabled,
          hasCustomDuration: data.customDurationMinutes !== null,
          hasCustomPrice: data.customPriceCents !== null,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { ok: true };
  });
}
