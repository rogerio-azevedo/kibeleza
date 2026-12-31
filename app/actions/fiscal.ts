"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { getServerSession } from "@/modules/auth/session";
import {
  createFiscalIssuer,
  testIssuerCertificateHomologation,
  updateFiscalIssuer,
  uploadIssuerCertificateA1,
  upsertFiscalProductProfile,
  upsertFiscalServiceProfile,
} from "@/modules/fiscal/issuers-service";
import {
  drainFiscalQueueForUnit,
  reconcileFiscalDocumentNow,
  regenerateFiscalDocumentPdf,
  reprocessFiscalDocument,
  requestFiscalDocumentCancellation,
} from "@/modules/fiscal/operations-service";

export type FiscalActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string };

async function getActionContext() {
  const actor = await getServerSession();
  if (!actor) {
    throw new Error("UNAUTHENTICATED");
  }
  const reqHeaders = await headers();
  return {
    actor,
    ipAddress: extractClientIp(reqHeaders),
    userAgent: reqHeaders.get("user-agent"),
  };
}

function handleActionError(error: unknown): { ok: false; error: string } {
  if (error instanceof Error && error.message === "UNAUTHENTICATED") {
    return { ok: false, error: "Sua sessão expirou. Faça login novamente." };
  }
  if (isDomainError(error)) {
    return { ok: false, error: error.message };
  }
  return {
    ok: false,
    error: "Não foi possível concluir a operação fiscal agora.",
  };
}

export async function createFiscalIssuerAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<FiscalActionResult<{ issuerId: string }>> {
  try {
    const ctx = await getActionContext();
    const issuer = await createFiscalIssuer({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { issuerId: issuer.id } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function updateFiscalIssuerAction(params: {
  organizationSlug: string;
  locationSlug: string;
  issuerId: string;
  input: unknown;
}): Promise<FiscalActionResult<{ version: number }>> {
  try {
    const ctx = await getActionContext();
    const issuer = await updateFiscalIssuer({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      issuerId: params.issuerId,
      input: params.input,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { version: issuer.version } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function uploadIssuerCertificateAction(params: {
  organizationSlug: string;
  locationSlug: string;
  issuerId: string;
  pfxBase64: string;
  password: string;
}): Promise<FiscalActionResult<{ fingerprint: string }>> {
  try {
    const ctx = await getActionContext();
    const cert = await uploadIssuerCertificateA1({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      issuerId: params.issuerId,
      input: { pfxBase64: params.pfxBase64, password: params.password },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { fingerprint: cert.sha256Fingerprint } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function testIssuerCertificateAction(params: {
  organizationSlug: string;
  locationSlug: string;
  issuerId: string;
}): Promise<FiscalActionResult<{ message: string }>> {
  try {
    const ctx = await getActionContext();
    const result = await testIssuerCertificateHomologation({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      issuerId: params.issuerId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { message: result.message } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function upsertFiscalServiceProfileAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<FiscalActionResult<{ profileId: string }>> {
  try {
    const ctx = await getActionContext();
    const profile = await upsertFiscalServiceProfile({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { profileId: profile.id } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function upsertFiscalProductProfileAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<FiscalActionResult<{ profileId: string }>> {
  try {
    const ctx = await getActionContext();
    const profile = await upsertFiscalProductProfile({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { profileId: profile.id } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function reprocessFiscalDocumentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
}): Promise<FiscalActionResult<{ jobId: string }>> {
  try {
    const ctx = await getActionContext();
    const res = await reprocessFiscalDocument({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      documentId: params.documentId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { jobId: res.jobId } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function reconcileFiscalDocumentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
}): Promise<FiscalActionResult<{ processed: number }>> {
  try {
    const ctx = await getActionContext();
    const res = await reconcileFiscalDocumentNow({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      documentId: params.documentId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { processed: res.processed } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function cancelFiscalDocumentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
  reason: string;
}): Promise<FiscalActionResult<{ jobId: string }>> {
  try {
    const ctx = await getActionContext();
    const res = await requestFiscalDocumentCancellation({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      documentId: params.documentId,
      input: { reason: params.reason },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { jobId: res.jobId } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function regenerateFiscalPdfAction(params: {
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
}): Promise<FiscalActionResult<{ processed: number }>> {
  try {
    const ctx = await getActionContext();
    const res = await regenerateFiscalDocumentPdf({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      documentId: params.documentId,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { processed: res.processed } };
  } catch (error) {
    return handleActionError(error);
  }
}

export async function drainFiscalQueueAction(params: {
  organizationSlug: string;
  locationSlug: string;
}): Promise<FiscalActionResult<{ processed: number }>> {
  try {
    const ctx = await getActionContext();
    const res = await drainFiscalQueueForUnit({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
    });
    revalidatePath(
      `/app/o/${params.organizationSlug}/u/${params.locationSlug}/fiscal`,
    );
    return { ok: true, data: { processed: res.processed } };
  } catch (error) {
    return handleActionError(error);
  }
}
