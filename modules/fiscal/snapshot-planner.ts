import type {
  FiscalDocumentType,
  FiscalEnvironment,
  FiscalMerchandiseModel,
  FiscalNfseLayout,
  FiscalProviderMode,
  FiscalTaxRegime,
} from "@/db/schema/fiscal";
import type { PersonAddress } from "@/db/schema/people";
import { allocateProportionally, calculateBpsCents } from "@/lib/money";

export type SnapshotCommandItemInput = {
  commandItemId: string;
  itemType: "service" | "product" | "tip";
  serviceId: string | null;
  productId: string | null;
  description: string;
  quantity: number;
  unitPriceCents: number;
  grossAmountCents: number;
  discountCents: number;
  netAmountCents: number;
  servicePerformed: boolean;
};

export type SnapshotPaymentInput = {
  methodType: string;
  methodName: string;
  appliedAmountCents: number;
  tenderedAmountCents: number;
  changeCents: number;
  installmentsCount: number;
  cardBrand: string | null;
};

export type SnapshotIssuerInput = {
  id: string;
  cnpj: string;
  legalName: string;
  tradeName: string | null;
  email: string | null;
  phone: string | null;
  postalCode: string;
  street: string;
  number: string;
  complement: string | null;
  neighborhood: string;
  city: string;
  uf: string;
  ibgeMunicipalityCode: string;
  municipalRegistration: string | null;
  stateRegistration: string | null;
  cnae: string;
  taxRegime: FiscalTaxRegime;
  crt: number;
  nfseEnabled: boolean;
  nfseEnvironment: FiscalEnvironment;
  nfseLayoutVersion: FiscalNfseLayout;
  nfseProviderMode: FiscalProviderMode;
  merchandiseModel: FiscalMerchandiseModel;
  nfe55Enabled: boolean;
  nfce65Enabled: boolean;
  merchandiseEnvironment: FiscalEnvironment;
  merchandiseProviderMode: FiscalProviderMode;
  defaultNfseSeries: string;
  defaultNfe55Series: number;
  defaultNfce65Series: number;
};

export type SnapshotServiceProfileInput = {
  id: string;
  serviceId: string | null;
  name: string;
  catalogVersion: string;
  cnae: string;
  cTribNac: string;
  cTribMun: string | null;
  nbsCode: string | null;
  serviceDescriptionTemplate: string | null;
  issRateBps: number;
  issRetained: boolean;
  issExigibility: string;
  ibsCbsCst: string;
  ibsCbsClassTrib: string;
  cIndOp: string;
  finNfse: string;
  indFinal: string;
  indDest: string;
  groupingKey: string;
};

export type SnapshotProductProfileInput = {
  productId: string;
  sku: string | null;
  ncm: string;
  cest: string | null;
  gtin: string | null;
  origin: number;
  commercialUnit: string;
  cfopInternal: string;
  cfopInterstate: string;
  csosn: string;
  icmsCst: string | null;
  pisCst: string;
  cofinsCst: string;
  catalogVersion: string;
};

export type SnapshotCustomerInput = {
  customerProfileId: string;
  fullName: string;
  cpf: string | null;
  email: string | null;
  phoneE164: string | null;
  address: PersonAddress | null;
};

export type PlannedFiscalDocumentItem = {
  commandItemId: string;
  lineNumber: number;
  itemKind: "service" | "product";
  description: string;
  quantityMilli: number;
  unit: string;
  unitPriceCents: number;
  grossCents: number;
  itemDiscountCents: number;
  globalDiscountShareCents: number;
  netCents: number;
  fiscalClassificationSnapshot: Record<string, unknown>;
};

export type PlannedFiscalDocument = {
  documentType: FiscalDocumentType;
  issuerId: string;
  environment: FiscalEnvironment;
  providerMode: FiscalProviderMode;
  layoutVersion: string;
  series: string;
  fiscalGroupKey: string;
  idempotencyKey: string;
  grossCents: number;
  discountCents: number;
  netCents: number;
  taxTotalCents: number;
  isSimulation: boolean;
  issuerSnapshot: Record<string, unknown>;
  recipientSnapshot: Record<string, unknown>;
  paymentsSnapshot: Array<Record<string, unknown>>;
  taxSummarySnapshot: Record<string, unknown>;
  commandSnapshot: Record<string, unknown>;
  items: PlannedFiscalDocumentItem[];
  preValidationError: { code: string; message: string } | null;
};

/**
 * Planejador puro e 100% determinístico em centavos inteiros para geração de documentos fiscais
 * a partir do snapshot da comanda fechada.
 *
 * Invariantes:
 * - Nunca usa ponto flutuante.
 * - Rateia desconto global proporcionalmente sobre itens descontáveis (serviços + produtos vendidos),
 *   jamais sobre gorjetas; consumo interno não entra como item faturável.
 * - Agrupa serviços exclusivamente quando compartilham o mesmo `groupingKey` fiscal;
 *   serviços com perfis fiscais distintos geram NFS-e separadas.
 * - Nunca inventa CPF ou endereço do cliente.
 * - Seleciona modelo 65 (NFC-e) ou 55 (NF-e) estritamente pela política do emissor (sem fallback silencioso).
 */
export function planFiscalDocumentsForCommand(params: {
  commandId: string;
  commandNumber: number;
  locationId: string;
  closedAtIso: string;
  globalDiscountCents: number;
  items: readonly SnapshotCommandItemInput[];
  payments: readonly SnapshotPaymentInput[];
  customer: SnapshotCustomerInput;
  serviceIssuer: SnapshotIssuerInput | null;
  merchandiseIssuer: SnapshotIssuerInput | null;
  serviceProfiles: readonly SnapshotServiceProfileInput[];
  productProfiles: ReadonlyMap<string, SnapshotProductProfileInput>;
}): PlannedFiscalDocument[] {
  // Filtra apenas itens faturáveis (serviços realizados + produtos de revenda).
  // Gorjetas e consumo interno ficam explicitamente fora até validação contábil.
  const fiscalizableItems = params.items.filter(
    (it) =>
      (it.itemType === "service" && it.servicePerformed) ||
      it.itemType === "product",
  );

  if (fiscalizableItems.length === 0) return [];

  // Rateio determinístico do desconto global em centavos inteiros (Hamilton / maiores restos)
  const weights = fiscalizableItems.map((it) => it.netAmountCents);
  const globalDiscountShares = allocateProportionally(
    params.globalDiscountCents,
    weights,
  );
  const shareByItemId = new Map<string, number>();
  for (let i = 0; i < fiscalizableItems.length; i++) {
    shareByItemId.set(
      fiscalizableItems[i]!.commandItemId,
      globalDiscountShares[i] ?? 0,
    );
  }

  const recipientSnapshot: Record<string, unknown> = {
    customerProfileId: params.customer.customerProfileId,
    name: params.customer.fullName,
    cpf: params.customer.cpf, // nunca fabricado; null se ausente
    email: params.customer.email,
    phone: params.customer.phoneE164,
    address: params.customer.address ?? null,
  };

  const baseCommandSnapshot = {
    commandId: params.commandId,
    commandNumber: params.commandNumber,
    locationId: params.locationId,
    closedAt: params.closedAtIso,
  };

  const plans: PlannedFiscalDocument[] = [];

  // =========================================================================
  // 1) SERVIÇOS -> NFS-e (agrupados somente por perfil fiscal compatível)
  // =========================================================================
  const serviceItems = fiscalizableItems.filter((i) => i.itemType === "service");
  if (
    serviceItems.length > 0 &&
    params.serviceIssuer &&
    params.serviceIssuer.nfseEnabled
  ) {
    const issuer = params.serviceIssuer;
    const defaultProfile =
      params.serviceProfiles.find((p) => p.serviceId === null) ?? null;

    const groups = new Map<
      string,
      {
        profile: SnapshotServiceProfileInput | null;
        items: SnapshotCommandItemInput[];
      }
    >();

    for (const item of serviceItems) {
      const specific = item.serviceId
        ? params.serviceProfiles.find((p) => p.serviceId === item.serviceId)
        : undefined;
      const profile = specific ?? defaultProfile;
      const groupKey = profile ? profile.groupingKey : "unconfigured_service";
      const bucket = groups.get(groupKey) ?? { profile, items: [] };
      bucket.items.push(item);
      groups.set(groupKey, bucket);
    }

    const sortedGroupKeys = Array.from(groups.keys()).sort();
    for (const groupKey of sortedGroupKeys) {
      const bucket = groups.get(groupKey)!;
      const profile = bucket.profile;

      const docItems: PlannedFiscalDocumentItem[] = bucket.items.map(
        (it, idx) => {
          const gShare = shareByItemId.get(it.commandItemId) ?? 0;
          const totalDisc = it.discountCents + gShare;
          return {
            commandItemId: it.commandItemId,
            lineNumber: idx + 1,
            itemKind: "service",
            description: it.description,
            quantityMilli: it.quantity * 1000,
            unit: "SV",
            unitPriceCents: it.unitPriceCents,
            grossCents: it.grossAmountCents,
            itemDiscountCents: it.discountCents,
            globalDiscountShareCents: gShare,
            netCents: it.grossAmountCents - totalDisc,
            fiscalClassificationSnapshot: profile
              ? {
                  profileId: profile.id,
                  profileName: profile.name,
                  catalogVersion: profile.catalogVersion,
                  cnae: profile.cnae,
                  cTribNac: profile.cTribNac,
                  cTribMun: profile.cTribMun,
                  nbsCode: profile.nbsCode,
                  issRateBps: profile.issRateBps,
                  issRetained: profile.issRetained,
                  issExigibility: profile.issExigibility,
                  ibsCbsCst: profile.ibsCbsCst,
                  ibsCbsClassTrib: profile.ibsCbsClassTrib,
                  cIndOp: profile.cIndOp,
                  finNfse: profile.finNfse,
                  indFinal: profile.indFinal,
                  indDest: profile.indDest,
                }
              : { missingProfile: true },
          };
        },
      );

      const grossCents = docItems.reduce((acc, i) => acc + i.grossCents, 0);
      const discountCents = docItems.reduce(
        (acc, i) => acc + i.itemDiscountCents + i.globalDiscountShareCents,
        0,
      );
      const netCents = grossCents - discountCents;
      const issCents = profile
        ? calculateBpsCents(netCents, profile.issRateBps)
        : 0;

      const preValidationError = !profile
        ? {
            code: "FISCAL_SERVICE_PROFILE_MISSING",
            message:
              "Perfil fiscal de serviço (CNAE / cTribNac / ISS) não configurado para este estabelecimento. Configure na Central Fiscal e reprocesse sem duplicar a venda.",
          }
        : null;

      plans.push({
        documentType: "nfse",
        issuerId: issuer.id,
        environment: issuer.nfseEnvironment,
        providerMode: issuer.nfseProviderMode,
        layoutVersion: issuer.nfseLayoutVersion,
        series: issuer.defaultNfseSeries,
        fiscalGroupKey: `nfse:${groupKey}`,
        idempotencyKey: `cmd:${params.commandId}:emit:${issuer.id}:${issuer.nfseEnvironment}:nfse:${groupKey}:v1`,
        grossCents,
        discountCents,
        netCents,
        taxTotalCents: issCents,
        isSimulation: issuer.nfseProviderMode === "simulator",
        issuerSnapshot: buildIssuerSnapshot(issuer),
        recipientSnapshot,
        paymentsSnapshot: scalePaymentsForDocument(params.payments, netCents),
        taxSummarySnapshot: {
          regime: issuer.taxRegime,
          crt: issuer.crt,
          issRateBps: profile?.issRateBps ?? 0,
          issRetained: profile?.issRetained ?? false,
          issCents,
          ibsCbsCst: profile?.ibsCbsCst ?? null,
          ibsCbsClassTrib: profile?.ibsCbsClassTrib ?? null,
          layoutVersion: issuer.nfseLayoutVersion,
        },
        commandSnapshot: baseCommandSnapshot,
        items: docItems,
        preValidationError,
      });
    }
  }

  // =========================================================================
  // 2) MERCADORIAS (PRODUTOS DE REVENDA) -> NFC-e 65 ou NF-e 55 conforme política
  // =========================================================================
  const productItems = fiscalizableItems.filter((i) => i.itemType === "product");
  if (
    productItems.length > 0 &&
    params.merchandiseIssuer &&
    params.merchandiseIssuer.merchandiseModel !== "none"
  ) {
    const issuer = params.merchandiseIssuer;
    const modelEnabled =
      (issuer.merchandiseModel === "65" && issuer.nfce65Enabled) ||
      (issuer.merchandiseModel === "55" && issuer.nfe55Enabled);

    if (modelEnabled) {
      const docType: FiscalDocumentType =
        issuer.merchandiseModel === "65" ? "nfce_65" : "nfe_55";
      const series =
        docType === "nfce_65"
          ? String(issuer.defaultNfce65Series)
          : String(issuer.defaultNfe55Series);

      let missingProductProfileName: string | null = null;
      const docItems: PlannedFiscalDocumentItem[] = productItems.map(
        (it, idx) => {
          const gShare = shareByItemId.get(it.commandItemId) ?? 0;
          const totalDisc = it.discountCents + gShare;
          const pProf = it.productId
            ? params.productProfiles.get(it.productId)
            : undefined;
          if (!pProf && !missingProductProfileName) {
            missingProductProfileName = it.description;
          }
          return {
            commandItemId: it.commandItemId,
            lineNumber: idx + 1,
            itemKind: "product",
            description: it.description,
            quantityMilli: it.quantity * 1000,
            unit: pProf?.commercialUnit ?? "UN",
            unitPriceCents: it.unitPriceCents,
            grossCents: it.grossAmountCents,
            itemDiscountCents: it.discountCents,
            globalDiscountShareCents: gShare,
            netCents: it.grossAmountCents - totalDisc,
            fiscalClassificationSnapshot: pProf
              ? {
                  productId: pProf.productId,
                  sku: pProf.sku ?? it.productId?.slice(0, 8) ?? "PROD",
                  ncm: pProf.ncm,
                  cest: pProf.cest,
                  gtin: pProf.gtin,
                  origin: pProf.origin,
                  commercialUnit: pProf.commercialUnit,
                  cfopInternal: pProf.cfopInternal,
                  cfopInterstate: pProf.cfopInterstate,
                  csosn: pProf.csosn,
                  icmsCst: pProf.icmsCst,
                  pisCst: pProf.pisCst,
                  cofinsCst: pProf.cofinsCst,
                  catalogVersion: pProf.catalogVersion,
                }
              : { missingProfile: true, productId: it.productId },
          };
        },
      );

      const grossCents = docItems.reduce((acc, i) => acc + i.grossCents, 0);
      const discountCents = docItems.reduce(
        (acc, i) => acc + i.itemDiscountCents + i.globalDiscountShareCents,
        0,
      );
      const netCents = grossCents - discountCents;

      let preValidationError: { code: string; message: string } | null = null;
      if (missingProductProfileName) {
        preValidationError = {
          code: "FISCAL_PRODUCT_PROFILE_MISSING",
          message: `Classificação fiscal (NCM/CFOP/CSOSN) ausente para o produto "${missingProductProfileName}". Cadastre os dados fiscais e reprocesse sem duplicar a venda.`,
        };
      } else if (!issuer.stateRegistration) {
        preValidationError = {
          code: "ISSUER_IE_MISSING",
          message:
            "Inscrição Estadual (IE) do estabelecimento emissor obrigatória para documento de mercadoria.",
        };
      } else if (docType === "nfe_55") {
        // NF-e modelo 55 EXIGE destinatário identificado com CPF/CNPJ e endereço completo (nunca inventa dados!)
        const addr = params.customer.address;
        const hasValidAddr =
          Boolean(addr?.street?.trim()) &&
          Boolean(addr?.number?.trim()) &&
          Boolean(addr?.neighborhood?.trim()) &&
          Boolean(addr?.city?.trim()) &&
          Boolean(addr?.state?.trim()) &&
          Boolean(addr?.cep?.replace(/\D/g, "").length === 8);
        if (!params.customer.cpf || !hasValidAddr) {
          preValidationError = {
            code: "NFE55_RECIPIENT_INCOMPLETE",
            message:
              "NF-e modelo 55 exige CPF/CNPJ e endereço completo do destinatário na ficha do cliente. Complete o cadastro do cliente e reprocesse.",
          };
        }
      }

      plans.push({
        documentType: docType,
        issuerId: issuer.id,
        environment: issuer.merchandiseEnvironment,
        providerMode: issuer.merchandiseProviderMode,
        layoutVersion: docType === "nfce_65" ? "nfce-4.00-mt" : "nfe-4.00",
        series,
        fiscalGroupKey: `${docType}:default`,
        idempotencyKey: `cmd:${params.commandId}:emit:${issuer.id}:${issuer.merchandiseEnvironment}:${docType}:default:v1`,
        grossCents,
        discountCents,
        netCents,
        taxTotalCents: 0,
        isSimulation: issuer.merchandiseProviderMode === "simulator",
        issuerSnapshot: buildIssuerSnapshot(issuer),
        recipientSnapshot,
        paymentsSnapshot: scalePaymentsForDocument(params.payments, netCents),
        taxSummarySnapshot: {
          regime: issuer.taxRegime,
          crt: issuer.crt,
          model: issuer.merchandiseModel,
        },
        commandSnapshot: baseCommandSnapshot,
        items: docItems,
        preValidationError,
      });
    }
  }

  return plans;
}

function buildIssuerSnapshot(
  issuer: SnapshotIssuerInput,
): Record<string, unknown> {
  return {
    id: issuer.id,
    cnpj: issuer.cnpj,
    legalName: issuer.legalName,
    tradeName: issuer.tradeName,
    email: issuer.email,
    phone: issuer.phone,
    postalCode: issuer.postalCode,
    street: issuer.street,
    number: issuer.number,
    complement: issuer.complement,
    neighborhood: issuer.neighborhood,
    city: issuer.city,
    uf: issuer.uf,
    ibgeMunicipalityCode: issuer.ibgeMunicipalityCode,
    municipalRegistration: issuer.municipalRegistration,
    stateRegistration: issuer.stateRegistration,
    cnae: issuer.cnae,
    taxRegime: issuer.taxRegime,
    crt: issuer.crt,
  };
}

/**
 * Proporciona os pagamentos da comanda ao valor líquido de cada documento fiscal
 * em centavos inteiros (conservando soma exata == documentNetCents).
 */
function scalePaymentsForDocument(
  payments: readonly SnapshotPaymentInput[],
  documentNetCents: number,
): Array<Record<string, unknown>> {
  if (payments.length === 0 || documentNetCents <= 0) {
    return [
      {
        methodType: "other",
        methodName: "Sem pagamento",
        amountCents: 0,
        changeCents: 0,
        installmentsCount: 1,
        cardBrand: null,
      },
    ];
  }
  const weights = payments.map((p) => p.appliedAmountCents);
  const allocated = allocateProportionally(documentNetCents, weights);
  return payments.map((p, idx) => ({
    methodType: p.methodType,
    methodName: p.methodName,
    amountCents: allocated[idx] ?? 0,
    changeCents: p.changeCents,
    installmentsCount: p.installmentsCount,
    cardBrand: p.cardBrand,
  }));
}
