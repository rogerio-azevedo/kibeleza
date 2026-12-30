"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  provisionSalon,
  reissueOwnerInvitation,
  revokeOwnerInvitation,
  updateOrganizationStatus,
} from "@/modules/platform/service";

export type ProvisionSalonActionState = {
  ok: boolean;
  error?: string;
  organizationId?: string;
  organizationName?: string;
  organizationSlug?: string;
  initialLocationName?: string;
  ownerEmail?: string;
  invitePath?: string;
};

export async function provisionSalonAction(
  _prevState: ProvisionSalonActionState,
  formData: FormData,
): Promise<ProvisionSalonActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const result = await provisionSalon(
      actor,
      {
        organizationName: String(formData.get("organizationName") ?? ""),
        organizationSlug: String(formData.get("organizationSlug") ?? ""),
        initialLocationName: String(formData.get("initialLocationName") ?? ""),
        initialLocationSlug: String(formData.get("initialLocationSlug") ?? ""),
        initialLocationTimezone: String(
          formData.get("initialLocationTimezone") ?? "America/Cuiaba",
        ),
        ownerEmail: String(formData.get("ownerEmail") ?? ""),
        expiresInHours: Number(formData.get("expiresInHours") ?? 72),
      },
      {
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      },
    );

    revalidatePath("/admin");
    revalidatePath("/admin/auditoria");

    return {
      ok: true,
      organizationId: result.organization.id,
      organizationName: result.organization.name,
      organizationSlug: result.organization.slug,
      initialLocationName: result.initialLocation.name,
      ownerEmail: result.ownerInvitation.email,
      invitePath: result.invitePath,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível cadastrar o salão agora. Tente novamente.",
    };
  }
}

export async function updateSalonStatusAction(params: {
  organizationId: string;
  status: "active" | "suspended";
}): Promise<
  | { ok: true; status: "active" | "suspended" }
  | { ok: false; error: string }
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const res = await updateOrganizationStatus(
      actor,
      params.organizationId,
      { status: params.status },
      {
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      },
    );
    revalidatePath("/admin");
    revalidatePath(`/admin/saloes/${params.organizationId}`);
    revalidatePath("/admin/auditoria");
    return { ok: true, status: res.status };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível atualizar o status da empresa.",
    };
  }
}

export type ReissueOwnerInviteActionState = {
  ok: boolean;
  error?: string;
  invitedEmail?: string;
  invitePath?: string;
};

export async function reissueOwnerInvitationAction(
  organizationId: string,
  _prevState: ReissueOwnerInviteActionState,
  formData: FormData,
): Promise<ReissueOwnerInviteActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const initialLocationIdRaw = String(
      formData.get("initialLocationId") ?? "",
    ).trim();

    const result = await reissueOwnerInvitation(
      actor,
      organizationId,
      {
        email: String(formData.get("email") ?? ""),
        initialLocationId:
          initialLocationIdRaw.length > 0 ? initialLocationIdRaw : undefined,
        expiresInHours: Number(formData.get("expiresInHours") ?? 72),
      },
      {
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      },
    );

    revalidatePath("/admin");
    revalidatePath(`/admin/saloes/${organizationId}`);
    revalidatePath("/admin/auditoria");

    return {
      ok: true,
      invitedEmail: result.invitation.email,
      invitePath: result.invitePath,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível emitir o convite de proprietário.",
    };
  }
}

export async function regenerateOwnerInviteLinkAction(params: {
  organizationId: string;
  email: string;
  initialLocationId?: string | null;
  expiresInHours?: number;
}): Promise<
  | { ok: true; invitationId: string; invitePath: string; expiresAt: string }
  | { ok: false; error: string }
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const result = await reissueOwnerInvitation(
      actor,
      params.organizationId,
      {
        email: params.email,
        initialLocationId: params.initialLocationId ?? undefined,
        expiresInHours: params.expiresInHours ?? 72,
      },
      {
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      },
    );

    revalidatePath("/admin");
    revalidatePath(`/admin/saloes/${params.organizationId}`);
    revalidatePath("/admin/auditoria");

    return {
      ok: true,
      invitationId: result.invitation.id,
      invitePath: result.invitePath,
      expiresAt: result.invitation.expiresAt,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível gerar um novo link de convite agora.",
    };
  }
}

export async function revokeOwnerInvitationAction(params: {
  organizationId: string;
  invitationId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await revokeOwnerInvitation(
      actor,
      params.organizationId,
      params.invitationId,
      {
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      },
    );
    revalidatePath("/admin");
    revalidatePath(`/admin/saloes/${params.organizationId}`);
    revalidatePath("/admin/auditoria");
    return { ok: true };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível revogar o convite." };
  }
}
