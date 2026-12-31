"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type {
  ConsentChannel,
  ConsentPurpose,
  ConsentStatus,
  PersonStatus,
} from "@/db/schema/people";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type {
  ConsentCollectionSource,
  CustomerDetailDTO,
  DuplicateCustomerMatchDTO,
} from "@/modules/customers/schemas";
import {
  createCustomer,
  recordCustomerConsent,
  resolveCustomerPending,
  setCustomerStatus,
  updateCustomer,
} from "@/modules/customers/service";

function extractAddressFromFormData(formData: FormData) {
  return {
    cep: String(formData.get("addressCep") ?? ""),
    street: String(formData.get("addressStreet") ?? ""),
    number: String(formData.get("addressNumber") ?? ""),
    complement: String(formData.get("addressComplement") ?? ""),
    neighborhood: String(formData.get("addressNeighborhood") ?? ""),
    city: String(formData.get("addressCity") ?? ""),
    state: String(formData.get("addressState") ?? ""),
  };
}

function extractInitialConsentsFromFormData(formData: FormData) {
  const consents: Array<{
    channel: ConsentChannel;
    purpose: ConsentPurpose;
    status: ConsentStatus;
    collectionSource: ConsentCollectionSource;
  }> = [];

  const mappings: Array<{
    field: string;
    channel: ConsentChannel;
    purpose: ConsentPurpose;
  }> = [
    {
      field: "consentWhatsappTransactional",
      channel: "whatsapp",
      purpose: "transactional",
    },
    {
      field: "consentWhatsappMarketing",
      channel: "whatsapp",
      purpose: "marketing",
    },
    {
      field: "consentEmailMarketing",
      channel: "email",
      purpose: "marketing",
    },
  ];

  for (const mapping of mappings) {
    const raw = String(formData.get(mapping.field) ?? "").trim();
    if (raw === "granted" || raw === "revoked") {
      consents.push({
        channel: mapping.channel,
        purpose: mapping.purpose,
        status: raw,
        collectionSource: "recepcao_balcao",
      });
    }
  }

  return consents;
}

export type CreateCustomerActionState = {
  ok: boolean;
  error?: string;
  duplicateMatches?: DuplicateCustomerMatchDTO[];
  createdCustomer?: {
    id: string;
    fullName: string;
    phoneDisplay: string;
    href: string;
  };
};

export async function createCustomerAction(
  organizationSlug: string,
  locationSlug: string,
  _prevState: CreateCustomerActionState,
  formData: FormData,
): Promise<CreateCustomerActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const result = await createCustomer({
      actor,
      organizationSlug,
      locationSlug,
      input: {
        fullName: String(formData.get("fullName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        secondaryPhone: String(formData.get("secondaryPhone") ?? ""),
        email: String(formData.get("email") ?? ""),
        cpf: String(formData.get("cpf") ?? ""),
        birthDate: String(formData.get("birthDate") ?? ""),
        acquisitionOrigin: String(formData.get("acquisitionOrigin") ?? ""),
        referralNote: String(formData.get("referralNote") ?? ""),
        notes: String(formData.get("notes") ?? ""),
        address: extractAddressFromFormData(formData),
        consents: extractInitialConsentsFromFormData(formData),
        confirmDuplicate: formData.get("confirmDuplicate") === "true",
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    if (!result.created) {
      return {
        ok: false,
        duplicateMatches: result.duplicateMatches,
      };
    }

    revalidatePath(`/app/o/${organizationSlug}`, "layout");

    return {
      ok: true,
      createdCustomer: {
        id: result.customer.id,
        fullName: result.customer.fullName,
        phoneDisplay: result.customer.phoneDisplay,
        href: `/app/o/${organizationSlug}/u/${locationSlug}/clientes/${result.customer.id}`,
      },
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível cadastrar o cliente agora.",
    };
  }
}

export type UpdateCustomerActionState = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  customer?: CustomerDetailDTO;
};

export async function updateCustomerAction(
  organizationSlug: string,
  locationSlug: string,
  customerId: string,
  _prevState: UpdateCustomerActionState,
  formData: FormData,
): Promise<UpdateCustomerActionState> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    const updated = await updateCustomer({
      actor,
      organizationSlug,
      locationSlug,
      customerId,
      input: {
        expectedVersion: Number(formData.get("expectedVersion") ?? 0),
        fullName: String(formData.get("fullName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        secondaryPhone: String(formData.get("secondaryPhone") ?? ""),
        email: String(formData.get("email") ?? ""),
        cpf: String(formData.get("cpf") ?? ""),
        birthDate: String(formData.get("birthDate") ?? ""),
        acquisitionOrigin: String(formData.get("acquisitionOrigin") ?? ""),
        referralNote: String(formData.get("referralNote") ?? ""),
        notes: String(formData.get("notes") ?? ""),
        address: extractAddressFromFormData(formData),
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${organizationSlug}`, "layout");

    return {
      ok: true,
      customer: updated,
    };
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

export async function setCustomerStatusAction(params: {
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  status: PersonStatus;
  expectedVersion: number;
}): Promise<{ ok: boolean; error?: string; customer?: CustomerDetailDTO }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await setCustomerStatus({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      customerId: params.customerId,
      input: {
        status: params.status,
        expectedVersion: params.expectedVersion,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, customer: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível alterar a situação do cliente agora.",
    };
  }
}

export async function recordCustomerConsentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  channel: ConsentChannel;
  purpose: ConsentPurpose;
  status: ConsentStatus;
  collectionSource: ConsentCollectionSource;
}): Promise<{ ok: boolean; error?: string; customer?: CustomerDetailDTO }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await recordCustomerConsent({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      customerId: params.customerId,
      input: {
        channel: params.channel,
        purpose: params.purpose,
        status: params.status,
        collectionSource: params.collectionSource,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, customer: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível registrar o consentimento agora.",
    };
  }
}

export async function resolveCustomerPendingAction(params: {
  organizationSlug: string;
  locationSlug: string;
  customerId: string;
  pendingId: string;
  resolutionNotes: string;
}): Promise<{ ok: boolean; error?: string; customer?: CustomerDetailDTO }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await resolveCustomerPending({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      customerId: params.customerId,
      input: {
        pendingId: params.pendingId,
        resolutionNotes: params.resolutionNotes,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, customer: updated };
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
