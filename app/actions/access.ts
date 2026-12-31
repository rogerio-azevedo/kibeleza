"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import {
  getServerSession,
  requireAuthenticatedActor,
} from "@/modules/auth/session";
import {
  acceptInvitationByToken,
  createLocationInvitation,
  reissueLocationInvitation,
  revokeLocationInvitation,
} from "@/modules/invitations/service";
import { revokeLocationMembership } from "@/modules/memberships/service";
import { changeProfessionalAccountLink, type ProfessionalAccountLinkInput } from "@/modules/memberships/professional-account-link";

export type CreateInvitationActionState = {
  ok: boolean;
  error?: string;
  invitePath?: string;
  invitedEmail?: string;
  roleName?: string;
  professionalName?: string | null;
};

export async function createInvitationAction(
  organizationSlug: string,
  locationSlug: string,
  _prevState: CreateInvitationActionState,
  formData: FormData,
): Promise<CreateInvitationActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const email = String(formData.get("email") ?? "");
    const roleCode = String(formData.get("roleCode") ?? "");
    const expiresInHours = Number(formData.get("expiresInHours") ?? 72);
    const professionalId = String(formData.get("professionalId") ?? "") || undefined;

    const created = await createLocationInvitation({
      actor,
      organizationSlug,
      locationSlug,
      input: { email, roleCode, expiresInHours, professionalId },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}/u/${locationSlug}/acessos`);

    return {
      ok: true,
      invitePath: created.invitePath,
      invitedEmail: created.invitation.email,
      roleName: created.invitation.roleName,
      professionalName: created.invitation.professionalName,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível criar o convite agora.",
    };
  }
}

export async function regenerateLocationInviteLinkAction(params: {
  organizationSlug: string;
  locationSlug: string;
  invitationId: string;
}): Promise<
  | { ok: true; invitationId: string; invitePath: string; expiresAt: string }
  | { ok: false; error: string }
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const created = await reissueLocationInvitation({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      invitationId: params.invitationId,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/acessos`,
    );

    return {
      ok: true,
      invitationId: created.invitation.id,
      invitePath: created.invitePath,
      expiresAt: created.invitation.expiresAt,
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

export async function revokeInvitationAction(params: {
  organizationSlug: string;
  locationSlug: string;
  invitationId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await revokeLocationInvitation({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      invitationId: params.invitationId,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/acessos`,
    );
    return { ok: true };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível revogar o convite." };
  }
}

export async function revokeMembershipAction(params: {
  organizationSlug: string;
  locationSlug: string;
  membershipId: string;
  revokeSessions?: boolean;
}): Promise<{ ok: true; sessionsRevoked: number } | { ok: false; error: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await revokeLocationMembership({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      membershipId: params.membershipId,
      input: { revokeSessions: Boolean(params.revokeSessions) },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/acessos`,
    );
    return { ok: true, sessionsRevoked: result.sessionsRevoked };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível revogar o vínculo." };
  }
}

export type AcceptInvitationActionState = {
  ok: boolean;
  error?: string;
  destinationPath?: string;
  createdNewAccount?: boolean;
};

export async function acceptInvitationAction(
  token: string,
  _prevState: AcceptInvitationActionState,
  formData: FormData,
): Promise<AcceptInvitationActionState> {
  try {
    const hdrs = await headers();
    const sessionActor = await getServerSession(hdrs);
    const mode = String(formData.get("mode") ?? "");

    let body: unknown;
    if (mode === "existing_account") {
      body = { mode: "existing_account" };
    } else {
      const name = String(formData.get("name") ?? "");
      const password = String(formData.get("password") ?? "");
      const confirmPassword = String(formData.get("confirmPassword") ?? "");
      if (password !== confirmPassword) {
        return { ok: false, error: "A confirmação de senha não confere." };
      }
      body = { mode: "new_account", name, password };
    }

    const result = await acceptInvitationByToken({
      rawToken: token,
      body,
      sessionActor,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    return {
      ok: true,
      destinationPath: result.destinationPath,
      createdNewAccount: result.createdNewAccount,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível concluir o aceite do convite.",
    };
  }
}

export async function changeProfessionalAccountLinkAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: ProfessionalAccountLinkInput;
}): Promise<{ ok: true; sessionsRevoked: number } | { ok: false; error: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await changeProfessionalAccountLink({
      ...params,
      actor,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}/u/${params.locationSlug}/acessos`);
    return { ok: true, sessionsRevoked: result.sessionsRevoked };
  } catch (error) {
    return { ok: false, error: isDomainError(error) ? error.message : "Não foi possível alterar o vínculo profissional." };
  }
}
