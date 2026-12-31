import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "@/db";
import {
  personRegistrationPendings,
  persons,
  user,
  type PersonAddress,
  type PersonContactStatus,
  type PersonPendingReasonCode,
  type PersonPendingScope,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import {
  PERSON_PENDING_REASON_GUIDANCE,
  PERSON_PENDING_REASON_LABELS,
  resolvePersonPendingInputSchema,
  type PersonRegistrationPendingDTO,
} from "./pendings-schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

function mapPendingRowToDto(row: {
  id: string;
  entityScope: PersonPendingScope;
  reasonCode: PersonPendingReasonCode;
  sourceDataset: string | null;
  legacyId: string | null;
  description: string;
  status: "open" | "resolved";
  resolutionNotes: string | null;
  resolvedByName: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}): PersonRegistrationPendingDTO {
  return {
    id: row.id,
    entityScope: row.entityScope,
    reasonCode: row.reasonCode,
    reasonLabel: PERSON_PENDING_REASON_LABELS[row.reasonCode],
    guidance: PERSON_PENDING_REASON_GUIDANCE[row.reasonCode],
    sourceDataset: row.sourceDataset,
    legacyId: row.legacyId,
    description: row.description,
    status: row.status,
    requiresPhoneFixBeforeResolve: row.reasonCode === "missing_valid_phone",
    resolutionNotes: row.resolutionNotes,
    resolvedByName: row.resolvedByName,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  };
}

export async function loadOpenPendingsMapByPersonIds(
  db: DbOrTx,
  organizationId: string,
  entityScope: PersonPendingScope,
  personIds: readonly string[],
): Promise<Map<string, PersonRegistrationPendingDTO[]>> {
  const map = new Map<string, PersonRegistrationPendingDTO[]>();
  if (personIds.length === 0) return map;

  const rows = await db
    .select({
      id: personRegistrationPendings.id,
      personId: personRegistrationPendings.personId,
      entityScope: personRegistrationPendings.entityScope,
      reasonCode: personRegistrationPendings.reasonCode,
      sourceDataset: personRegistrationPendings.sourceDataset,
      legacyId: personRegistrationPendings.legacyId,
      description: personRegistrationPendings.description,
      status: personRegistrationPendings.status,
      resolutionNotes: personRegistrationPendings.resolutionNotes,
      createdAt: personRegistrationPendings.createdAt,
      resolvedAt: personRegistrationPendings.resolvedAt,
    })
    .from(personRegistrationPendings)
    .where(
      and(
        eq(personRegistrationPendings.organizationId, organizationId),
        eq(personRegistrationPendings.entityScope, entityScope),
        eq(personRegistrationPendings.status, "open"),
        inArray(personRegistrationPendings.personId, [...personIds]),
      ),
    )
    .orderBy(desc(personRegistrationPendings.createdAt));

  for (const row of rows) {
    const list = map.get(row.personId) ?? [];
    list.push(mapPendingRowToDto({ ...row, resolvedByName: null }));
    map.set(row.personId, list);
  }

  return map;
}

export async function loadPersonPendingsHistory(
  db: DbOrTx,
  organizationId: string,
  entityScope: PersonPendingScope,
  personId: string,
): Promise<{
  openPendings: PersonRegistrationPendingDTO[];
  resolvedPendings: PersonRegistrationPendingDTO[];
}> {
  const rows = await db
    .select({
      id: personRegistrationPendings.id,
      entityScope: personRegistrationPendings.entityScope,
      reasonCode: personRegistrationPendings.reasonCode,
      sourceDataset: personRegistrationPendings.sourceDataset,
      legacyId: personRegistrationPendings.legacyId,
      description: personRegistrationPendings.description,
      status: personRegistrationPendings.status,
      resolutionNotes: personRegistrationPendings.resolutionNotes,
      resolvedByName: user.name,
      createdAt: personRegistrationPendings.createdAt,
      resolvedAt: personRegistrationPendings.resolvedAt,
    })
    .from(personRegistrationPendings)
    .leftJoin(user, eq(user.id, personRegistrationPendings.resolvedByUserId))
    .where(
      and(
        eq(personRegistrationPendings.organizationId, organizationId),
        eq(personRegistrationPendings.entityScope, entityScope),
        eq(personRegistrationPendings.personId, personId),
      ),
    )
    .orderBy(desc(personRegistrationPendings.createdAt));

  const openPendings: PersonRegistrationPendingDTO[] = [];
  const resolvedPendings: PersonRegistrationPendingDTO[] = [];

  for (const row of rows) {
    const dto = mapPendingRowToDto({
      ...row,
      resolvedByName: row.resolvedByName ?? null,
    });
    if (dto.status === "open") {
      openPendings.push(dto);
    } else {
      resolvedPendings.push(dto);
    }
  }

  return { openPendings, resolvedPendings };
}

/**
 * Resolve automaticamente apenas as pendências cujo dado correspondente foi
 * efetivamente corrigido e validado ao salvar o cadastro.
 */
export async function autoResolvePendingsOnPersonSave(
  tx: DbOrTx,
  params: {
    organizationId: string;
    locationId: string;
    personId: string;
    actorUserId: string;
    contactStatus: PersonContactStatus;
    phoneE164: string | null;
    cpf: string | null;
    email: string | null;
    birthDate?: string | null;
    secondaryPhoneE164?: string | null;
    address?: PersonAddress | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<PersonPendingReasonCode[]> {
  const resolvableReasons: PersonPendingReasonCode[] = [];

  if (params.contactStatus === "valid" && params.phoneE164) {
    resolvableReasons.push("missing_valid_phone");
  }
  if (params.cpf) {
    resolvableReasons.push("duplicate_cpf_cleared", "invalid_cpf_cleared");
  }
  if (params.email) {
    resolvableReasons.push("invalid_email_cleared");
  }
  if (params.birthDate) {
    resolvableReasons.push("invalid_birth_date_cleared");
  }
  if (params.secondaryPhoneE164) {
    resolvableReasons.push("invalid_secondary_phone_cleared");
  }
  if (params.address) {
    resolvableReasons.push("invalid_address_cleared");
  }

  if (resolvableReasons.length === 0) return [];

  const now = new Date();
  const resolvedRows = await tx
    .update(personRegistrationPendings)
    .set({
      status: "resolved",
      resolutionNotes:
        "Dado corrigido e validado ao salvar a ficha cadastral.",
      resolvedByUserId: params.actorUserId,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(personRegistrationPendings.organizationId, params.organizationId),
        eq(personRegistrationPendings.personId, params.personId),
        eq(personRegistrationPendings.status, "open"),
        inArray(personRegistrationPendings.reasonCode, resolvableReasons),
      ),
    )
    .returning({
      id: personRegistrationPendings.id,
      reasonCode: personRegistrationPendings.reasonCode,
      entityScope: personRegistrationPendings.entityScope,
    });

  for (const row of resolvedRows) {
    await recordAuditEvent(
      {
        organizationId: params.organizationId,
        locationId: params.locationId,
        actorUserId: params.actorUserId,
        action: "person.pending_resolved",
        targetType: "person_registration_pending",
        targetId: row.id,
        outcome: "succeeded",
        metadata: {
          resolutionMode: "validated_save",
          entityScope: row.entityScope,
          reasonCode: row.reasonCode,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );
  }

  return resolvedRows.map((r) => r.reasonCode);
}

/**
 * Resolução manual auditada de pendência de revisão cadastral.
 * - NUNCA permite resolver `missing_valid_phone` enquanto `persons.contact_status !== 'valid'`
 *   ou `phone_e164 IS NULL`.
 */
export async function resolveSinglePersonPending(
  db: Database,
  params: {
    organizationId: string;
    locationId: string;
    personId: string;
    entityScope: PersonPendingScope;
    actorUserId: string;
    input: unknown;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<{ pendingId: string; reasonCode: PersonPendingReasonCode }> {
  const parsed = resolvePersonPendingInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de resolução inválidos.",
    );
  }

  return db.transaction(async (tx) => {
    const [pendingRow] = await tx
      .select({
        id: personRegistrationPendings.id,
        reasonCode: personRegistrationPendings.reasonCode,
        status: personRegistrationPendings.status,
      })
      .from(personRegistrationPendings)
      .where(
        and(
          eq(personRegistrationPendings.organizationId, params.organizationId),
          eq(personRegistrationPendings.personId, params.personId),
          eq(personRegistrationPendings.entityScope, params.entityScope),
          eq(personRegistrationPendings.id, parsed.data.pendingId),
        ),
      )
      .limit(1);

    if (!pendingRow) {
      throw new DomainError(
        "NOT_FOUND",
        "Pendência cadastral não encontrada para este registro.",
      );
    }

    if (pendingRow.status === "resolved") {
      return {
        pendingId: pendingRow.id,
        reasonCode: pendingRow.reasonCode,
      };
    }

    if (pendingRow.reasonCode === "missing_valid_phone") {
      const [personRow] = await tx
        .select({
          contactStatus: persons.contactStatus,
          phoneE164: persons.phoneE164,
        })
        .from(persons)
        .where(
          and(
            eq(persons.organizationId, params.organizationId),
            eq(persons.id, params.personId),
          ),
        )
        .limit(1);

      if (
        !personRow ||
        personRow.contactStatus !== "valid" ||
        !personRow.phoneE164
      ) {
        throw new DomainError(
          "CONFLICT",
          "Esta pendência só pode ser resolvida após salvar um celular válido com DDD no cadastro.",
        );
      }
    }

    const now = new Date();
    await tx
      .update(personRegistrationPendings)
      .set({
        status: "resolved",
        resolutionNotes: parsed.data.resolutionNotes,
        resolvedByUserId: params.actorUserId,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(personRegistrationPendings.organizationId, params.organizationId),
          eq(personRegistrationPendings.id, pendingRow.id),
        ),
      );

    await recordAuditEvent(
      {
        organizationId: params.organizationId,
        locationId: params.locationId,
        actorUserId: params.actorUserId,
        action: "person.pending_resolved",
        targetType: "person_registration_pending",
        targetId: pendingRow.id,
        outcome: "succeeded",
        metadata: {
          resolutionMode: "manual_reviewed",
          entityScope: params.entityScope,
          reasonCode: pendingRow.reasonCode,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      pendingId: pendingRow.id,
      reasonCode: pendingRow.reasonCode,
    };
  });
}
