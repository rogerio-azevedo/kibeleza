import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  fiscalCertificates,
  fiscalIssuerLocations,
  fiscalIssuers,
  fiscalProductProfiles,
  fiscalServiceProfiles,
  locations,
  products,
  services,
} from "@/db/schema";
import type { FiscalTaxRegime } from "@/db/schema/fiscal";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import { uuidParamSchema } from "@/modules/commands/schemas";
import {
  maskCnpj,
  parseAndValidateA1Pfx,
  resolveCertificateExpiryStatus,
  type ParsedA1Certificate,
} from "./certificate-parser";
import {
  decryptFiscalBuffer,
  decryptFiscalSecret,
  encryptFiscalBuffer,
  encryptFiscalSecret,
} from "./crypto";
import {
  createFiscalIssuerSchema,
  updateFiscalIssuerSchema,
  uploadCertificateA1Schema,
  upsertFiscalProductProfileSchema,
  upsertFiscalServiceProfileSchema,
  type FiscalCertificateMetadataDTO,
  type FiscalIssuerDTO,
  type FiscalProductProfileDTO,
  type FiscalServiceProfileDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

function getPgErrorCode(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== "object") return {};
  const err = error as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  return {
    code: err.code ?? err.cause?.code,
    constraint: err.constraint ?? err.cause?.constraint,
  };
}

function defaultCrtForTaxRegime(regime: FiscalTaxRegime): number {
  switch (regime) {
    case "simples_nacional":
      return 1;
    case "mei":
      return 4;
    case "lucro_presumido":
    case "lucro_real":
      return 3;
  }
}

function toCertMetadataDto(
  row: typeof fiscalCertificates.$inferSelect,
  now: Date = new Date(),
): FiscalCertificateMetadataDTO {
  return {
    id: row.id,
    issuerId: row.issuerId,
    status: row.status,
    sha256Fingerprint: row.sha256Fingerprint,
    subjectCnMasked: row.subjectCnMasked,
    holderCnpjMasked: maskCnpj(row.holderCnpj),
    issuerAuthority: row.issuerAuthority,
    serialNumber: row.serialNumber,
    validFrom: row.validFrom.toISOString(),
    validUntil: row.validUntil.toISOString(),
    expiryStatus: resolveCertificateExpiryStatus(row.validUntil, now),
    encryptionKeyVersion: row.encryptionKeyVersion,
    isSynthetic: row.isSynthetic,
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
    lastTestOutcome: row.lastTestOutcome,
    lastTestMessage: row.lastTestMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

// ============================================================================
// LEITURA SEGURA DE EMISSORES E PERFIS FISCAIS (ZERO VAZAMENTO DE SEGREDOS)
// ============================================================================

export async function listFiscalConfigForLocation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<{
  issuers: FiscalIssuerDTO[];
  serviceProfiles: FiscalServiceProfileDTO[];
  productProfiles: FiscalProductProfileDTO[];
  permissions: {
    canViewFiscal: boolean;
    canManageIssuers: boolean;
    canManageTaxConfig: boolean;
    canEmit: boolean;
    canReprocess: boolean;
    canCancel: boolean;
  };
}> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("fiscal:view") &&
      !scope.permissions.includes("fiscal:issuers_manage") &&
      !scope.permissions.includes("fiscal:tax_config_manage"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para consultar configurações fiscais nesta unidade.",
    );
  }

  const db = getDb();
  const [issuerRows, bindingRows, certRows, svcProfRows, prodProfRows] =
    await Promise.all([
      db
        .select()
        .from(fiscalIssuers)
        .where(eq(fiscalIssuers.organizationId, scope.organizationId))
        .orderBy(asc(fiscalIssuers.legalName)),
      db
        .select({
          binding: fiscalIssuerLocations,
          locationName: locations.name,
        })
        .from(fiscalIssuerLocations)
        .innerJoin(
          locations,
          and(
            eq(locations.id, fiscalIssuerLocations.locationId),
            eq(locations.organizationId, fiscalIssuerLocations.organizationId),
          ),
        )
        .where(eq(fiscalIssuerLocations.organizationId, scope.organizationId)),
      db
        .select()
        .from(fiscalCertificates)
        .where(eq(fiscalCertificates.organizationId, scope.organizationId))
        .orderBy(desc(fiscalCertificates.createdAt)),
      db
        .select({
          profile: fiscalServiceProfiles,
          issuerName: fiscalIssuers.legalName,
          serviceName: services.name,
        })
        .from(fiscalServiceProfiles)
        .innerJoin(
          fiscalIssuers,
          and(
            eq(fiscalIssuers.id, fiscalServiceProfiles.issuerId),
            eq(fiscalIssuers.organizationId, fiscalServiceProfiles.organizationId),
          ),
        )
        .leftJoin(
          services,
          and(
            eq(services.id, fiscalServiceProfiles.serviceId),
            eq(services.organizationId, fiscalServiceProfiles.organizationId),
          ),
        )
        .where(eq(fiscalServiceProfiles.organizationId, scope.organizationId))
        .orderBy(asc(fiscalServiceProfiles.name)),
      db
        .select({
          profile: fiscalProductProfiles,
          productName: products.name,
          productSku: products.sku,
        })
        .from(fiscalProductProfiles)
        .innerJoin(
          products,
          and(
            eq(products.id, fiscalProductProfiles.productId),
            eq(products.organizationId, fiscalProductProfiles.organizationId),
          ),
        )
        .where(eq(fiscalProductProfiles.organizationId, scope.organizationId))
        .orderBy(asc(products.name)),
    ]);

  const now = new Date();
  const issuers: FiscalIssuerDTO[] = issuerRows.map((iss) => {
    const certs = certRows.filter((c) => c.issuerId === iss.id);
    const activeCert = certs.find((c) => c.status === "active") ?? null;
    const bindings = bindingRows
      .filter((b) => b.binding.issuerId === iss.id)
      .map((b) => ({
        locationId: b.binding.locationId,
        locationName: b.locationName,
        isDefaultForServices: b.binding.isDefaultForServices,
        isDefaultForMerchandise: b.binding.isDefaultForMerchandise,
        status: b.binding.status,
      }));

    return {
      id: iss.id,
      cnpj: iss.cnpj,
      legalName: iss.legalName,
      tradeName: iss.tradeName,
      email: iss.email,
      phone: iss.phone,
      postalCode: iss.postalCode,
      street: iss.street,
      number: iss.number,
      complement: iss.complement,
      neighborhood: iss.neighborhood,
      city: iss.city,
      uf: iss.uf,
      ibgeMunicipalityCode: iss.ibgeMunicipalityCode,
      municipalRegistration: iss.municipalRegistration,
      stateRegistration: iss.stateRegistration,
      cnae: iss.cnae,
      taxRegime: iss.taxRegime,
      crt: iss.crt,
      emissionEnabled: iss.emissionEnabled,
      nfseEnabled: iss.nfseEnabled,
      nfseEnvironment: iss.nfseEnvironment,
      nfseLayoutVersion: iss.nfseLayoutVersion,
      nfseProviderMode: iss.nfseProviderMode,
      merchandiseModel: iss.merchandiseModel,
      nfe55Enabled: iss.nfe55Enabled,
      nfce65Enabled: iss.nfce65Enabled,
      nfce65Homologated: iss.nfce65Homologated,
      merchandiseEnvironment: iss.merchandiseEnvironment,
      merchandiseProviderMode: iss.merchandiseProviderMode,
      hasNfceCscConfigured: Boolean(iss.nfceCscId && iss.nfceCscTokenEncrypted),
      nfceCscId: iss.nfceCscId,
      defaultNfseSeries: iss.defaultNfseSeries,
      defaultNfe55Series: iss.defaultNfe55Series,
      defaultNfce65Series: iss.defaultNfce65Series,
      status: iss.status,
      version: iss.version,
      activeCertificate: activeCert ? toCertMetadataDto(activeCert, now) : null,
      certificateHistoryCount: certs.length,
      locationBindings: bindings,
    };
  });

  const serviceProfiles: FiscalServiceProfileDTO[] = svcProfRows.map((r) => ({
    id: r.profile.id,
    issuerId: r.profile.issuerId,
    issuerName: r.issuerName,
    serviceId: r.profile.serviceId,
    serviceName: r.serviceName ?? null,
    name: r.profile.name,
    catalogVersion: r.profile.catalogVersion,
    catalogSource: r.profile.catalogSource,
    effectiveFrom: r.profile.effectiveFrom,
    effectiveUntil: r.profile.effectiveUntil,
    cnae: r.profile.cnae,
    cTribNac: r.profile.cTribNac,
    cTribMun: r.profile.cTribMun,
    nbsCode: r.profile.nbsCode,
    serviceDescriptionTemplate: r.profile.serviceDescriptionTemplate,
    issRateBps: r.profile.issRateBps,
    issRetained: r.profile.issRetained,
    issExigibility: r.profile.issExigibility,
    ibsCbsCst: r.profile.ibsCbsCst,
    ibsCbsClassTrib: r.profile.ibsCbsClassTrib,
    cIndOp: r.profile.cIndOp,
    finNfse: r.profile.finNfse,
    indFinal: r.profile.indFinal,
    indDest: r.profile.indDest,
    groupingKey: r.profile.groupingKey,
    status: r.profile.status,
    version: r.profile.version,
  }));

  const productProfiles: FiscalProductProfileDTO[] = prodProfRows.map((r) => ({
    id: r.profile.id,
    productId: r.profile.productId,
    productName: r.productName,
    productSku: r.productSku,
    ncm: r.profile.ncm,
    cest: r.profile.cest,
    gtin: r.profile.gtin,
    origin: r.profile.origin,
    commercialUnit: r.profile.commercialUnit,
    cfopInternal: r.profile.cfopInternal,
    cfopInterstate: r.profile.cfopInterstate,
    csosn: r.profile.csosn,
    icmsCst: r.profile.icmsCst,
    pisCst: r.profile.pisCst,
    cofinsCst: r.profile.cofinsCst,
    catalogVersion: r.profile.catalogVersion,
    effectiveFrom: r.profile.effectiveFrom,
    status: r.profile.status,
    version: r.profile.version,
  }));

  return {
    issuers,
    serviceProfiles,
    productProfiles,
    permissions: {
      canViewFiscal: scope.permissions.includes("fiscal:view"),
      canManageIssuers: scope.permissions.includes("fiscal:issuers_manage"),
      canManageTaxConfig: scope.permissions.includes("fiscal:tax_config_manage"),
      canEmit: scope.permissions.includes("fiscal:emit"),
      canReprocess: scope.permissions.includes("fiscal:reprocess"),
      canCancel: scope.permissions.includes("fiscal:cancel"),
    },
  };
}

// ============================================================================
// CRUD DE EMISSOR FISCAL E GOVERNANÇA DE ATIVAÇÃO (OFF POR PADRÃO)
// ============================================================================

export async function createFiscalIssuer(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<FiscalIssuerDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:issuers_manage",
  });

  const parsed = createFiscalIssuerSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do estabelecimento emissor inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  try {
    const createdId = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(fiscalIssuers)
        .values({
          organizationId: scope.organizationId,
          cnpj: data.cnpj,
          legalName: data.legalName,
          tradeName: data.tradeName,
          email: data.email,
          phone: data.phone,
          postalCode: data.postalCode,
          street: data.street,
          number: data.number,
          complement: data.complement,
          neighborhood: data.neighborhood,
          city: data.city,
          uf: data.uf,
          ibgeMunicipalityCode: data.ibgeMunicipalityCode,
          municipalRegistration: data.municipalRegistration,
          stateRegistration: data.stateRegistration,
          cnae: data.cnae,
          taxRegime: data.taxRegime,
          crt: data.crt ?? defaultCrtForTaxRegime(data.taxRegime),
          // Emissão SEMPRE desligada por padrão na criação!
          emissionEnabled: false,
          nfseEnabled: false,
          nfseEnvironment: "homologacao",
          nfseLayoutVersion: "nt009",
          nfseProviderMode: "simulator",
          merchandiseModel: "none",
          nfe55Enabled: false,
          nfce65Enabled: false,
          nfce65Homologated: false,
          merchandiseEnvironment: "homologacao",
          merchandiseProviderMode: "simulator",
          defaultNfseSeries: data.defaultNfseSeries,
          defaultNfe55Series: data.defaultNfe55Series,
          defaultNfce65Series: data.defaultNfce65Series,
          status: "active",
          version: 1,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning({ id: fiscalIssuers.id });

      if (data.bindToCurrentLocation) {
        await tx.insert(fiscalIssuerLocations).values({
          organizationId: scope.organizationId,
          issuerId: inserted!.id,
          locationId: scope.locationId,
          isDefaultForServices: data.isDefaultForServices,
          isDefaultForMerchandise: data.isDefaultForMerchandise,
          status: "active",
        });
      }

      return inserted!.id;
    });

    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "fiscal.issuer_created",
      targetType: "fiscal_issuer",
      targetId: createdId,
      outcome: "succeeded",
      metadata: {
        uf: data.uf,
        taxRegime: data.taxRegime,
        boundToLocation: data.bindToCurrentLocation,
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const config = await listFiscalConfigForLocation({
      actor: params.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
    });
    return config.issuers.find((i) => i.id === createdId)!;
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "fiscal_issuers_org_cnpj_uq"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um estabelecimento emissor cadastrado com este CNPJ neste salão.",
      );
    }
    throw error;
  }
}

export async function updateFiscalIssuer(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  issuerId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<FiscalIssuerDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:issuers_manage",
  });

  if (!uuidParamSchema.safeParse(params.issuerId).success) {
    throw new DomainError("NOT_FOUND", "Estabelecimento emissor não encontrado.");
  }

  const parsed = updateFiscalIssuerSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de atualização fiscal inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(fiscalIssuers)
      .where(
        and(
          eq(fiscalIssuers.organizationId, scope.organizationId),
          eq(fiscalIssuers.id, params.issuerId),
        ),
      )
      .for("update")
      .limit(1);

    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Estabelecimento emissor não encontrado neste salão.",
      );
    }
    if (existing.version !== data.expectedVersion) {
      throw new DomainError(
        "CONFLICT",
        "Este emissor foi alterado por outra pessoa. Recarregue antes de salvar.",
      );
    }

    const nextEmissionEnabled = data.emissionEnabled ?? existing.emissionEnabled;
    const nextNfseEnabled = data.nfseEnabled ?? existing.nfseEnabled;
    const nextNfe55Enabled = data.nfe55Enabled ?? existing.nfe55Enabled;
    const nextNfce65Enabled = data.nfce65Enabled ?? existing.nfce65Enabled;
    const nextNfce65Homologated =
      data.nfce65Homologated ?? existing.nfce65Homologated;
    const nextMerchModel = data.merchandiseModel ?? existing.merchandiseModel;
    const nextMerchEnv =
      data.merchandiseEnvironment ?? existing.merchandiseEnvironment;
    const nextNfseEnv = data.nfseEnvironment ?? existing.nfseEnvironment;
    const nextNfseProvider =
      data.nfseProviderMode ?? existing.nfseProviderMode;
    const nextMerchProvider =
      data.merchandiseProviderMode ?? existing.merchandiseProviderMode;

    // Gate de segurança: impedir transmissão externa real em ambiente não explicitamente autorizado
    if (
      (nextNfseProvider === "sefin_nacional" && nextNfseEnv === "producao") ||
      (nextMerchProvider === "sefaz" && nextMerchEnv === "producao")
    ) {
      if (process.env.FISCAL_ALLOW_LIVE_PRODUCTION_TRANSMISSION !== "true") {
        throw new DomainError(
          "FORBIDDEN",
          "Transmissão fiscal real em produção está bloqueada pela política de governança até aprovação explícita após homologação contábil e técnica.",
        );
      }
    }

    // Gate NFC-e 65: jamais habilitar produção sem concluir homologação formal do modelo 65
    if (
      nextNfce65Enabled &&
      nextMerchEnv === "producao" &&
      !nextNfce65Homologated
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Não é permitido ativar NFC-e (modelo 65) em produção antes de concluir o gate de homologação e validação contábil.",
      );
    }

    // Impedir ativar emissão sem certificado A1 ativo e vigente
    const anyActiveEmission =
      nextEmissionEnabled &&
      (nextNfseEnabled || nextNfe55Enabled || nextNfce65Enabled);

    if (anyActiveEmission) {
      const [activeCert] = await tx
        .select()
        .from(fiscalCertificates)
        .where(
          and(
            eq(fiscalCertificates.organizationId, scope.organizationId),
            eq(fiscalCertificates.issuerId, existing.id),
            eq(fiscalCertificates.status, "active"),
          ),
        )
        .limit(1);

      if (!activeCert) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Envie um certificado digital A1 válido antes de ativar a emissão fiscal deste estabelecimento.",
        );
      }
      if (resolveCertificateExpiryStatus(activeCert.validUntil) === "expired") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O certificado digital A1 deste emissor está expirado. Renove o certificado antes de ativar a emissão.",
        );
      }
    }

    // Criptografa CSC da NFC-e com AES-256-GCM se enviado
    let nextCscEncrypted = existing.nfceCscTokenEncrypted;
    let nextCscKeyVersion = existing.nfceCscKeyVersion;
    if (data.nfceCscToken !== undefined) {
      if (data.nfceCscToken === null) {
        nextCscEncrypted = null;
        nextCscKeyVersion = null;
      } else {
        const enc = encryptFiscalSecret(data.nfceCscToken);
        nextCscEncrypted = enc.ciphertext;
        nextCscKeyVersion = enc.keyVersion;
      }
    }

    const now = new Date();
    await tx
      .update(fiscalIssuers)
      .set({
        legalName: data.legalName ?? existing.legalName,
        tradeName:
          data.tradeName !== undefined ? data.tradeName : existing.tradeName,
        email: data.email !== undefined ? data.email : existing.email,
        phone: data.phone !== undefined ? data.phone : existing.phone,
        postalCode: data.postalCode ?? existing.postalCode,
        street: data.street ?? existing.street,
        number: data.number ?? existing.number,
        complement:
          data.complement !== undefined ? data.complement : existing.complement,
        neighborhood: data.neighborhood ?? existing.neighborhood,
        city: data.city ?? existing.city,
        uf: data.uf ?? existing.uf,
        ibgeMunicipalityCode:
          data.ibgeMunicipalityCode ?? existing.ibgeMunicipalityCode,
        municipalRegistration:
          data.municipalRegistration !== undefined
            ? data.municipalRegistration
            : existing.municipalRegistration,
        stateRegistration:
          data.stateRegistration !== undefined
            ? data.stateRegistration
            : existing.stateRegistration,
        cnae: data.cnae ?? existing.cnae,
        taxRegime: data.taxRegime ?? existing.taxRegime,
        crt: data.crt ?? existing.crt,
        emissionEnabled: nextEmissionEnabled,
        nfseEnabled: nextNfseEnabled,
        nfseEnvironment: nextNfseEnv,
        nfseLayoutVersion:
          data.nfseLayoutVersion ?? existing.nfseLayoutVersion,
        nfseProviderMode: nextNfseProvider,
        merchandiseModel: nextMerchModel,
        nfe55Enabled: nextNfe55Enabled,
        nfce65Enabled: nextNfce65Enabled,
        nfce65Homologated: nextNfce65Homologated,
        merchandiseEnvironment: nextMerchEnv,
        merchandiseProviderMode: nextMerchProvider,
        nfceCscId:
          data.nfceCscId !== undefined ? data.nfceCscId : existing.nfceCscId,
        nfceCscTokenEncrypted: nextCscEncrypted,
        nfceCscKeyVersion: nextCscKeyVersion,
        defaultNfseSeries:
          data.defaultNfseSeries ?? existing.defaultNfseSeries,
        defaultNfe55Series:
          data.defaultNfe55Series ?? existing.defaultNfe55Series,
        defaultNfce65Series:
          data.defaultNfce65Series ?? existing.defaultNfce65Series,
        status: data.status ?? existing.status,
        version: existing.version + 1,
        updatedByUserId: params.actor.userId,
        updatedAt: now,
      })
      .where(
        and(
          eq(fiscalIssuers.organizationId, scope.organizationId),
          eq(fiscalIssuers.id, existing.id),
        ),
      );

    if (data.locationBinding) {
      const [locRow] = await tx
        .select({ id: locations.id })
        .from(locations)
        .where(
          and(
            eq(locations.organizationId, scope.organizationId),
            eq(locations.id, data.locationBinding.locationId),
          ),
        )
        .limit(1);
      if (!locRow) {
        throw new DomainError(
          "NOT_FOUND",
          "Unidade informada para vínculo não pertence a este salão.",
        );
      }

      await tx
        .insert(fiscalIssuerLocations)
        .values({
          organizationId: scope.organizationId,
          issuerId: existing.id,
          locationId: locRow.id,
          isDefaultForServices: data.locationBinding.isDefaultForServices,
          isDefaultForMerchandise: data.locationBinding.isDefaultForMerchandise,
          status: data.locationBinding.status,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            fiscalIssuerLocations.organizationId,
            fiscalIssuerLocations.issuerId,
            fiscalIssuerLocations.locationId,
          ],
          set: {
            isDefaultForServices: data.locationBinding.isDefaultForServices,
            isDefaultForMerchandise:
              data.locationBinding.isDefaultForMerchandise,
            status: data.locationBinding.status,
            updatedAt: now,
          },
        });
    }
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.issuer_updated",
    targetType: "fiscal_issuer",
    targetId: params.issuerId,
    outcome: "succeeded",
    metadata: {
      emissionEnabled: data.emissionEnabled,
      nfseEnabled: data.nfseEnabled,
      merchandiseModel: data.merchandiseModel,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const config = await listFiscalConfigForLocation({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
  });
  return config.issuers.find((i) => i.id === params.issuerId)!;
}

// ============================================================================
// CERTIFICADO DIGITAL A1: UPLOAD PROTEGIDO, RENOVAÇÃO E TESTE EM HOMOLOGAÇÃO
// ============================================================================

export async function uploadIssuerCertificateA1(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  issuerId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<FiscalCertificateMetadataDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:issuers_manage",
  });

  if (!uuidParamSchema.safeParse(params.issuerId).success) {
    throw new DomainError("NOT_FOUND", "Estabelecimento emissor não encontrado.");
  }

  const parsed = uploadCertificateA1Schema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Certificado ou senha inválidos.",
    );
  }

  const pfxBuffer = Buffer.from(parsed.data.pfxBase64, "base64");
  if (pfxBuffer.length < 100 || pfxBuffer.length > 2 * 1024 * 1024) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Tamanho do arquivo PFX/P12 fora dos limites permitidos (100 bytes a 2 MB).",
    );
  }

  const db = getDb();
  const [issuer] = await db
    .select()
    .from(fiscalIssuers)
    .where(
      and(
        eq(fiscalIssuers.organizationId, scope.organizationId),
        eq(fiscalIssuers.id, params.issuerId),
      ),
    )
    .limit(1);

  if (!issuer) {
    throw new DomainError(
      "NOT_FOUND",
      "Estabelecimento emissor não encontrado neste salão.",
    );
  }

  const validation = parseAndValidateA1Pfx({
    pfxBuffer,
    password: parsed.data.password,
    expectedIssuerCnpj: issuer.cnpj,
  });

  if (!validation.ok) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "fiscal.certificate_uploaded",
      targetType: "fiscal_issuer",
      targetId: issuer.id,
      outcome: "failed",
      metadata: { reasonCode: validation.code },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    throw new DomainError("VALIDATION_ERROR", validation.error);
  }

  const encBuf = encryptFiscalBuffer(pfxBuffer);
  const encPass = encryptFiscalSecret(parsed.data.password);
  const storageKey = `kibeleza-private/fiscal-certs/${scope.organizationId}/${issuer.id}/${validation.data.sha256Fingerprint.slice(0, 16)}.pfx.enc`;
  const now = new Date();

  const saved = await db.transaction(async (tx) => {
    // Renovação preserva o certificado anterior como `replaced` para não invalidar artefatos históricos!
    await tx
      .update(fiscalCertificates)
      .set({
        status: "replaced",
        replacedAt: now,
      })
      .where(
        and(
          eq(fiscalCertificates.organizationId, scope.organizationId),
          eq(fiscalCertificates.issuerId, issuer.id),
          eq(fiscalCertificates.status, "active"),
        ),
      );

    const [inserted] = await tx
      .insert(fiscalCertificates)
      .values({
        organizationId: scope.organizationId,
        issuerId: issuer.id,
        status: "active",
        storageKey,
        pfxCiphertextBase64: encBuf.ciphertextBase64,
        passwordCiphertext: encPass.ciphertext,
        encryptionKeyVersion: encBuf.keyVersion,
        sha256Fingerprint: validation.data.sha256Fingerprint,
        subjectCnMasked: validation.data.subjectCnMasked,
        holderCnpj: validation.data.holderCnpj,
        issuerAuthority: validation.data.issuerAuthority,
        serialNumber: validation.data.serialNumber,
        validFrom: validation.data.validFrom,
        validUntil: validation.data.validUntil,
        isSynthetic: validation.data.isSynthetic,
        uploadedByUserId: params.actor.userId,
      })
      .returning();

    return inserted!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.certificate_uploaded",
    targetType: "fiscal_certificate",
    targetId: saved.id,
    outcome: "succeeded",
    metadata: {
      issuerId: issuer.id,
      isSynthetic: saved.isSynthetic,
      keyVersion: saved.encryptionKeyVersion,
      validUntil: saved.validUntil.toISOString(),
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return toCertMetadataDto(saved, now);
}

/**
 * Resolve e descriptografa o certificado A1 ativo exclusivamente no servidor
 * para assinatura local/simulada. Jamais retorna chave privada para camadas de UI.
 */
export async function resolveActiveCertificateForSigningServerOnly(params: {
  tx?: DbOrTx;
  organizationId: string;
  issuerId: string;
  expectedCnpj: string;
}): Promise<{ certificateId: string; parsed: ParsedA1Certificate }> {
  const db = params.tx ?? getDb();
  const [cert] = await db
    .select()
    .from(fiscalCertificates)
    .where(
      and(
        eq(fiscalCertificates.organizationId, params.organizationId),
        eq(fiscalCertificates.issuerId, params.issuerId),
        eq(fiscalCertificates.status, "active"),
      ),
    )
    .limit(1);

  if (!cert) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Nenhum certificado digital A1 ativo configurado para este estabelecimento emissor.",
    );
  }

  const pfxBuffer = decryptFiscalBuffer(
    cert.pfxCiphertextBase64,
    cert.encryptionKeyVersion,
  );
  const password = decryptFiscalSecret(cert.passwordCiphertext);

  const check = parseAndValidateA1Pfx({
    pfxBuffer,
    password,
    expectedIssuerCnpj: params.expectedCnpj,
  });

  if (!check.ok) {
    throw new DomainError(
      "CONFLICT",
      `Certificado A1 ativo não está apto para assinatura: ${check.error}`,
    );
  }

  return { certificateId: cert.id, parsed: check.data };
}

export async function testIssuerCertificateHomologation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  issuerId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  ok: boolean;
  mode: "simulator";
  message: string;
  certificate: FiscalCertificateMetadataDTO;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:issuers_manage",
  });

  if (!uuidParamSchema.safeParse(params.issuerId).success) {
    throw new DomainError("NOT_FOUND", "Estabelecimento emissor não encontrado.");
  }

  const db = getDb();
  const [issuer] = await db
    .select()
    .from(fiscalIssuers)
    .where(
      and(
        eq(fiscalIssuers.organizationId, scope.organizationId),
        eq(fiscalIssuers.id, params.issuerId),
      ),
    )
    .limit(1);

  if (!issuer) {
    throw new DomainError("NOT_FOUND", "Emissor não encontrado neste salão.");
  }

  const resolved = await resolveActiveCertificateForSigningServerOnly({
    organizationId: scope.organizationId,
    issuerId: issuer.id,
    expectedCnpj: issuer.cnpj,
  });

  const now = new Date();
  const msg = resolved.parsed.isSynthetic
    ? "Teste em simulador concluído: descriptografia AES-256-GCM, parse PKCS#12, titularidade e validade verificados com certificado sintético (sem transmissão externa)."
    : "Descriptografia e verificação local concluídas em modo simulador (nenhuma transmissão real efetuada).";

  const [updated] = await db
    .update(fiscalCertificates)
    .set({
      lastTestedAt: now,
      lastTestOutcome: "succeeded",
      lastTestMessage: msg,
    })
    .where(
      and(
        eq(fiscalCertificates.organizationId, scope.organizationId),
        eq(fiscalCertificates.id, resolved.certificateId),
      ),
    )
    .returning();

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.certificate_tested",
    targetType: "fiscal_certificate",
    targetId: resolved.certificateId,
    outcome: "succeeded",
    metadata: { mode: "simulator", isSynthetic: resolved.parsed.isSynthetic },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    ok: true,
    mode: "simulator",
    message: msg,
    certificate: toCertMetadataDto(updated!, now),
  };
}

// ============================================================================
// PERFIS FISCAIS DE SERVIÇO E CLASSIFICAÇÃO FISCAL DE PRODUTO
// ============================================================================

export async function upsertFiscalServiceProfile(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<FiscalServiceProfileDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:tax_config_manage",
  });

  const parsed = upsertFiscalServiceProfileSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do perfil fiscal de serviço inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const [issuer] = await db
    .select({ id: fiscalIssuers.id, legalName: fiscalIssuers.legalName })
    .from(fiscalIssuers)
    .where(
      and(
        eq(fiscalIssuers.organizationId, scope.organizationId),
        eq(fiscalIssuers.id, data.issuerId),
      ),
    )
    .limit(1);
  if (!issuer) {
    throw new DomainError("NOT_FOUND", "Estabelecimento emissor não encontrado.");
  }

  let serviceName: string | null = null;
  if (data.serviceId) {
    const [svc] = await db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.id, data.serviceId),
        ),
      )
      .limit(1);
    if (!svc) {
      throw new DomainError("NOT_FOUND", "Serviço informado não pertence a este salão.");
    }
    serviceName = svc.name;
  }

  const groupingKey =
    data.groupingKey?.trim() ||
    `${data.cTribNac}:${data.issRateBps}:${data.issRetained ? "ret" : "std"}:${data.ibsCbsCst}`;

  const saved = await db.transaction(async (tx) => {
    const existingCond = data.serviceId
      ? and(
          eq(fiscalServiceProfiles.organizationId, scope.organizationId),
          eq(fiscalServiceProfiles.issuerId, issuer.id),
          eq(fiscalServiceProfiles.serviceId, data.serviceId),
          eq(fiscalServiceProfiles.status, "active"),
        )
      : and(
          eq(fiscalServiceProfiles.organizationId, scope.organizationId),
          eq(fiscalServiceProfiles.issuerId, issuer.id),
          isNull(fiscalServiceProfiles.serviceId),
          eq(fiscalServiceProfiles.status, "active"),
        );

    const [existing] = await tx
      .select()
      .from(fiscalServiceProfiles)
      .where(existingCond)
      .limit(1);

    const now = new Date();
    if (existing) {
      const [updated] = await tx
        .update(fiscalServiceProfiles)
        .set({
          name: data.name,
          catalogVersion: data.catalogVersion,
          catalogSource: data.catalogSource,
          effectiveFrom: data.effectiveFrom,
          effectiveUntil: data.effectiveUntil,
          cnae: data.cnae,
          cTribNac: data.cTribNac,
          cTribMun: data.cTribMun,
          nbsCode: data.nbsCode,
          serviceDescriptionTemplate: data.serviceDescriptionTemplate,
          issRateBps: data.issRateBps,
          issRetained: data.issRetained,
          issExigibility: data.issExigibility,
          ibsCbsCst: data.ibsCbsCst,
          ibsCbsClassTrib: data.ibsCbsClassTrib,
          cIndOp: data.cIndOp,
          finNfse: data.finNfse,
          indFinal: data.indFinal,
          indDest: data.indDest,
          groupingKey,
          version: existing.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(fiscalServiceProfiles.organizationId, scope.organizationId),
            eq(fiscalServiceProfiles.id, existing.id),
          ),
        )
        .returning();
      return updated!;
    }

    const [inserted] = await tx
      .insert(fiscalServiceProfiles)
      .values({
        organizationId: scope.organizationId,
        issuerId: issuer.id,
        serviceId: data.serviceId,
        name: data.name,
        catalogVersion: data.catalogVersion,
        catalogSource: data.catalogSource,
        effectiveFrom: data.effectiveFrom,
        effectiveUntil: data.effectiveUntil,
        cnae: data.cnae,
        cTribNac: data.cTribNac,
        cTribMun: data.cTribMun,
        nbsCode: data.nbsCode,
        serviceDescriptionTemplate: data.serviceDescriptionTemplate,
        issRateBps: data.issRateBps,
        issRetained: data.issRetained,
        issExigibility: data.issExigibility,
        ibsCbsCst: data.ibsCbsCst,
        ibsCbsClassTrib: data.ibsCbsClassTrib,
        cIndOp: data.cIndOp,
        finNfse: data.finNfse,
        indFinal: data.indFinal,
        indDest: data.indDest,
        groupingKey,
        status: "active",
        version: 1,
        createdByUserId: params.actor.userId,
      })
      .returning();
    return inserted!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.service_profile_saved",
    targetType: "fiscal_service_profile",
    targetId: saved.id,
    outcome: "succeeded",
    metadata: {
      issuerId: issuer.id,
      serviceId: data.serviceId,
      cTribNac: saved.cTribNac,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: saved.id,
    issuerId: saved.issuerId,
    issuerName: issuer.legalName,
    serviceId: saved.serviceId,
    serviceName,
    name: saved.name,
    catalogVersion: saved.catalogVersion,
    catalogSource: saved.catalogSource,
    effectiveFrom: saved.effectiveFrom,
    effectiveUntil: saved.effectiveUntil,
    cnae: saved.cnae,
    cTribNac: saved.cTribNac,
    cTribMun: saved.cTribMun,
    nbsCode: saved.nbsCode,
    serviceDescriptionTemplate: saved.serviceDescriptionTemplate,
    issRateBps: saved.issRateBps,
    issRetained: saved.issRetained,
    issExigibility: saved.issExigibility,
    ibsCbsCst: saved.ibsCbsCst,
    ibsCbsClassTrib: saved.ibsCbsClassTrib,
    cIndOp: saved.cIndOp,
    finNfse: saved.finNfse,
    indFinal: saved.indFinal,
    indDest: saved.indDest,
    groupingKey: saved.groupingKey,
    status: saved.status,
    version: saved.version,
  };
}

export async function upsertFiscalProductProfile(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<FiscalProductProfileDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:tax_config_manage",
  });

  const parsed = upsertFiscalProductProfileSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Classificação fiscal do produto inválida.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const [prod] = await db
    .select({ id: products.id, name: products.name, sku: products.sku })
    .from(products)
    .where(
      and(
        eq(products.organizationId, scope.organizationId),
        eq(products.id, data.productId),
      ),
    )
    .limit(1);

  if (!prod) {
    throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
  }

  const now = new Date();
  const [saved] = await db
    .insert(fiscalProductProfiles)
    .values({
      organizationId: scope.organizationId,
      productId: prod.id,
      ncm: data.ncm,
      cest: data.cest,
      gtin: data.gtin,
      origin: data.origin,
      commercialUnit: data.commercialUnit,
      cfopInternal: data.cfopInternal,
      cfopInterstate: data.cfopInterstate,
      csosn: data.csosn,
      icmsCst: data.icmsCst,
      pisCst: data.pisCst,
      cofinsCst: data.cofinsCst,
      catalogVersion: data.catalogVersion,
      effectiveFrom: data.effectiveFrom,
      status: "active",
      version: 1,
      updatedByUserId: params.actor.userId,
    })
    .onConflictDoUpdate({
      target: [
        fiscalProductProfiles.organizationId,
        fiscalProductProfiles.productId,
      ],
      set: {
        ncm: data.ncm,
        cest: data.cest,
        gtin: data.gtin,
        origin: data.origin,
        commercialUnit: data.commercialUnit,
        cfopInternal: data.cfopInternal,
        cfopInterstate: data.cfopInterstate,
        csosn: data.csosn,
        icmsCst: data.icmsCst,
        pisCst: data.pisCst,
        cofinsCst: data.cofinsCst,
        catalogVersion: data.catalogVersion,
        effectiveFrom: data.effectiveFrom,
        status: "active",
        updatedByUserId: params.actor.userId,
        updatedAt: now,
      },
    })
    .returning();

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.product_profile_saved",
    targetType: "fiscal_product_profile",
    targetId: saved!.id,
    outcome: "succeeded",
    metadata: { productId: prod.id, ncm: saved!.ncm, csosn: saved!.csosn },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: saved!.id,
    productId: prod.id,
    productName: prod.name,
    productSku: prod.sku,
    ncm: saved!.ncm,
    cest: saved!.cest,
    gtin: saved!.gtin,
    origin: saved!.origin,
    commercialUnit: saved!.commercialUnit,
    cfopInternal: saved!.cfopInternal,
    cfopInterstate: saved!.cfopInterstate,
    csosn: saved!.csosn,
    icmsCst: saved!.icmsCst,
    pisCst: saved!.pisCst,
    cofinsCst: saved!.cofinsCst,
    catalogVersion: saved!.catalogVersion,
    effectiveFrom: saved!.effectiveFrom,
    status: saved!.status,
    version: saved!.version,
  };
}

// ============================================================================
// RESOLUÇÃO INEQUÍVOCA DE EMISSOR POR UNIDADE (NUNCA USA "PRIMEIRO REGISTRO")
// ============================================================================

export async function resolveUnambiguousIssuerForLocationTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  operationKind: "services" | "merchandise";
  explicitIssuerId?: string | null;
}): Promise<typeof fiscalIssuers.$inferSelect | null> {
  const bindings = await params.tx
    .select({
      binding: fiscalIssuerLocations,
      issuer: fiscalIssuers,
    })
    .from(fiscalIssuerLocations)
    .innerJoin(
      fiscalIssuers,
      and(
        eq(fiscalIssuers.id, fiscalIssuerLocations.issuerId),
        eq(fiscalIssuers.organizationId, fiscalIssuerLocations.organizationId),
      ),
    )
    .where(
      and(
        eq(fiscalIssuerLocations.organizationId, params.organizationId),
        eq(fiscalIssuerLocations.locationId, params.locationId),
        eq(fiscalIssuerLocations.status, "active"),
        eq(fiscalIssuers.status, "active"),
      ),
    );

  if (bindings.length === 0) return null;

  if (params.explicitIssuerId) {
    const match = bindings.find(
      (b) => b.issuer.id === params.explicitIssuerId,
    );
    if (!match) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O estabelecimento emissor selecionado não está vinculado e ativo para esta unidade.",
      );
    }
    return match.issuer;
  }

  // Filtra emissores com emissão realmente habilitada para o tipo de operação
  const eligible = bindings.filter((b) => {
    if (!b.issuer.emissionEnabled) return false;
    if (params.operationKind === "services") return b.issuer.nfseEnabled;
    return (
      b.issuer.merchandiseModel !== "none" &&
      ((b.issuer.merchandiseModel === "55" && b.issuer.nfe55Enabled) ||
        (b.issuer.merchandiseModel === "65" && b.issuer.nfce65Enabled))
    );
  });

  if (eligible.length === 0) return null;
  if (eligible.length === 1) return eligible[0]!.issuer;

  // Múltiplos emissores elegíveis: exige exatamente UM padrão explícito ou seleção manual!
  const defaults = eligible.filter((b) =>
    params.operationKind === "services"
      ? b.binding.isDefaultForServices
      : b.binding.isDefaultForMerchandise,
  );
  if (defaults.length === 1) {
    return defaults[0]!.issuer;
  }

  throw new DomainError(
    "CONFLICT",
    `Há ${eligible.length} estabelecimentos emissores ativos para ${params.operationKind === "services" ? "serviços" : "mercadorias"} nesta unidade sem padrão inequívoco definido. Configure o emissor padrão ou selecione explicitamente o estabelecimento.`,
  );
}

export async function listActiveLocationIdsForOrganization(
  organizationId: string,
): Promise<Array<{ id: string; name: string }>> {
  const db = getDb();
  return db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(
      and(
        eq(locations.organizationId, organizationId),
        inArray(locations.status, ["active"]),
      ),
    )
    .orderBy(asc(locations.name));
}
