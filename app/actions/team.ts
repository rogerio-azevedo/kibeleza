"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PersonStatus } from "@/db/schema/people";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type { TeamMemberDetailDTO } from "@/modules/team/schemas";
import {
  createTeamMember,
  resolveTeamPending,
  setTeamMemberStatus,
  updateTeamMember,
} from "@/modules/team/service";

export type CreateTeamMemberActionState = {
  ok: boolean;
  error?: string;
  created?: {
    id: string;
    fullName: string;
    href: string;
  };
};

export async function createTeamMemberAction(
  organizationSlug: string,
  locationSlug: string,
  _prevState: CreateTeamMemberActionState,
  formData: FormData,
): Promise<CreateTeamMemberActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const existingPersonIdRaw = String(
      formData.get("existingPersonId") ?? "",
    ).trim();
    const locationIds = formData
      .getAll("locationIds")
      .map((v) => String(v).trim())
      .filter(Boolean);

    const created = await createTeamMember({
      actor,
      organizationSlug,
      locationSlug,
      input: {
        existingPersonId: existingPersonIdRaw || null,
        fullName: String(formData.get("fullName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        email: String(formData.get("email") ?? ""),
        cpf: String(formData.get("cpf") ?? ""),
        jobTitle: String(formData.get("jobTitle") ?? ""),
        notes: String(formData.get("notes") ?? ""),
        locationIds,
        isProfessional: formData.get("isProfessional") === "true",
        displayName: String(formData.get("displayName") ?? ""),
        specialty: String(formData.get("specialty") ?? ""),
        colorToken: String(formData.get("colorToken") ?? "terracotta"),
        acceptsBookings: formData.get("acceptsBookings") !== "false",
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}`, "layout");

    return {
      ok: true,
      created: {
        id: created.id,
        fullName: created.fullName,
        href: `/app/o/${organizationSlug}/u/${locationSlug}/equipe/${created.id}`,
      },
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível cadastrar o membro da equipe agora.",
    };
  }
}

export type UpdateTeamMemberActionState = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  member?: TeamMemberDetailDTO;
};

export async function updateTeamMemberAction(
  organizationSlug: string,
  locationSlug: string,
  staffId: string,
  _prevState: UpdateTeamMemberActionState,
  formData: FormData,
): Promise<UpdateTeamMemberActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const locationIds = formData
      .getAll("locationIds")
      .map((v) => String(v).trim())
      .filter(Boolean);

    const updated = await updateTeamMember({
      actor,
      organizationSlug,
      locationSlug,
      staffId,
      input: {
        expectedVersion: Number(formData.get("expectedVersion") ?? 0),
        fullName: String(formData.get("fullName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        email: String(formData.get("email") ?? ""),
        cpf: String(formData.get("cpf") ?? ""),
        jobTitle: String(formData.get("jobTitle") ?? ""),
        notes: String(formData.get("notes") ?? ""),
        locationIds,
        isProfessional: formData.get("isProfessional") === "true",
        displayName: String(formData.get("displayName") ?? ""),
        specialty: String(formData.get("specialty") ?? ""),
        colorToken: String(formData.get("colorToken") ?? "terracotta"),
        acceptsBookings: formData.get("acceptsBookings") !== "false",
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}`, "layout");
    return { ok: true, member: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return {
      ok: false,
      error: "Não foi possível atualizar o cadastro agora.",
    };
  }
}

export async function setTeamMemberStatusAction(params: {
  organizationSlug: string;
  locationSlug: string;
  staffId: string;
  status: PersonStatus;
  expectedVersion: number;
}): Promise<{ ok: boolean; error?: string; member?: TeamMemberDetailDTO }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await setTeamMemberStatus({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      staffId: params.staffId,
      input: {
        status: params.status,
        expectedVersion: params.expectedVersion,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, member: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível alterar a situação do colaborador agora.",
    };
  }
}

export async function resolveTeamPendingAction(params: {
  organizationSlug: string;
  locationSlug: string;
  staffId: string;
  pendingId: string;
  resolutionNotes: string;
}): Promise<{ ok: boolean; error?: string; member?: TeamMemberDetailDTO }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await resolveTeamPending({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      staffId: params.staffId,
      input: {
        pendingId: params.pendingId,
        resolutionNotes: params.resolutionNotes,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, member: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível registrar a resolução da pendência agora.",
    };
  }
}
