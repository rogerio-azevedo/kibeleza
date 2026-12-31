import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  POST as uploadCertRoute,
  PUT as testCertRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/certificate/route";
import { PATCH as updateIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/route";
import {
  GET as getFiscalConfigRoute,
  POST as createIssuerRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/route";
import { POST as upsertProdProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/product-profiles/route";
import { POST as upsertSvcProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/service-profiles/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { getDb } from "@/db";
import {
  account as accountTable,
  memberships,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { getAuth } from "@/modules/auth/auth";
import { bootstrapInitialTenant } from "@/modules/bootstrap/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { generateSyntheticA1Pfx } from "./certificate-parser";
import { resolveUnambiguousIssuerForLocationTx } from "./issuers-service";

function jsonReq(
  url: string,
  method: string,
  cookie: string,
  body?: unknown,
): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function signIn(email: string, password: string): Promise<string> {
  const res = await getAuth().api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  return extractCookieHeaderFromSetCookie(res.headers);
}

async function createUserWithRole(params: {
  name: string;
  email: string;
  password: string;
  organizationId: string;
  locationId: string;
  roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional";
}): Promise<string> {
  const db = getDb();
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(params.password);
  const now = new Date();
  await db.insert(userTable).values({
    id,
    name: params.name,
    email: params.email,
    emailVerified: true,
    accountStatus: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(accountTable).values({
    id: crypto.randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: passwordHash,
    createdAt: now,
    updatedAt: now,
  });
  const [m] = await db
    .insert(memberships)
    .values({
      userId: id,
      organizationId: params.organizationId,
      locationId: params.locationId,
      scopeType: "location",
      status: "active",
    })
    .returning();
  await db.insert(roleAssignments).values({
    organizationId: params.organizationId,
    locationId: params.locationId,
    membershipId: m!.id,
    roleCode: params.roleCode,
    status: "active",
  });
  return signIn(params.email, params.password);
}

describe("Plano 04G.1 — Emissores fiscais, perfis tributários, certificado A1 sintético e isolamento", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  it("valida emissor OFF por padrão, upload/renovação A1, rejeições de segurança, ausência de vazamento, RBAC e isolamento multi-tenant", async () => {
    const bootA = await bootstrapInitialTenant({
      ownerName: "Owner Fiscal A",
      ownerEmail: "ownerfa@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão Fiscal A",
      organizationSlug: "salao-fiscal-a",
      locationName: "Matriz Cuiabá",
      locationSlug: "matriz",
      locationTimezone: "America/Cuiaba",
    });
    const ownerACookie = await signIn(
      "ownerfa@salon.test",
      "StrongPassword#2026",
    );

    const gestorACookie = await createUserWithRole({
      name: "Gestor Fiscal A",
      email: "gestorfa@salon.test",
      password: "StrongPassword#2026",
      organizationId: bootA.organizationId,
      locationId: bootA.locationId,
      roleCode: "gestor",
    });
    const recepACookie = await createUserWithRole({
      name: "Recepção A",
      email: "recepfa@salon.test",
      password: "StrongPassword#2026",
      organizationId: bootA.organizationId,
      locationId: bootA.locationId,
      roleCode: "recepcionista",
    });

    const bootB = await bootstrapInitialTenant({
      ownerName: "Owner Fiscal B",
      ownerEmail: "ownerfb@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão Fiscal B",
      organizationSlug: "salao-fiscal-b",
      locationName: "Unidade B",
      locationSlug: "unidade-b",
      locationTimezone: "America/Cuiaba",
    });
    expect(bootB.organizationId).not.toBe(bootA.organizationId);
    const ownerBCookie = await signIn(
      "ownerfb@salon.test",
      "StrongPassword#2026",
    );

    const locAParams = {
      params: Promise.resolve({
        organizationSlug: "salao-fiscal-a",
        locationSlug: "matriz",
      }),
    };

    const issuerPayload = {
      cnpj: "11.222.333/0001-81",
      legalName: "SALAO FISCAL A LTDA",
      tradeName: "Escovato Cuiabá Demo",
      email: "fiscal@salaoa.test",
      postalCode: "78005-100",
      street: "Av. Getúlio Vargas",
      number: "500",
      neighborhood: "Centro",
      city: "Cuiabá",
      uf: "MT",
      ibgeMunicipalityCode: "5103403",
      municipalRegistration: "123456",
      stateRegistration: "139999999",
      cnae: "9602501",
      taxRegime: "simples_nacional",
    };

    // Gestor e Recepção NÃO podem cadastrar emissor/certificado (somente proprietário com fiscal:issuers_manage)
    const gestorCreate = await createIssuerRoute(
      jsonReq("http://localhost/api/fi", "POST", gestorACookie, issuerPayload),
      locAParams,
    );
    expect(gestorCreate.status).toBe(403);

    const recepGet = await getFiscalConfigRoute(
      jsonReq("http://localhost/api/fi", "GET", recepACookie),
      locAParams,
    );
    expect(recepGet.status).toBe(403);

    // Owner cadastra emissor -> nasce OFF por padrão!
    const createdRes = await createIssuerRoute(
      jsonReq("http://localhost/api/fi", "POST", ownerACookie, issuerPayload),
      locAParams,
    );
    expect(createdRes.status).toBe(201);
    const issuer = ((await createdRes.json()) as {
      issuer: {
        id: string;
        version: number;
        emissionEnabled: boolean;
        nfseEnabled: boolean;
        nfce65Enabled: boolean;
        nfe55Enabled: boolean;
      };
    }).issuer;
    expect(issuer.emissionEnabled).toBe(false);
    expect(issuer.nfseEnabled).toBe(false);
    expect(issuer.nfce65Enabled).toBe(false);
    expect(issuer.nfe55Enabled).toBe(false);

    const issuerParams = {
      params: Promise.resolve({
        organizationSlug: "salao-fiscal-a",
        locationSlug: "matriz",
        issuerId: issuer.id,
      }),
    };

    // Não permite ativar emissão antes de enviar certificado A1 válido!
    const enableWithoutCert = await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", ownerACookie, {
        expectedVersion: issuer.version,
        emissionEnabled: true,
        nfseEnabled: true,
      }),
      issuerParams,
    );
    expect(enableWithoutCert.status).toBe(400);

    // Certificado sintético válido para o CNPJ do emissor
    const validPfx = generateSyntheticA1Pfx({
      cnpj: "11222333000181",
      legalName: "SALAO FISCAL A LTDA",
      password: "PasswordA1#2026",
      validDays: 365,
    });
    const wrongCnpjPfx = generateSyntheticA1Pfx({
      cnpj: "99888777000166",
      legalName: "OUTRA EMPRESA LTDA",
      password: "PasswordA1#2026",
      validDays: 365,
    });
    const expiredPfx = generateSyntheticA1Pfx({
      cnpj: "11222333000181",
      legalName: "SALAO FISCAL A LTDA",
      password: "PasswordA1#2026",
      expiredDaysAgo: 5,
    });

    // Rejeita senha errada, expirado e CNPJ divergente
    expect(
      (
        await uploadCertRoute(
          jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
            pfxBase64: validPfx.pfxBuffer.toString("base64"),
            password: "wrong-password",
          }),
          issuerParams,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await uploadCertRoute(
          jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
            pfxBase64: expiredPfx.pfxBuffer.toString("base64"),
            password: "PasswordA1#2026",
          }),
          issuerParams,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await uploadCertRoute(
          jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
            pfxBase64: wrongCnpjPfx.pfxBuffer.toString("base64"),
            password: "PasswordA1#2026",
          }),
          issuerParams,
        )
      ).status,
    ).toBe(400);

    // Upload válido
    const uploadOk = await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
        pfxBase64: validPfx.pfxBuffer.toString("base64"),
        password: "PasswordA1#2026",
      }),
      issuerParams,
    );
    expect(uploadOk.status).toBe(201);
    const certRawText = await uploadOk.text();
    // Garante ausência total de vazamento de senha, PFX ou chave privada
    expect(certRawText).not.toContain("PasswordA1#2026");
    expect(certRawText).not.toContain("pfxCiphertext");
    expect(certRawText).not.toContain("BEGIN PRIVATE KEY");

    // Teste de homologação em simulador
    const testRes = await testCertRoute(
      jsonReq("http://localhost/api/cert", "PUT", ownerACookie),
      issuerParams,
    );
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { ok: boolean; mode: string };
    expect(testJson.ok).toBe(true);
    expect(testJson.mode).toBe("simulator");

    // Renovação preserva o histórico (2 certificados no histórico, 1 ativo)
    const renewedPfx = generateSyntheticA1Pfx({
      cnpj: "11222333000181",
      legalName: "SALAO FISCAL A LTDA",
      password: "NewPasswordA1#2027",
      validDays: 400,
    });
    const renewRes = await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
        pfxBase64: renewedPfx.pfxBuffer.toString("base64"),
        password: "NewPasswordA1#2027",
      }),
      issuerParams,
    );
    expect(renewRes.status).toBe(201);

    // Bloqueia ativar NFC-e 65 em produção sem gate de homologação!
    const blockNfceProd = await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", ownerACookie, {
        expectedVersion: issuer.version,
        emissionEnabled: true,
        merchandiseModel: "65",
        nfce65Enabled: true,
        merchandiseEnvironment: "producao",
        nfce65Homologated: false,
      }),
      issuerParams,
    );
    expect(blockNfceProd.status).toBe(400);

    // Ativa homologação simulada com CSC criptografado -> CSC nunca vaza no GET!
    const enableHomolog = await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", ownerACookie, {
        expectedVersion: issuer.version,
        emissionEnabled: true,
        nfseEnabled: true,
        nfseEnvironment: "homologacao",
        nfseProviderMode: "simulator",
        merchandiseModel: "65",
        nfce65Enabled: true,
        merchandiseEnvironment: "homologacao",
        merchandiseProviderMode: "simulator",
        nfceCscId: "000001",
        nfceCscToken: "SUPER-SECRET-CSC-TOKEN-999",
      }),
      issuerParams,
    );
    expect(enableHomolog.status).toBe(200);
    const updatedIssuerJson = await enableHomolog.text();
    expect(updatedIssuerJson).not.toContain("SUPER-SECRET-CSC-TOKEN-999");
    expect(updatedIssuerJson).toContain('"hasNfceCscConfigured":true');
    expect(updatedIssuerJson).toContain('"certificateHistoryCount":2');

    // Gestor (fiscal:tax_config_manage) pode configurar perfil fiscal de serviço e de produto!
    const svcProfRes = await upsertSvcProfileRoute(
      jsonReq("http://localhost/api/fsp", "POST", gestorACookie, {
        issuerId: issuer.id,
        name: "Cabeleireiro Padrão Cuiabá",
        catalogVersion: "LC116-2026 / NT009",
        catalogSource: "Portal Nacional NFS-e",
        effectiveFrom: "2026-01-01",
        cnae: "9602501",
        cTribNac: "060101",
        nbsCode: "122021000",
        issRateBps: 200,
        issRetained: false,
      }),
      locAParams,
    );
    expect(svcProfRes.status).toBe(200);

    const prodId = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", ownerACookie, {
            name: "Shampoo Fiscal",
            priceCents: 6800,
            initialStockQty: "10",
          }),
          locAParams,
        )
      ).json()
    ).product.id as string;

    const prodProfRes = await upsertProdProfileRoute(
      jsonReq("http://localhost/api/fpp", "POST", gestorACookie, {
        productId: prodId,
        ncm: "33051000",
        cfopInternal: "5102",
        cfopInterstate: "6102",
        csosn: "102",
        catalogVersion: "TIPI-2026",
        effectiveFrom: "2026-01-01",
      }),
      locAParams,
    );
    expect(prodProfRes.status).toBe(200);

    // Múltiplos emissores ativos na mesma unidade sem padrão inequívoco -> rejeita com CONFLICT (não usa "primeiro registro")!
    const issuer2Res = await createIssuerRoute(
      jsonReq("http://localhost/api/fi", "POST", ownerACookie, {
        ...issuerPayload,
        cnpj: "22.333.444/0001-55",
        legalName: "SALAO FISCAL A FILIAL 2 LTDA",
        isDefaultForServices: true, // ambos marcados default -> ambíguo!
      }),
      locAParams,
    );
    expect(issuer2Res.status).toBe(201);
    const issuer2 = ((await issuer2Res.json()) as {
      issuer: { id: string; version: number };
    }).issuer;
    const pfx2 = generateSyntheticA1Pfx({
      cnpj: "22333444000155",
      legalName: "SALAO FISCAL A FILIAL 2 LTDA",
      password: "Pass2#2026",
    });
    await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
        pfxBase64: pfx2.pfxBuffer.toString("base64"),
        password: "Pass2#2026",
      }),
      {
        params: Promise.resolve({
          organizationSlug: "salao-fiscal-a",
          locationSlug: "matriz",
          issuerId: issuer2.id,
        }),
      },
    );
    await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", ownerACookie, {
        expectedVersion: issuer2.version,
        emissionEnabled: true,
        nfseEnabled: true,
      }),
      {
        params: Promise.resolve({
          organizationSlug: "salao-fiscal-a",
          locationSlug: "matriz",
          issuerId: issuer2.id,
        }),
      },
    );

    const db = getDb();
    await expect(
      resolveUnambiguousIssuerForLocationTx({
        tx: db,
        organizationId: bootA.organizationId,
        locationId: bootA.locationId,
        operationKind: "services",
      }),
    ).rejects.toThrow(/sem padrão inequívoco/);

    // Tenant B bloqueado de ler ou alterar emissores/certificados do Tenant A
    const crossTenantGet = await getFiscalConfigRoute(
      jsonReq("http://localhost/api/fi", "GET", ownerBCookie),
      locAParams,
    );
    expect(crossTenantGet.status).toBe(403);
  });
});
