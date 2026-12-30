import "server-only";
import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  account as accountTable,
  locations,
  memberships,
  organizations,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import {
  bootstrapInitialTenantSchema,
  type BootstrapInitialTenantInput,
} from "./schemas";

export type BootstrapResult = {
  organizationId: string;
  organizationSlug: string;
  locationId: string;
  locationSlug: string;
  ownerUserId: string;
  ownerEmail: string;
};

/**
 * Bootstrap controlado de organização, unidade inicial e proprietário.
 * Nunca exposto como cadastro público; executa integralmente em transação
 * e usa exclusivamente o algoritmo de hash de senha do Better Auth.
 */
export async function bootstrapInitialTenant(
  rawInput: BootstrapInitialTenantInput,
): Promise<BootstrapResult> {
  const parsed = bootstrapInitialTenantSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Parâmetros de bootstrap inválidos.",
    );
  }

  const data = parsed.data;
  const passwordHash = await hashPassword(data.ownerPassword);
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existingOrg] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, data.organizationSlug))
      .limit(1);

    if (existingOrg) {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma organização cadastrada com este identificador.",
      );
    }

    const [existingUser] = await tx
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.email, data.ownerEmail))
      .limit(1);

    if (existingUser) {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma conta cadastrada com este e-mail.",
      );
    }

    const now = new Date();
    const ownerUserId = crypto.randomUUID();

    await tx.insert(userTable).values({
      id: ownerUserId,
      name: data.ownerName,
      email: data.ownerEmail,
      emailVerified: true,
      accountStatus: "active",
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(accountTable).values({
      id: crypto.randomUUID(),
      accountId: ownerUserId,
      providerId: "credential",
      userId: ownerUserId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });

    const [org] = await tx
      .insert(organizations)
      .values({
        name: data.organizationName,
        slug: data.organizationSlug,
        status: "active",
      })
      .returning();

    const [loc] = await tx
      .insert(locations)
      .values({
        organizationId: org!.id,
        name: data.locationName,
        slug: data.locationSlug,
        timezone: data.locationTimezone,
        status: "active",
      })
      .returning();

    // Vínculo organizacional explícito (concede visão/gestão da organização)
    const [orgMembership] = await tx
      .insert(memberships)
      .values({
        userId: ownerUserId,
        organizationId: org!.id,
        locationId: null,
        scopeType: "organization",
        status: "active",
      })
      .returning();

    await tx.insert(roleAssignments).values({
      organizationId: org!.id,
      locationId: null,
      membershipId: orgMembership!.id,
      roleCode: "proprietario",
      status: "active",
      grantedByUserId: ownerUserId,
    });

    // Vínculo explícito na unidade inicial
    const [locMembership] = await tx
      .insert(memberships)
      .values({
        userId: ownerUserId,
        organizationId: org!.id,
        locationId: loc!.id,
        scopeType: "location",
        status: "active",
      })
      .returning();

    await tx.insert(roleAssignments).values({
      organizationId: org!.id,
      locationId: loc!.id,
      membershipId: locMembership!.id,
      roleCode: "proprietario",
      status: "active",
      grantedByUserId: ownerUserId,
    });

    await recordAuditEvent(
      {
        organizationId: org!.id,
        locationId: loc!.id,
        actorUserId: ownerUserId,
        action: "bootstrap.completed",
        targetType: "organization",
        targetId: org!.id,
        outcome: "succeeded",
        metadata: {
          organizationSlug: org!.slug,
          locationSlug: loc!.slug,
        },
      },
      tx,
    );

    return {
      organizationId: org!.id,
      organizationSlug: org!.slug,
      locationId: loc!.id,
      locationSlug: loc!.slug,
      ownerUserId,
      ownerEmail: data.ownerEmail,
    };
  });
}
