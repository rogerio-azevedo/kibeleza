import { NextResponse } from "next/server";
import {
  FISCAL_ARTIFACT_KINDS,
  type FiscalArtifactKind,
} from "@/db/schema/fiscal";
import { DomainError } from "@/lib/errors";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { downloadFiscalArtifactForUser } from "@/modules/fiscal/operations-service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      documentId: string;
      artifactKind: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, documentId, artifactKind } =
      await context.params;

    if (
      !(FISCAL_ARTIFACT_KINDS as readonly string[]).includes(artifactKind)
    ) {
      throw new DomainError("NOT_FOUND", "Tipo de artefato fiscal inválido.");
    }

    const file = await downloadFiscalArtifactForUser({
      actor,
      organizationSlug,
      locationSlug,
      documentId,
      artifactKind: artifactKind as FiscalArtifactKind,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });

    const safeName = file.filename.replace(/[^A-Za-z0-9._-]/g, "_");
    return new NextResponse(new Uint8Array(file.content), {
      status: 200,
      headers: {
        "content-type": file.contentType,
        "content-disposition": `attachment; filename="${safeName}"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
        "x-artifact-sha256": file.sha256Hash,
      },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
