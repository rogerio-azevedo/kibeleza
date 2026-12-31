import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  testIssuerCertificateHomologation,
  uploadIssuerCertificateA1,
} from "@/modules/fiscal/issuers-service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      issuerId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, issuerId } = await context.params;

    const contentType = request.headers.get("content-type") ?? "";
    let input: unknown;
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      const password = String(formData.get("password") ?? "");
      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "Envie o arquivo PFX/P12 no campo 'file'." },
          { status: 400 },
        );
      }
      const arr = new Uint8Array(await file.arrayBuffer());
      input = {
        pfxBase64: Buffer.from(arr).toString("base64"),
        password,
      };
    } else {
      input = await request.json().catch(() => null);
    }

    const certificate = await uploadIssuerCertificateA1({
      actor,
      organizationSlug,
      locationSlug,
      issuerId,
      input,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ certificate }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PUT(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      issuerId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, issuerId } = await context.params;
    const result = await testIssuerCertificateHomologation({
      actor,
      organizationSlug,
      locationSlug,
      issuerId,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
