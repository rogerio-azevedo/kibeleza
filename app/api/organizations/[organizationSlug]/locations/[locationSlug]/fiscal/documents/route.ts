import { NextResponse } from "next/server";
import type {
  FiscalDocumentType,
  FiscalOfficialStatus,
  FiscalProcessingStatus,
} from "@/db/schema/fiscal";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { listFiscalDocumentsForLocation } from "@/modules/fiscal/operations-service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const url = new URL(request.url);
    const cmdNumRaw = url.searchParams.get("commandNumber");
    const result = await listFiscalDocumentsForLocation({
      actor,
      organizationSlug,
      locationSlug,
      documentType: (url.searchParams.get("documentType") ?? "all") as
        | FiscalDocumentType
        | "all",
      officialStatus: (url.searchParams.get("officialStatus") ?? "all") as
        | FiscalOfficialStatus
        | "all",
      processingStatus: (url.searchParams.get("processingStatus") ?? "all") as
        | FiscalProcessingStatus
        | "all",
      issuerId: url.searchParams.get("issuerId") ?? undefined,
      commandNumber: cmdNumRaw ? Number(cmdNumRaw) : undefined,
      dateFrom: url.searchParams.get("dateFrom") ?? undefined,
      dateTo: url.searchParams.get("dateTo") ?? undefined,
      pendingOnly: url.searchParams.get("pendingOnly") === "true",
      search: url.searchParams.get("search") ?? undefined,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
