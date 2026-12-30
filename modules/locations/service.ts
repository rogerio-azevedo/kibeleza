import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { locations, memberships, roleAssignments } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireOrganizationAccess } from "@/modules/authorization/service";
import { createOrganizationLocationSchema } from "./schemas";

export type CreatedLocationDTO = {
  id: string;
  organizationId: string;
  organizationSlug: string;
  name: string;
  slug: string;
  timezone: string;
  status: "active" | "inactive";
  href: string;
};

/**
 * Permite que um Proprietário autorizado (`locations:manage`) crie novas unidades
 * exclusivamente dentro da própria organização, concedendo vínculo operacional explícito.
 */
export async function createOrganizationLocation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CreatedLocationDTO> {
  const scope = await requireOrganizationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    requiredPermission: "locations:manage",
  });

  const parsed = createOrganizationLocationSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da unidade inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: locations.id })
      .from(locations)
      .where(
        and(
          eq(locations.organizationId, scope.organizationId),
          eq(locations.slug, data.slug),
        ),
      )
      .limit(1);

    if (existing) {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma unidade com este identificador nesta organização.",
      );
    }

    const [created] = await tx
      .insert(locations)
      .values({
        organizationId: scope.organizationId,
        name: data.name,
        slug: data.slug,
        timezone: data.timezone,
        status: "active",
      })
      .returning();

    // Concede ao proprietário criador vínculo explícito na nova unidade.
    const [locMembership] = await tx
      .insert(memberships)
      .values({
        userId: params.actor.userId,
        organizationId: scope.organizationId,
        locationId: created!.id,
        scopeType: "location",
        status: "active",
      })
      .returning();

    await tx.insert(roleAssignments).values({
      organizationId: scope.organizationId,
      locationId: created!.id,
      membershipId: locMembership!.id,
      roleCode: "proprietario",
      status: "active",
      grantedByUserId: params.actor.userId,
    });

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: created!.id,
        actorUserId: params.actor.userId,
        action: "location.created",
        targetType: "location",
        targetId: created!.id,
        outcome: "succeeded",
        metadata: {
          locationSlug: created!.slug,
          timezone: created!.timezone,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      id: created!.id,
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      name: created!.name,
      slug: created!.slug,
      timezone: created!.timezone,
      status: created!.status,
      href: `/app/o/${scope.organizationSlug}/u/${created!.slug}`,
    };
  });
}
