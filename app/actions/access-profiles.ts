"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PersonStatus } from "@/db/schema/people";
import { isDomainError } from "@/lib/errors";
import type { TenantAccessProfileDTO } from "@/modules/access-profiles/schemas";
import {
  assignAccessProfileToMembership,
  createAccessProfile,
  revokeAccessProfileFromMembership,
  setAccessProfileStatus,
  updateAccessProfile,
} from "@/modules/access-profiles/service";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";

export type AccessProfileMutationState = {
  ok: boolean;
  error?: string;
  profile?: TenantAccessProfileDTO;
};

export async function createAccessProfileAction(
  organizationSlug: string,
  _prevState: AccessProfileMutationState,
  formData: FormData,
): Promise<AccessProfileMutationState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const permissions = formData
      .getAll("permissions")
      .map((v) => String(v).trim())
      .filter(Boolean);

    const created = await createAccessProfile({
      actor,
      organizationSlug,
      input: {
        name: String(formData.get("name") ?? ""),
        description: String(formData.get("description") ?? ""),
        permissions,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}`, "layout");
    return { ok: true, profile: created };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível criar o perfil de acesso." };
  }
}

export async function updateAccessProfileAction(
  organizationSlug: string,
  profileId: string,
  _prevState: AccessProfileMutationState,
  formData: FormData,
): Promise<AccessProfileMutationState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const permissions = formData
      .getAll("permissions")
      .map((v) => String(v).trim())
      .filter(Boolean);

    const updated = await updateAccessProfile({
      actor,
      organizationSlug,
      profileId,
      input: {
        expectedVersion: Number(formData.get("expectedVersion") ?? 0),
        name: String(formData.get("name") ?? ""),
        description: String(formData.get("description") ?? ""),
        permissions,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}`, "layout");
    return { ok: true, profile: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível atualizar o perfil." };
  }
}

export async function setAccessProfileStatusAction(params: {
  organizationSlug: string;
  profileId: string;
  status: PersonStatus;
  expectedVersion: number;
  revokeExistingAssignments?: boolean;
}): Promise<{
  ok: boolean;
  error?: string;
  revokedAssignmentsCount?: number;
}> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await setAccessProfileStatus({
      actor,
      organizationSlug: params.organizationSlug,
      profileId: params.profileId,
      input: {
        status: params.status,
        expectedVersion: params.expectedVersion,
        revokeExistingAssignments: params.revokeExistingAssignments ?? true,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return {
      ok: true,
      revokedAssignmentsCount: result.revokedAssignmentsCount,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível alterar a situação do perfil.",
    };
  }
}

export async function assignAccessProfileAction(params: {
  organizationSlug: string;
  locationSlug: string;
  membershipId: string;
  profileId: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await assignAccessProfileToMembership({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      membershipId: params.membershipId,
      input: { profileId: params.profileId },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível atribuir o perfil." };
  }
}

export async function revokeAccessProfileAction(params: {
  organizationSlug: string;
  locationSlug: string;
  membershipId: string;
  profileId: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await revokeAccessProfileFromMembership({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      membershipId: params.membershipId,
      input: { profileId: params.profileId },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível revogar o perfil." };
  }
}
