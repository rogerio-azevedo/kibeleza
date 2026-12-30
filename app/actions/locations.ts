"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { createOrganizationLocation } from "@/modules/locations/service";

export type CreateLocationActionState = {
  ok: boolean;
  error?: string;
  locationName?: string;
  href?: string;
};

export async function createLocationAction(
  organizationSlug: string,
  _prevState: CreateLocationActionState,
  formData: FormData,
): Promise<CreateLocationActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const created = await createOrganizationLocation({
      actor,
      organizationSlug,
      input: {
        name: String(formData.get("name") ?? ""),
        slug: String(formData.get("slug") ?? ""),
        timezone: String(formData.get("timezone") ?? "America/Cuiaba"),
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}`);
    revalidatePath("/app/contextos");

    return {
      ok: true,
      locationName: created.name,
      href: created.href,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível criar a unidade agora.",
    };
  }
}
