import { describe, expect, it } from "vitest";
import {
  planFiscalDocumentsForCommand,
  type SnapshotIssuerInput,
  type SnapshotProductProfileInput,
  type SnapshotServiceProfileInput,
} from "./snapshot-planner";

const baseIssuer: SnapshotIssuerInput = {
  id: "issuer-1",
  cnpj: "11222333000181",
  legalName: "SALAO EXEMPLO LTDA",
  tradeName: "Escovato Demo",
  email: "fiscal@exemplo.test",
  phone: "6530000000",
  postalCode: "78005100",
  street: "Av. Central",
  number: "100",
  complement: null,
  neighborhood: "Centro",
  city: "Cuiabá",
  uf: "MT",
  ibgeMunicipalityCode: "5103403",
  municipalRegistration: "12345",
  stateRegistration: "139999999",
  cnae: "9602501",
  taxRegime: "simples_nacional",
  crt: 1,
  nfseEnabled: true,
  nfseEnvironment: "homologacao",
  nfseLayoutVersion: "nt009",
  nfseProviderMode: "simulator",
  merchandiseModel: "65",
  nfe55Enabled: false,
  nfce65Enabled: true,
  merchandiseEnvironment: "homologacao",
  merchandiseProviderMode: "simulator",
  defaultNfseSeries: "1",
  defaultNfe55Series: 1,
  defaultNfce65Series: 1,
};

const cabeloProfile: SnapshotServiceProfileInput = {
  id: "prof-cabelo",
  serviceId: "svc-1",
  name: "Cabelo 06.01",
  catalogVersion: "LC116-2026",
  cnae: "9602501",
  cTribNac: "060101",
  cTribMun: null,
  nbsCode: "122021000",
  serviceDescriptionTemplate: null,
  issRateBps: 200,
  issRetained: false,
  issExigibility: "1",
  ibsCbsCst: "000",
  ibsCbsClassTrib: "000001",
  cIndOp: "050101",
  finNfse: "0",
  indFinal: "1",
  indDest: "0",
  groupingKey: "060101:200:std:000",
};

const esteticaProfile: SnapshotServiceProfileInput = {
  ...cabeloProfile,
  id: "prof-estetica",
  serviceId: "svc-2",
  name: "Estética 06.02",
  cnae: "9602502",
  cTribNac: "060201",
  issRateBps: 500,
  groupingKey: "060201:500:std:000",
};

describe("Planejador determinístico de snapshots fiscais (04G.2)", () => {
  it("rateia desconto global em centavos exatos, separa serviços por perfil fiscal distinto, gera NFC-e para produto e ignora gorjeta", () => {
    const productProfiles = new Map<string, SnapshotProductProfileInput>([
      [
        "prod-1",
        {
          productId: "prod-1",
          sku: "SHAMP-1",
          ncm: "33051000",
          cest: null,
          gtin: "7890000100011",
          origin: 0,
          commercialUnit: "UN",
          cfopInternal: "5102",
          cfopInterstate: "6102",
          csosn: "102",
          icmsCst: null,
          pisCst: "49",
          cofinsCst: "49",
          catalogVersion: "TIPI-2026",
        },
      ],
    ]);

    const plans = planFiscalDocumentsForCommand({
      commandId: "cmd-1",
      commandNumber: 42,
      locationId: "loc-1",
      closedAtIso: "2026-12-30T15:00:00.000Z",
      globalDiscountCents: 1000, // R$ 10,00 sobre R$ 300,00 descontáveis
      items: [
        {
          commandItemId: "ci-1",
          itemType: "service",
          serviceId: "svc-1",
          productId: null,
          description: "Escova lisa",
          quantity: 1,
          unitPriceCents: 10000,
          grossAmountCents: 10000,
          discountCents: 0,
          netAmountCents: 10000,
          servicePerformed: true,
        },
        {
          commandItemId: "ci-2",
          itemType: "service",
          serviceId: "svc-2",
          productId: null,
          description: "Design de sobrancelhas",
          quantity: 1,
          unitPriceCents: 10000,
          grossAmountCents: 10000,
          discountCents: 0,
          netAmountCents: 10000,
          servicePerformed: true,
        },
        {
          commandItemId: "ci-3",
          itemType: "product",
          serviceId: null,
          productId: "prod-1",
          description: "Shampoo 300ml",
          quantity: 1,
          unitPriceCents: 10000,
          grossAmountCents: 10000,
          discountCents: 0,
          netAmountCents: 10000,
          servicePerformed: true,
        },
        {
          commandItemId: "ci-tip",
          itemType: "tip",
          serviceId: null,
          productId: null,
          description: "Gorjeta",
          quantity: 1,
          unitPriceCents: 2000,
          grossAmountCents: 2000,
          discountCents: 0,
          netAmountCents: 2000,
          servicePerformed: true,
        },
      ],
      payments: [
        {
          methodType: "pix",
          methodName: "PIX",
          appliedAmountCents: 31000,
          tenderedAmountCents: 31000,
          changeCents: 0,
          installmentsCount: 1,
          cardBrand: null,
        },
      ],
      customer: {
        customerProfileId: "cust-1",
        fullName: "Amanda Cliente",
        cpf: null, // sem CPF -> nunca fabricar!
        email: null,
        phoneE164: "+5565990000101",
        address: null,
      },
      serviceIssuer: baseIssuer,
      merchandiseIssuer: baseIssuer,
      serviceProfiles: [cabeloProfile, esteticaProfile],
      productProfiles,
    });

    // 2 NFS-e (perfis distintos 060101 vs 060201) + 1 NFC-e 65 (produto) = 3 documentos! Gorjeta excluída.
    expect(plans).toHaveLength(3);
    const nfseDocs = plans.filter((p) => p.documentType === "nfse");
    const nfceDocs = plans.filter((p) => p.documentType === "nfce_65");
    expect(nfseDocs).toHaveLength(2);
    expect(nfceDocs).toHaveLength(1);

    // Soma exata dos descontos globais rateados = 1000 centavos (334 + 333 + 333)
    const totalDiscount = plans.reduce((acc, p) => acc + p.discountCents, 0);
    const totalNet = plans.reduce((acc, p) => acc + p.netCents, 0);
    expect(totalDiscount).toBe(1000);
    expect(totalNet).toBe(29000);

    // Nenhum CPF inventado
    for (const p of plans) {
      expect(p.recipientSnapshot.cpf).toBeNull();
      expect(p.preValidationError).toBeNull();
    }
  });

  it("bloqueia pré-validação de NF-e 55 quando cliente não possui CPF e endereço completo (nunca inventa dados)", () => {
    const issuer55: SnapshotIssuerInput = {
      ...baseIssuer,
      merchandiseModel: "55",
      nfe55Enabled: true,
      nfce65Enabled: false,
    };
    const productProfiles = new Map<string, SnapshotProductProfileInput>([
      [
        "prod-1",
        {
          productId: "prod-1",
          sku: "SHAMP-1",
          ncm: "33051000",
          cest: null,
          gtin: null,
          origin: 0,
          commercialUnit: "UN",
          cfopInternal: "5102",
          cfopInterstate: "6102",
          csosn: "102",
          icmsCst: null,
          pisCst: "49",
          cofinsCst: "49",
          catalogVersion: "TIPI-2026",
        },
      ],
    ]);

    const plans = planFiscalDocumentsForCommand({
      commandId: "cmd-55",
      commandNumber: 43,
      locationId: "loc-1",
      closedAtIso: "2026-12-30T15:00:00.000Z",
      globalDiscountCents: 0,
      items: [
        {
          commandItemId: "ci-p1",
          itemType: "product",
          serviceId: null,
          productId: "prod-1",
          description: "Shampoo",
          quantity: 1,
          unitPriceCents: 5000,
          grossAmountCents: 5000,
          discountCents: 0,
          netAmountCents: 5000,
          servicePerformed: true,
        },
      ],
      payments: [
        {
          methodType: "pix",
          methodName: "PIX",
          appliedAmountCents: 5000,
          tenderedAmountCents: 5000,
          changeCents: 0,
          installmentsCount: 1,
          cardBrand: null,
        },
      ],
      customer: {
        customerProfileId: "cust-2",
        fullName: "Cliente Sem Endereço",
        cpf: null,
        email: null,
        phoneE164: "+5565990000102",
        address: null,
      },
      serviceIssuer: null,
      merchandiseIssuer: issuer55,
      serviceProfiles: [],
      productProfiles,
    });

    expect(plans).toHaveLength(1);
    expect(plans[0]!.documentType).toBe("nfe_55");
    expect(plans[0]!.preValidationError?.code).toBe("NFE55_RECIPIENT_INCOMPLETE");
  });
});
