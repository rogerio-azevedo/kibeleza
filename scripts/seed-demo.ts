import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../db/schema";
import { normalizeSearchText } from "../lib/br-format";
import { assertIsolatedLocalDatabase } from "../lib/db-url";
import {
  addDaysToIsoDate,
  getTodayIsoInTimeZone,
  zonedDateMinuteToUtc,
} from "../lib/time-slots";
import {
  generateSyntheticA1Pfx,
  parseAndValidateA1Pfx,
} from "../modules/fiscal/certificate-parser";
import {
  encryptFiscalBuffer,
  encryptFiscalSecret,
} from "../modules/fiscal/crypto-core";

/**
 * Seed fictício e idempotente EXCLUSIVO para ambiente local/dev (Escovato Demo + Ateliê Brisa Demo).
 * - Bloqueado por assertIsolatedLocalDatabase: NUNCA executa em banco remoto/produção.
 * - Dados 100% sintéticos (domínios .test, telefones fictícios (65) 99000-01XX).
 * - Não imprime senhas nem URLs de banco no log.
 */
async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  assertIsolatedLocalDatabase(databaseUrl, "seed:demo");

  const demoPassword = process.env.DEMO_SEED_PASSWORD ?? "";
  if (demoPassword.length < 8) {
    throw new Error(
      "Defina DEMO_SEED_PASSWORD (mínimo 8 caracteres) no ambiente para executar o seed demo local.",
    );
  }

  const pool = new Pool({ connectionString: databaseUrl, max: 2, ssl: false });
  const db = drizzle(pool, { schema });

  try {
    const existing = await db
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, "escovato-demo"))
      .limit(1);

    const tz = "America/Cuiaba";
    const todayIso = getTodayIsoInTimeZone(tz);

    if (existing.length > 0) {
      await ensureDemoPaymentMethods(db, existing[0]!.id, todayIso);
      await ensureDemoFinanceSetup(db, existing[0]!.id, todayIso);
      await ensureDemoCommissionsSetup(db, existing[0]!.id, todayIso);
      await ensureDemoInventorySetup(db, existing[0]!.id);
      await ensureDemoFiscalSetup(db, existing[0]!.id);
      await ensureDemoDashboardShowcase(db, existing[0]!.id, todayIso, tz);
      console.log(
        "Seed Escovato Demo já aplicado neste banco de desenvolvimento. Configurações complementares garantidas idempotentemente.",
      );
      return;
    }

    const yesterdayIso = addDaysToIsoDate(todayIso, -1);
    const tomorrowIso = addDaysToIsoDate(todayIso, 1);

    const passwordHash = await hashPassword(demoPassword);
    const now = new Date();

    await db.transaction(async (tx) => {
      const createAccount = async (name: string, email: string) => {
        const id = crypto.randomUUID();
        await tx.insert(schema.user).values({
          id,
          name,
          email: email.trim().toLowerCase(),
          emailVerified: true,
          accountStatus: "active",
          createdAt: now,
          updatedAt: now,
        });
        await tx.insert(schema.account).values({
          id: crypto.randomUUID(),
          accountId: id,
          providerId: "credential",
          userId: id,
          password: passwordHash,
          createdAt: now,
          updatedAt: now,
        });
        return id;
      };

      const grantScope = async (params: {
        userId: string;
        organizationId: string;
        locationId: string | null;
        roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional";
        grantedByUserId: string;
      }) => {
        const [m] = await tx
          .insert(schema.memberships)
          .values({
            userId: params.userId,
            organizationId: params.organizationId,
            locationId: params.locationId,
            scopeType: params.locationId ? "location" : "organization",
            status: "active",
          })
          .returning();

        await tx.insert(schema.roleAssignments).values({
          organizationId: params.organizationId,
          locationId: params.locationId,
          membershipId: m!.id,
          roleCode: params.roleCode,
          status: "active",
          grantedByUserId: params.grantedByUserId,
        });
        return m!.id;
      };

      // ============================================================
      // 1) SALÃO PRINCIPAL DEMO: Escovato Demo (2 unidades)
      // ============================================================
      const [orgDemo] = await tx
        .insert(schema.organizations)
        .values({
          name: "Escovato Demo",
          slug: "escovato-demo",
          status: "active",
        })
        .returning();

      const [locMatriz] = await tx
        .insert(schema.locations)
        .values({
          organizationId: orgDemo!.id,
          name: "Unidade Matriz",
          slug: "matriz",
          timezone: tz,
          status: "active",
        })
        .returning();

      const [locGoiabeiras] = await tx
        .insert(schema.locations)
        .values({
          organizationId: orgDemo!.id,
          name: "Unidade Goiabeiras",
          slug: "goiabeiras",
          timezone: tz,
          status: "active",
        })
        .returning();

      const ownerId = await createAccount(
        "Clara Vasconcelos",
        "proprietaria@escovato-demo.test",
      );
      await grantScope({
        userId: ownerId,
        organizationId: orgDemo!.id,
        locationId: null,
        roleCode: "proprietario",
        grantedByUserId: ownerId,
      });
      await grantScope({
        userId: ownerId,
        organizationId: orgDemo!.id,
        locationId: locMatriz!.id,
        roleCode: "proprietario",
        grantedByUserId: ownerId,
      });
      await grantScope({
        userId: ownerId,
        organizationId: orgDemo!.id,
        locationId: locGoiabeiras!.id,
        roleCode: "proprietario",
        grantedByUserId: ownerId,
      });

      const recepUserId = await createAccount(
        "Beatriz Almeida",
        "recepcao@escovato-demo.test",
      );
      await grantScope({
        userId: recepUserId,
        organizationId: orgDemo!.id,
        locationId: locMatriz!.id,
        roleCode: "recepcionista",
        grantedByUserId: ownerId,
      });

      const gestorUserId = await createAccount(
        "Rafael Monteiro",
        "gestor@escovato-demo.test",
      );
      await grantScope({
        userId: gestorUserId,
        organizationId: orgDemo!.id,
        locationId: locMatriz!.id,
        roleCode: "gestor",
        grantedByUserId: ownerId,
      });

      const profUserId = await createAccount(
        "Luciana Prado",
        "profissional@escovato-demo.test",
      );
      await grantScope({
        userId: profUserId,
        organizationId: orgDemo!.id,
        locationId: locMatriz!.id,
        roleCode: "profissional",
        grantedByUserId: ownerId,
      });

      // Perfil personalizável de exemplo para demonstração da 02B
      const [customProfile] = await tx
        .insert(schema.tenantAccessProfiles)
        .values({
          organizationId: orgDemo!.id,
          slug: "apoio-recepcao-consulta",
          name: "Apoio de Recepção (Consulta)",
          description:
            "Permite consultar agenda, serviços e fichas de clientes sem alterar cadastros.",
          scopeLevel: "location",
          status: "active",
          version: 1,
          createdByUserId: ownerId,
          updatedByUserId: ownerId,
        })
        .returning();

      await tx.insert(schema.tenantAccessProfilePermissions).values(
        [
          "operations:view",
          "profile:view_own",
          "clients:view",
          "services:view",
          "schedule:view",
        ].map((code) => ({
          organizationId: orgDemo!.id,
          profileId: customProfile!.id,
          permissionCode: code,
        })),
      );

      // Horário comercial das unidades (Seg–Dom 06:00–22:00)
      const unitHourRows: Array<{
        organizationId: string;
        locationId: string;
        weekday: number;
        startMinute: number;
        endMinute: number;
      }> = [];
      for (const locId of [locMatriz!.id, locGoiabeiras!.id]) {
        for (const weekday of [0, 1, 2, 3, 4, 5, 6]) {
          unitHourRows.push({
            organizationId: orgDemo!.id,
            locationId: locId,
            weekday,
            startMinute: 6 * 60,
            endMinute: 22 * 60,
          });
        }
      }
      await tx.insert(schema.locationOperatingHours).values(unitHourRows);

      // Equipe: 5 profissionais (4 sem login, 1 com login) + 1 recepcionista sem perfil profissional
      const profSpecs = [
        {
          key: "patricia",
          fullName: "Patrícia Mendes",
          displayName: "Patrícia",
          phoneRaw: "(65) 99000-0201",
          phoneE164: "+5565990000201",
          jobTitle: "Cabeleireira Sênior",
          specialty: "Escova, Corte e Finalização",
          colorToken: "terracotta" as const,
          userId: null as string | null,
          locationIds: [locMatriz!.id, locGoiabeiras!.id],
          shifts: [
            { startMinute: 7 * 60, endMinute: 12 * 60 },
            { startMinute: 13 * 60, endMinute: 20 * 60 },
          ],
        },
        {
          key: "renata",
          fullName: "Renata Azevedo",
          displayName: "Renata",
          phoneRaw: "(65) 99000-0202",
          phoneE164: "+5565990000202",
          jobTitle: "Colorista",
          specialty: "Coloração, Retoque e Tratamentos",
          colorToken: "plum" as const,
          userId: null as string | null,
          locationIds: [locMatriz!.id],
          shifts: [
            { startMinute: 9 * 60, endMinute: 12 * 60 + 30 },
            { startMinute: 13 * 60 + 30, endMinute: 21 * 60 },
          ],
        },
        {
          key: "camila",
          fullName: "Camila Borges",
          displayName: "Camila",
          phoneRaw: "(65) 99000-0203",
          phoneE164: "+5565990000203",
          jobTitle: "Cabeleireira",
          specialty: "Escova Lisa, Modelada e Hidratação",
          colorToken: "amber" as const,
          userId: null as string | null,
          locationIds: [locMatriz!.id],
          shifts: [
            { startMinute: 6 * 60, endMinute: 12 * 60 },
            { startMinute: 13 * 60, endMinute: 19 * 60 },
          ],
        },
        {
          key: "fernanda",
          fullName: "Fernanda Lima",
          displayName: "Fernanda",
          phoneRaw: "(65) 99000-0204",
          phoneE164: "+5565990000204",
          jobTitle: "Manicure e Pedicure",
          specialty: "Mãos, Pés e Esmaltação",
          colorToken: "sage" as const,
          userId: null as string | null,
          locationIds: [locMatriz!.id],
          shifts: [
            { startMinute: 8 * 60, endMinute: 12 * 60 },
            { startMinute: 13 * 60, endMinute: 20 * 60 },
          ],
        },
        {
          key: "luciana",
          fullName: "Luciana Prado",
          displayName: "Luciana",
          phoneRaw: "(65) 99000-0205",
          phoneE164: "+5565990000205",
          jobTitle: "Esteticista / Depiladora",
          specialty: "Depilação e Design de Sobrancelhas",
          colorToken: "slate" as const,
          userId: profUserId,
          locationIds: [locMatriz!.id],
          shifts: [
            { startMinute: 8 * 60, endMinute: 12 * 60 },
            { startMinute: 13 * 60, endMinute: 22 * 60 },
          ],
        },
      ];

      const profIdByKey = new Map<string, string>();
      for (const spec of profSpecs) {
        const [person] = await tx
          .insert(schema.persons)
          .values({
            organizationId: orgDemo!.id,
            userId: spec.userId,
            fullName: spec.fullName,
            fullNameNormalized: normalizeSearchText(spec.fullName),
            phoneRaw: spec.phoneRaw,
            phoneE164: spec.phoneE164,
            status: "active",
            version: 1,
          })
          .returning();

        const [staff] = await tx
          .insert(schema.staffMembers)
          .values({
            organizationId: orgDemo!.id,
            personId: person!.id,
            jobTitle: spec.jobTitle,
            status: "active",
            version: 1,
            createdByUserId: ownerId,
            updatedByUserId: ownerId,
          })
          .returning();

        await tx.insert(schema.staffLocationLinks).values(
          spec.locationIds.map((locId) => ({
            organizationId: orgDemo!.id,
            staffMemberId: staff!.id,
            locationId: locId,
            status: "active" as const,
          })),
        );

        const [prof] = await tx
          .insert(schema.professionalProfiles)
          .values({
            organizationId: orgDemo!.id,
            personId: person!.id,
            staffMemberId: staff!.id,
            displayName: spec.displayName,
            specialty: spec.specialty,
            colorToken: spec.colorToken,
            acceptsBookings: true,
            status: "active",
            version: 1,
            createdByUserId: ownerId,
            updatedByUserId: ownerId,
          })
          .returning();

        profIdByKey.set(spec.key, prof!.id);

        // Expediente semanal na Matriz (Seg–Sáb + plantão domingo manhã)
        const weeklyRows: Array<{
          organizationId: string;
          locationId: string;
          professionalProfileId: string;
          weekday: number;
          startMinute: number;
          endMinute: number;
        }> = [];
        for (const weekday of [1, 2, 3, 4, 5, 6]) {
          for (const sh of spec.shifts) {
            weeklyRows.push({
              organizationId: orgDemo!.id,
              locationId: locMatriz!.id,
              professionalProfileId: prof!.id,
              weekday,
              startMinute: sh.startMinute,
              endMinute: sh.endMinute,
            });
          }
        }
        weeklyRows.push({
          organizationId: orgDemo!.id,
          locationId: locMatriz!.id,
          professionalProfileId: prof!.id,
          weekday: 0,
          startMinute: 9 * 60,
          endMinute: 14 * 60,
        });
        await tx.insert(schema.professionalWeeklySchedules).values(weeklyRows);
      }

      // Recepcionista na equipe SEM perfil profissional (não entra na agenda)
      const [recepPerson] = await tx
        .insert(schema.persons)
        .values({
          organizationId: orgDemo!.id,
          userId: recepUserId,
          fullName: "Beatriz Almeida",
          fullNameNormalized: normalizeSearchText("Beatriz Almeida"),
          phoneRaw: "(65) 99000-0299",
          phoneE164: "+5565990000299",
          email: "recepcao@escovato-demo.test",
          status: "active",
          version: 1,
        })
        .returning();
      const [recepStaff] = await tx
        .insert(schema.staffMembers)
        .values({
          organizationId: orgDemo!.id,
          personId: recepPerson!.id,
          jobTitle: "Recepcionista",
          status: "active",
          version: 1,
          createdByUserId: ownerId,
          updatedByUserId: ownerId,
        })
        .returning();
      await tx.insert(schema.staffLocationLinks).values({
        organizationId: orgDemo!.id,
        staffMemberId: recepStaff!.id,
        locationId: locMatriz!.id,
        status: "active",
      });

      // Bloqueios pontuais em datas relativas
      await tx.insert(schema.professionalScheduleExceptions).values([
        {
          organizationId: orgDemo!.id,
          locationId: locMatriz!.id,
          professionalProfileId: profIdByKey.get("renata")!,
          exceptionDate: todayIso,
          kind: "block",
          startMinute: 15 * 60,
          endMinute: 16 * 60,
          reason: "Reunião de produtos e estoque",
          createdByUserId: ownerId,
        },
        {
          organizationId: orgDemo!.id,
          locationId: locMatriz!.id,
          professionalProfileId: profIdByKey.get("fernanda")!,
          exceptionDate: tomorrowIso,
          kind: "block",
          startMinute: 10 * 60,
          endMinute: 11 * 60,
          reason: "Manutenção de autoclave",
          createdByUserId: ownerId,
        },
      ]);

      // Categorias e 10 serviços fictícios com durações e preços de demonstração
      const categoryDefs = [
        { key: "cabelo", name: "Cabelo", sortOrder: 1 },
        { key: "coloracao", name: "Coloração e Tratamentos", sortOrder: 2 },
        { key: "maos_pes", name: "Mãos e Pés", sortOrder: 3 },
        { key: "depilacao", name: "Depilação e Sobrancelhas", sortOrder: 4 },
      ];
      const catIdByKey = new Map<string, string>();
      for (const c of categoryDefs) {
        const [inserted] = await tx
          .insert(schema.serviceCategories)
          .values({
            organizationId: orgDemo!.id,
            name: c.name,
            nameNormalized: normalizeSearchText(c.name),
            sortOrder: c.sortOrder,
            status: "active",
          })
          .returning();
        catIdByKey.set(c.key, inserted!.id);
      }

      const serviceDefs = [
        {
          key: "escova_lisa",
          name: "Escova lisa",
          cat: "cabelo",
          durationMinutes: 45,
          priceCents: 8500,
          profs: [
            { key: "patricia", customDuration: 40, customPrice: null },
            { key: "camila", customDuration: null, customPrice: null },
          ],
        },
        {
          key: "escova_modelada",
          name: "Escova modelada",
          cat: "cabelo",
          durationMinutes: 60,
          priceCents: 11000,
          profs: [
            { key: "patricia", customDuration: null, customPrice: null },
            { key: "camila", customDuration: null, customPrice: null },
          ],
        },
        {
          key: "corte_feminino",
          name: "Corte feminino",
          cat: "cabelo",
          durationMinutes: 60,
          priceCents: 13000,
          profs: [
            { key: "patricia", customDuration: null, customPrice: null },
            { key: "renata", customDuration: null, customPrice: null },
          ],
        },
        {
          key: "retoque_raiz",
          name: "Retoque de raiz",
          cat: "coloracao",
          durationMinutes: 90,
          priceCents: 19000,
          profs: [
            { key: "renata", customDuration: null, customPrice: null },
            { key: "camila", customDuration: 105, customPrice: null },
          ],
        },
        {
          key: "hidratacao",
          name: "Hidratação profunda",
          cat: "coloracao",
          durationMinutes: 45,
          priceCents: 9500,
          profs: [
            { key: "patricia", customDuration: null, customPrice: null },
            { key: "renata", customDuration: null, customPrice: null },
            { key: "camila", customDuration: null, customPrice: null },
          ],
        },
        {
          key: "manicure",
          name: "Manicure",
          cat: "maos_pes",
          durationMinutes: 45,
          priceCents: 4500,
          profs: [{ key: "fernanda", customDuration: null, customPrice: null }],
        },
        {
          key: "pedicure",
          name: "Pedicure",
          cat: "maos_pes",
          durationMinutes: 50,
          priceCents: 5500,
          profs: [{ key: "fernanda", customDuration: null, customPrice: null }],
        },
        {
          key: "pe_e_mao",
          name: "Pé e mão",
          cat: "maos_pes",
          durationMinutes: 90,
          priceCents: 9000,
          profs: [{ key: "fernanda", customDuration: null, customPrice: null }],
        },
        {
          key: "depilacao_meia_perna",
          name: "Depilação meia perna",
          cat: "depilacao",
          durationMinutes: 30,
          priceCents: 5500,
          profs: [{ key: "luciana", customDuration: null, customPrice: null }],
        },
        {
          key: "design_sobrancelhas",
          name: "Design de sobrancelhas",
          cat: "depilacao",
          durationMinutes: 30,
          priceCents: 5000,
          profs: [{ key: "luciana", customDuration: null, customPrice: null }],
        },
      ];

      const serviceByKey = new Map<
        string,
        { id: string; name: string; duration: number; price: number }
      >();

      for (const s of serviceDefs) {
        const [inserted] = await tx
          .insert(schema.services)
          .values({
            organizationId: orgDemo!.id,
            categoryId: catIdByKey.get(s.cat) ?? null,
            name: s.name,
            nameNormalized: normalizeSearchText(s.name),
            durationMinutes: s.durationMinutes,
            priceCents: s.priceCents,
            bookable: true,
            status: "active",
            version: 1,
            createdByUserId: ownerId,
            updatedByUserId: ownerId,
          })
          .returning();

        serviceByKey.set(s.key, {
          id: inserted!.id,
          name: s.name,
          duration: s.durationMinutes,
          price: s.priceCents,
        });

        await tx.insert(schema.professionalServices).values(
          s.profs.map((p) => ({
            organizationId: orgDemo!.id,
            locationId: locMatriz!.id,
            professionalProfileId: profIdByKey.get(p.key)!,
            serviceId: inserted!.id,
            customDurationMinutes: p.customDuration,
            customPriceCents: p.customPrice,
            status: "active" as const,
          })),
        );
      }

      // Produtos fictícios de venda ao cliente (catálogo mínimo 04A)
      const demoProducts = [
        {
          sku: "DEMO-SHAMP-300",
          name: "Shampoo Hidratante Brilho 300ml",
          description: "Produto fictício de venda na recepção para demonstração.",
          priceCents: 6800,
        },
        {
          sku: "DEMO-MASC-250",
          name: "Máscara Nutritiva Intensa 250g",
          description: "Produto fictício de venda na recepção para demonstração.",
          priceCents: 9200,
        },
        {
          sku: "DEMO-OLEO-60",
          name: "Óleo Reparador de Pontas 60ml",
          description: "Produto fictício de venda na recepção para demonstração.",
          priceCents: 5500,
        },
        {
          sku: "DEMO-TERM-200",
          name: "Protetor Térmico Leave-in 200ml",
          description: "Produto fictício de venda na recepção para demonstração.",
          priceCents: 4900,
        },
      ];
      await tx.insert(schema.products).values(
        demoProducts.map((p) => ({
          organizationId: orgDemo!.id,
          sku: p.sku,
          name: p.name,
          nameNormalized: normalizeSearchText(p.name),
          description: p.description,
          priceCents: p.priceCents,
          status: "active" as const,
          version: 1,
          createdByUserId: ownerId,
          updatedByUserId: ownerId,
        })),
      );

      // 20 clientes fictícios do Escovato Demo (.test + telefones fictícios exclusivos)
      const demoCustomerNames = [
        "Amanda Ribeiro",
        "Bianca Nogueira",
        "Carolina Teixeira",
        "Daniela Farias",
        "Eduarda Bastos",
        "Fabiana Rezende",
        "Gabriela Peixoto",
        "Helena Queiroz",
        "Isabela Cunha",
        "Juliana Silveira",
        "Karina Duarte",
        "Larissa Motta",
        "Mariana Ferraz",
        "Natália Siqueira",
        "Olívia Tavares",
        "Paula Nóbrega",
        "Raquel Valente",
        "Sabrina Lemos",
        "Tatiana Moreira",
        "Vanessa Barreto",
      ];

      const customerIds: string[] = [];
      for (let i = 0; i < demoCustomerNames.length; i++) {
        const fullName = demoCustomerNames[i]!;
        const suffix = String(101 + i).padStart(4, "0");
        const phoneRaw = `(65) 99000-${suffix}`;
        const phoneE164 = `+556599000${suffix}`;
        const emailSlug = normalizeSearchText(fullName).replace(/\s+/g, ".");
        const origins = ["instagram", "indicacao", "whatsapp", "google", "retorno"] as const;

        const [person] = await tx
          .insert(schema.persons)
          .values({
            organizationId: orgDemo!.id,
            userId: null,
            fullName,
            fullNameNormalized: normalizeSearchText(fullName),
            phoneRaw,
            phoneE164,
            email: i % 2 === 0 ? `${emailSlug}@escovato-demo.test` : null,
            status: "active",
            version: 1,
          })
          .returning();

        const [profile] = await tx
          .insert(schema.customerProfiles)
          .values({
            organizationId: orgDemo!.id,
            personId: person!.id,
            originLocationId: locMatriz!.id,
            acquisitionOrigin: origins[i % origins.length]!,
            notes:
              i === 0
                ? "Prefere escova lisa com protetor térmico leve."
                : i === 2
                  ? "Costuma agendar no período da manhã."
                  : null,
            status: "active",
            version: 1,
            createdByUserId: recepUserId,
            updatedByUserId: recepUserId,
          })
          .returning();

        customerIds.push(profile!.id);

        if (i < 6) {
          await tx.insert(schema.customerCommunicationConsents).values({
            organizationId: orgDemo!.id,
            customerProfileId: profile!.id,
            channel: "whatsapp",
            purpose: "transactional",
            status: "granted",
            collectionSource: "recepcao_balcao",
            recordedByUserId: recepUserId,
          });
        }
      }

      // Reservas de demonstração em datas relativas (ontem, hoje e amanhã)
      const demoBookings: Array<{
        customerIdx: number;
        profKey: string;
        svcKey: string;
        dateIso: string;
        startMinute: number;
        durationOverride?: number;
        status: "scheduled" | "confirmed" | "completed" | "no_show" | "cancelled";
        bookingSource?: "reception" | "professional" | "online";
        isSqueezeIn?: boolean;
        notes?: string;
        cancellationReason?: string;
      }> = [
        // Ontem (concluídas — clientes recorrentes que já frequentam o salão;
        // Eduarda Bastos, Gabriela Peixoto e Helena Queiroz ficam como clientes de 1ª vez hoje!)
        {
          customerIdx: 0,
          profKey: "patricia",
          svcKey: "escova_lisa",
          dateIso: yesterdayIso,
          startMinute: 9 * 60,
          durationOverride: 40,
          status: "completed",
          bookingSource: "reception",
        },
        {
          customerIdx: 1,
          profKey: "fernanda",
          svcKey: "pe_e_mao",
          dateIso: yesterdayIso,
          startMinute: 14 * 60,
          status: "completed",
          bookingSource: "reception",
        },
        {
          customerIdx: 2,
          profKey: "patricia",
          svcKey: "hidratacao",
          dateIso: yesterdayIso,
          startMinute: 11 * 60,
          status: "completed",
          bookingSource: "reception",
        },
        {
          customerIdx: 3,
          profKey: "renata",
          svcKey: "hidratacao",
          dateIso: yesterdayIso,
          startMinute: 10 * 60,
          status: "completed",
          bookingSource: "reception",
        },
        {
          customerIdx: 5,
          profKey: "fernanda",
          svcKey: "manicure",
          dateIso: yesterdayIso,
          startMinute: 10 * 60,
          status: "completed",
          bookingSource: "reception",
        },
        {
          customerIdx: 10,
          profKey: "camila",
          svcKey: "escova_lisa",
          dateIso: yesterdayIso,
          startMinute: 15 * 60,
          status: "completed",
          bookingSource: "reception",
        },
        // Hoje — cobre toda a legenda de cores + espaço livre para testar arrastar e redimensionar
        {
          customerIdx: 10,
          profKey: "patricia",
          svcKey: "escova_lisa",
          dateIso: todayIso,
          startMinute: 8 * 60,
          durationOverride: 40,
          status: "completed",
          bookingSource: "reception",
          notes: "Atendimento concluído pela manhã.",
        },
        {
          customerIdx: 0,
          profKey: "patricia",
          svcKey: "escova_lisa",
          dateIso: todayIso,
          startMinute: 9 * 60,
          durationOverride: 40,
          status: "confirmed",
          bookingSource: "reception",
          notes: "Cliente confirmou presença pela manhã.",
        },
        {
          customerIdx: 2,
          profKey: "patricia",
          svcKey: "corte_feminino",
          dateIso: todayIso,
          startMinute: 13 * 60 + 30,
          status: "scheduled",
          bookingSource: "reception",
          notes: "Livre abaixo para testar arrastar horário ou estender duração pela borda.",
        },
        {
          customerIdx: 12,
          profKey: "patricia",
          svcKey: "hidratacao",
          dateIso: todayIso,
          startMinute: 13 * 60 + 45,
          status: "scheduled",
          bookingSource: "reception",
          isSqueezeIn: true,
          notes: "Encaixe aprovado pela recepção (exibido lado a lado na coluna).",
        },
        {
          customerIdx: 3,
          profKey: "renata",
          svcKey: "retoque_raiz",
          dateIso: todayIso,
          startMinute: 9 * 60 + 30,
          status: "confirmed",
          bookingSource: "reception",
          notes: "Trazer referência da última coloração.",
        },
        {
          customerIdx: 4,
          profKey: "camila",
          svcKey: "escova_modelada",
          dateIso: todayIso,
          startMinute: 10 * 60,
          status: "scheduled",
          bookingSource: "professional",
          notes: "Lançado pela profissional Camila — confirmar detalhes na recepção.",
        },
        {
          customerIdx: 11,
          profKey: "camila",
          svcKey: "hidratacao",
          dateIso: todayIso,
          startMinute: 15 * 60,
          status: "cancelled",
          bookingSource: "reception",
          cancellationReason: "Cliente pediu para remarcar para a próxima semana.",
        },
        {
          customerIdx: 5,
          profKey: "fernanda",
          svcKey: "manicure",
          dateIso: todayIso,
          startMinute: 9 * 60,
          status: "no_show",
          bookingSource: "reception",
          notes: "Cliente não pôde comparecer no horário reservado.",
        },
        {
          customerIdx: 6,
          profKey: "fernanda",
          svcKey: "pe_e_mao",
          dateIso: todayIso,
          startMinute: 14 * 60,
          status: "scheduled",
          bookingSource: "reception",
        },
        {
          customerIdx: 7,
          profKey: "luciana",
          svcKey: "design_sobrancelhas",
          dateIso: todayIso,
          startMinute: 10 * 60 + 30,
          status: "confirmed",
          bookingSource: "professional",
          notes: "Agendamento inserido pela profissional Luciana.",
        },
        // Amanhã
        {
          customerIdx: 8,
          profKey: "patricia",
          svcKey: "escova_modelada",
          dateIso: tomorrowIso,
          startMinute: 10 * 60,
          status: "scheduled",
          bookingSource: "reception",
        },
        {
          customerIdx: 9,
          profKey: "luciana",
          svcKey: "depilacao_meia_perna",
          dateIso: tomorrowIso,
          startMinute: 14 * 60,
          status: "scheduled",
          bookingSource: "professional",
        },
      ];

      for (const b of demoBookings) {
        const svc = serviceByKey.get(b.svcKey)!;
        const duration = b.durationOverride ?? svc.duration;
        const startsAt = zonedDateMinuteToUtc(b.dateIso, b.startMinute, tz);
        const endsAt = new Date(startsAt.getTime() + duration * 60 * 1000);
        await tx.insert(schema.appointments).values({
          organizationId: orgDemo!.id,
          locationId: locMatriz!.id,
          customerProfileId: customerIds[b.customerIdx]!,
          professionalProfileId: profIdByKey.get(b.profKey)!,
          serviceId: svc.id,
          startsAt,
          endsAt,
          timezone: tz,
          serviceNameSnapshot: svc.name,
          durationMinutesSnapshot: duration,
          priceCentsSnapshot: svc.price,
          status: b.status,
          bookingSource: b.bookingSource ?? "reception",
          isSqueezeIn: b.isSqueezeIn ?? false,
          notes: b.notes ?? null,
          cancellationReason: b.cancellationReason ?? null,
          cancelledAt: b.status === "cancelled" ? now : null,
          cancelledByUserId: b.status === "cancelled" ? recepUserId : null,
          version: 1,
          createdByUserId: recepUserId,
          updatedByUserId: recepUserId,
        });
      }

      // ============================================================
      // 2) SEGUNDO SALÃO FICTÍCIO ISOLADO: Ateliê Brisa Demo
      // ============================================================
      const [orgBrisa] = await tx
        .insert(schema.organizations)
        .values({
          name: "Ateliê Brisa Demo",
          slug: "atelie-brisa-demo",
          status: "active",
        })
        .returning();

      const [locBrisaCentro] = await tx
        .insert(schema.locations)
        .values({
          organizationId: orgBrisa!.id,
          name: "Unidade Centro",
          slug: "centro",
          timezone: tz,
          status: "active",
        })
        .returning();

      const brisaRecepId = await createAccount(
        "Simone Cardoso",
        "recepcao@brisa-demo.test",
      );
      await grantScope({
        userId: brisaRecepId,
        organizationId: orgBrisa!.id,
        locationId: locBrisaCentro!.id,
        roleCode: "recepcionista",
        grantedByUserId: brisaRecepId,
      });

      const brisaClients = [
        "Vitória Alencar",
        "Lorena Macedo",
        "Priscila Dantas",
      ];
      for (let i = 0; i < brisaClients.length; i++) {
        const name = brisaClients[i]!;
        const suffix = String(801 + i).padStart(4, "0");
        const [p] = await tx
          .insert(schema.persons)
          .values({
            organizationId: orgBrisa!.id,
            fullName: name,
            fullNameNormalized: normalizeSearchText(name),
            phoneRaw: `(65) 99000-${suffix}`,
            phoneE164: `+556599000${suffix}`,
            status: "active",
            version: 1,
          })
          .returning();
        await tx.insert(schema.customerProfiles).values({
          organizationId: orgBrisa!.id,
          personId: p!.id,
          originLocationId: locBrisaCentro!.id,
          status: "active",
          version: 1,
          createdByUserId: brisaRecepId,
          updatedByUserId: brisaRecepId,
        });
      }

      await tx.insert(schema.auditEvents).values({
        organizationId: orgDemo!.id,
        locationId: locMatriz!.id,
        actorUserId: ownerId,
        action: "bootstrap.completed",
        targetType: "organization",
        targetId: orgDemo!.id,
        outcome: "succeeded",
        metadata: {
          mode: "escovato_demo_local_seed",
          customersCount: demoCustomerNames.length,
          professionalsCount: profSpecs.length,
          servicesCount: serviceDefs.length,
        },
      });
    });

    const [orgRow] = await db
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, "escovato-demo"))
      .limit(1);
    if (orgRow) {
      await ensureDemoPaymentMethods(db, orgRow.id, todayIso);
      await ensureDemoFinanceSetup(db, orgRow.id, todayIso);
      await ensureDemoCommissionsSetup(db, orgRow.id, todayIso);
      await ensureDemoInventorySetup(db, orgRow.id);
      await ensureDemoFiscalSetup(db, orgRow.id);
      await ensureDemoDashboardShowcase(db, orgRow.id, todayIso, tz);
    }

    console.log(
      "Seed Escovato Demo aplicado com sucesso em banco local isolado (20 clientes, 5 profissionais, 10 serviços, produtos, meios de pagamento, bloqueios, reservas e segundo tenant Ateliê Brisa Demo).",
    );
  } finally {
    await pool.end();
  }
}

async function ensureDemoPaymentMethods(
  db: ReturnType<typeof drizzle<typeof schema>>,
  organizationId: string,
  todayIso: string,
) {
  const locs = await db
    .select({ id: schema.locations.id })
    .from(schema.locations)
    .where(eq(schema.locations.organizationId, organizationId));

  for (const loc of locs) {
    const existingMethods = await db
      .select({ id: schema.paymentMethods.id })
      .from(schema.paymentMethods)
      .where(eq(schema.paymentMethods.locationId, loc.id))
      .limit(1);
    if (existingMethods.length > 0) continue;

    await db.transaction(async (tx) => {
      await tx.insert(schema.paymentMethods).values([
        {
          organizationId,
          locationId: loc.id,
          name: "Dinheiro",
          methodType: "cash",
          destinationLabel: "Caixa físico da recepção",
          requiresOpenCashSession: true,
          acceptsCardBrand: false,
          allowedBrands: [],
          maxInstallments: 1,
          defaultSettlementDays: 0,
          defaultFeeBps: 0,
          sortOrder: 1,
          effectiveFrom: todayIso,
        },
        {
          organizationId,
          locationId: loc.id,
          name: "PIX",
          methodType: "pix",
          destinationLabel: "Conta bancária PIX",
          requiresOpenCashSession: false,
          acceptsCardBrand: false,
          allowedBrands: [],
          maxInstallments: 1,
          defaultSettlementDays: 0,
          defaultFeeBps: 0,
          sortOrder: 2,
          effectiveFrom: todayIso,
        },
        {
          organizationId,
          locationId: loc.id,
          name: "Cartão de Débito",
          methodType: "debit_card",
          destinationLabel: "Carteira adquirente (Débito/Crédito)",
          requiresOpenCashSession: false,
          acceptsCardBrand: true,
          allowedBrands: ["Visa", "Mastercard", "Elo"],
          maxInstallments: 1,
          defaultSettlementDays: 1,
          defaultFeeBps: 149,
          sortOrder: 3,
          effectiveFrom: todayIso,
        },
        {
          organizationId,
          locationId: loc.id,
          name: "Transferência Bancária",
          methodType: "bank_transfer",
          destinationLabel: "Conta bancária principal",
          requiresOpenCashSession: false,
          acceptsCardBrand: false,
          allowedBrands: [],
          maxInstallments: 1,
          defaultSettlementDays: 0,
          defaultFeeBps: 0,
          sortOrder: 5,
          effectiveFrom: todayIso,
        },
        {
          organizationId,
          locationId: loc.id,
          name: "Pagamento a Prazo",
          methodType: "credit_receivable",
          destinationLabel: "Carteira de contas a receber",
          requiresOpenCashSession: false,
          acceptsCardBrand: false,
          allowedBrands: [],
          maxInstallments: 3,
          defaultSettlementDays: 30,
          defaultFeeBps: 0,
          sortOrder: 6,
          effectiveFrom: todayIso,
        },
      ]);

      const [creditMethod] = await tx
        .insert(schema.paymentMethods)
        .values({
          organizationId,
          locationId: loc.id,
          name: "Cartão de Crédito",
          methodType: "credit_card",
          destinationLabel: "Carteira adquirente (Débito/Crédito)",
          requiresOpenCashSession: false,
          acceptsCardBrand: true,
          allowedBrands: ["Visa", "Mastercard", "Elo", "Amex"],
          maxInstallments: 6,
          defaultSettlementDays: 30,
          defaultFeeBps: 319,
          sortOrder: 4,
          effectiveFrom: todayIso,
        })
        .returning();

      await tx.insert(schema.paymentMethodRules).values([
        {
          organizationId,
          locationId: loc.id,
          paymentMethodId: creditMethod!.id,
          cardBrand: null,
          minInstallments: 1,
          maxInstallments: 1,
          feeBps: 299,
          settlementDays: 30,
          effectiveFrom: todayIso,
        },
        {
          organizationId,
          locationId: loc.id,
          paymentMethodId: creditMethod!.id,
          cardBrand: null,
          minInstallments: 2,
          maxInstallments: 3,
          feeBps: 449,
          settlementDays: 30,
          effectiveFrom: todayIso,
        },
        {
          organizationId,
          locationId: loc.id,
          paymentMethodId: creditMethod!.id,
          cardBrand: null,
          minInstallments: 4,
          maxInstallments: 6,
          feeBps: 599,
          settlementDays: 30,
          effectiveFrom: todayIso,
        },
      ]);
    });
  }
}

async function ensureDemoFinanceSetup(
  db: ReturnType<typeof drizzle<typeof schema>>,
  organizationId: string,
  todayIso: string,
) {
  const existingCats = await db
    .select({ id: schema.expenseCategories.id })
    .from(schema.expenseCategories)
    .where(eq(schema.expenseCategories.organizationId, organizationId))
    .limit(1);

  if (existingCats.length === 0) {
    await db.insert(schema.expenseCategories).values([
      {
        organizationId,
        name: "Produtos e insumos",
        nameNormalized: normalizeSearchText("Produtos e insumos"),
        kind: "expense",
      },
      {
        organizationId,
        name: "Energia e água",
        nameNormalized: normalizeSearchText("Energia e água"),
        kind: "expense",
      },
      {
        organizationId,
        name: "Aluguel e condomínio",
        nameNormalized: normalizeSearchText("Aluguel e condomínio"),
        kind: "expense",
      },
      {
        organizationId,
        name: "Sangria para cofre",
        nameNormalized: normalizeSearchText("Sangria para cofre"),
        kind: "withdrawal",
      },
      {
        organizationId,
        name: "Suprimento de troco",
        nameNormalized: normalizeSearchText("Suprimento de troco"),
        kind: "supply",
      },
    ]);
  }

  const locs = await db
    .select({ id: schema.locations.id, slug: schema.locations.slug })
    .from(schema.locations)
    .where(eq(schema.locations.organizationId, organizationId));

  for (const loc of locs) {
    const existingAccs = await db
      .select()
      .from(schema.financialAccounts)
      .where(eq(schema.financialAccounts.locationId, loc.id));

    let cashAccId = existingAccs.find((a) => a.accountType === "cash_register")?.id;
    let bankAccId = existingAccs.find((a) => a.accountType === "bank_account")?.id;
    let acqAccId = existingAccs.find((a) => a.accountType === "acquirer_wallet")?.id;

    if (existingAccs.length === 0) {
      await db.transaction(async (tx) => {
        const [cashAcc] = await tx
          .insert(schema.financialAccounts)
          .values({
            organizationId,
            locationId: loc.id,
            name: "Caixa físico da recepção",
            accountType: "cash_register",
            isDefaultCash: true,
            description: "Gaveta de dinheiro da recepção (demo).",
          })
          .returning();
        const [bankAcc] = await tx
          .insert(schema.financialAccounts)
          .values({
            organizationId,
            locationId: loc.id,
            name: "Conta bancária PIX (Demo)",
            accountType: "bank_account",
            description: "Conta de destino PIX e transferências (sem credenciais reais).",
          })
          .returning();
        const [acqAcc] = await tx
          .insert(schema.financialAccounts)
          .values({
            organizationId,
            locationId: loc.id,
            name: "Carteira adquirente (Demo)",
            accountType: "acquirer_wallet",
            description: "Recebíveis de cartões de débito e crédito (demo).",
          })
          .returning();

        cashAccId = cashAcc!.id;
        bankAccId = bankAcc!.id;
        acqAccId = acqAcc!.id;

        // Saldo inicial ilustrativo na conta bancária demo
        await tx.insert(schema.ledgerEntries).values({
          organizationId,
          locationId: loc.id,
          financialAccountId: bankAcc!.id,
          entryType: "opening_balance",
          direction: "in",
          amountCents: 250000,
          signedAmountCents: 250000,
          affectsRevenue: false,
          description: "Saldo inicial de demonstração (conta bancária)",
        });
      });
    }

    // Vincula payment_methods às contas correspondentes desta unidade
    const methods = await db
      .select()
      .from(schema.paymentMethods)
      .where(eq(schema.paymentMethods.locationId, loc.id));
    for (const m of methods) {
      if (m.destinationAccountId) continue;
      const targetAcc =
        m.methodType === "cash"
          ? cashAccId
          : m.methodType === "debit_card" || m.methodType === "credit_card"
            ? acqAccId
            : bankAccId;
      if (targetAcc) {
        await db
          .update(schema.paymentMethods)
          .set({ destinationAccountId: targetAcc })
          .where(eq(schema.paymentMethods.id, m.id));
      }
    }

    // Na Matriz, garante 1 título a pagar fictício para demonstração gerencial
    if (loc.slug === "matriz") {
      const existingPayables = await db
        .select({ id: schema.payables.id })
        .from(schema.payables)
        .where(eq(schema.payables.locationId, loc.id))
        .limit(1);
      if (existingPayables.length === 0) {
        const [insumoCat] = await db
          .select({ id: schema.expenseCategories.id })
          .from(schema.expenseCategories)
          .where(
            and(
              eq(schema.expenseCategories.organizationId, organizationId),
              eq(schema.expenseCategories.name, "Insumos e produtos"),
            ),
          )
          .limit(1);
        await db.insert(schema.payables).values({
          organizationId,
          locationId: loc.id,
          expenseCategoryId: insumoCat?.id ?? null,
          payeeName: "Distribuidora Cosméticos Demo Ltda",
          description: "Reposição mensal de insumos de lavatório (fictício)",
          dueDate: addDaysToIsoDate(todayIso, 5),
          amountCents: 42000,
          status: "open",
        });
      }
    }
  }
}

async function ensureDemoCommissionsSetup(
  db: ReturnType<typeof drizzle<typeof schema>>,
  organizationId: string,
  todayIso: string,
) {
  const effectiveFrom = addDaysToIsoDate(todayIso, -30);

  // 1) Política configurável explícita para o demo (base líquida, reconhecimento no fechamento)
  await db
    .insert(schema.organizationCommissionSettings)
    .values({
      organizationId,
      calculationBase: "net_service",
      recognitionPolicy: "on_close",
      version: 1,
    })
    .onConflictDoNothing();

  // 2) Regras padrão por serviço (04D) — idempotente: só cria se ainda não houver nenhuma regra service_default
  const existingServiceRules = await db
    .select({ id: schema.commissionRules.id })
    .from(schema.commissionRules)
    .where(
      and(
        eq(schema.commissionRules.organizationId, organizationId),
        eq(schema.commissionRules.scopeType, "service_default"),
      ),
    )
    .limit(1);

  if (existingServiceRules.length === 0) {
    const orgServices = await db
      .select({
        id: schema.services.id,
        nameNormalized: schema.services.nameNormalized,
      })
      .from(schema.services)
      .where(eq(schema.services.organizationId, organizationId));

    const svcByNorm = new Map(orgServices.map((s) => [s.nameNormalized, s.id]));

    const demoDefaults: Array<{
      nameNorm: string;
      ruleKind: "percentage" | "fixed";
      rateBps?: number;
      fixedCents?: number;
      notes: string;
    }> = [
      {
        nameNorm: "corte feminino",
        ruleKind: "percentage",
        rateBps: 4000,
        notes: "Padrão demonstrativo 40% sobre base líquida.",
      },
      {
        nameNorm: "escova lisa",
        ruleKind: "percentage",
        rateBps: 3500,
        notes: "Padrão demonstrativo 35%.",
      },
      {
        nameNorm: "escova modelada",
        ruleKind: "percentage",
        rateBps: 3500,
        notes: "Padrão demonstrativo 35%.",
      },
      {
        nameNorm: "retoque de raiz",
        ruleKind: "percentage",
        rateBps: 3500,
        notes: "Padrão demonstrativo 35%.",
      },
      {
        nameNorm: "hidratacao profunda",
        ruleKind: "percentage",
        rateBps: 3000,
        notes: "Padrão demonstrativo 30%.",
      },
      {
        nameNorm: "manicure",
        ruleKind: "percentage",
        rateBps: 4500,
        notes: "Padrão demonstrativo 45%.",
      },
      {
        nameNorm: "pedicure",
        ruleKind: "percentage",
        rateBps: 4500,
        notes: "Padrão demonstrativo 45%.",
      },
      {
        nameNorm: "pe e mao",
        ruleKind: "percentage",
        rateBps: 4500,
        notes: "Padrão demonstrativo 45%.",
      },
      {
        nameNorm: "design de sobrancelhas",
        ruleKind: "fixed",
        fixedCents: 2000,
        notes: "Exemplo demonstrativo de valor fixo (R$ 20,00 por atendimento).",
      },
    ];

    for (const def of demoDefaults) {
      const serviceId = svcByNorm.get(def.nameNorm);
      if (!serviceId) continue;
      await db.insert(schema.commissionRules).values({
        organizationId,
        scopeType: "service_default",
        locationId: null,
        serviceId,
        professionalProfileId: null,
        ruleKind: def.ruleKind,
        rateBps: def.ruleKind === "percentage" ? (def.rateBps ?? 0) : null,
        fixedCents: def.ruleKind === "fixed" ? (def.fixedCents ?? 0) : null,
        effectiveFrom,
        effectiveUntil: null,
        status: "active",
        notes: def.notes,
        version: 1,
      });
    }
  }

  // 2B) Regras segmentadas demonstrativas (Plano 04E — precedência sem somar):
  // - Patrícia + Corte feminino = 50% (enquanto Renata herda padrão 40% do Corte feminino)
  // - Luciana = 35% padrão geral (usado apenas onde falta regra do serviço, ex.: Depilação meia perna)
  // - Unidade Goiabeiras + Escova lisa = 38% (isolamento por unidade vs 35% na Matriz)
  const existingOverride = await db
    .select({ id: schema.commissionRules.id })
    .from(schema.commissionRules)
    .where(
      and(
        eq(schema.commissionRules.organizationId, organizationId),
        eq(schema.commissionRules.scopeType, "professional_service"),
      ),
    )
    .limit(1);

  if (existingOverride.length === 0) {
    const orgServices = await db
      .select({
        id: schema.services.id,
        nameNormalized: schema.services.nameNormalized,
      })
      .from(schema.services)
      .where(eq(schema.services.organizationId, organizationId));
    const svcByNorm = new Map(orgServices.map((s) => [s.nameNormalized, s.id]));

    const orgProfs = await db
      .select({
        id: schema.professionalProfiles.id,
        displayName: schema.professionalProfiles.displayName,
      })
      .from(schema.professionalProfiles)
      .where(eq(schema.professionalProfiles.organizationId, organizationId));
    const profByNorm = new Map(
      orgProfs.map((p) => [normalizeSearchText(p.displayName), p.id]),
    );

    const orgLocs = await db
      .select({ id: schema.locations.id, slug: schema.locations.slug })
      .from(schema.locations)
      .where(eq(schema.locations.organizationId, organizationId));
    const locGoiabeiras = orgLocs.find((l) => l.slug === "goiabeiras");

    const patriciaId = profByNorm.get("patricia");
    const lucianaId = profByNorm.get("luciana");
    const corteId = svcByNorm.get("corte feminino");
    const escovaLisaId = svcByNorm.get("escova lisa");

    if (patriciaId && corteId) {
      await db.insert(schema.commissionRules).values({
        organizationId,
        scopeType: "professional_service",
        locationId: null,
        serviceId: corteId,
        professionalProfileId: patriciaId,
        ruleKind: "percentage",
        rateBps: 5000,
        fixedCents: null,
        effectiveFrom,
        effectiveUntil: null,
        status: "active",
        notes:
          "Exceção demonstrativa 04E: 50% no Corte feminino para Patrícia (substitui padrão 40%, sem somar).",
        version: 1,
      });
    }

    if (lucianaId) {
      const existingProfDef = await db
        .select({ id: schema.commissionRules.id })
        .from(schema.commissionRules)
        .where(
          and(
            eq(schema.commissionRules.organizationId, organizationId),
            eq(schema.commissionRules.scopeType, "professional_default"),
            eq(schema.commissionRules.professionalProfileId, lucianaId),
          ),
        )
        .limit(1);
      if (existingProfDef.length === 0) {
        await db.insert(schema.commissionRules).values({
          organizationId,
          scopeType: "professional_default",
          locationId: null,
          serviceId: null,
          professionalProfileId: lucianaId,
          ruleKind: "percentage",
          rateBps: 3500,
          fixedCents: null,
          effectiveFrom,
          effectiveUntil: null,
          status: "active",
          notes:
            "Padrão geral demonstrativo 04E: 35% apenas quando o serviço não possui regra própria.",
          version: 1,
        });
      }
    }

    if (locGoiabeiras && escovaLisaId) {
      const existingUnitRule = await db
        .select({ id: schema.commissionRules.id })
        .from(schema.commissionRules)
        .where(
          and(
            eq(schema.commissionRules.organizationId, organizationId),
            eq(schema.commissionRules.scopeType, "service_default"),
            eq(schema.commissionRules.locationId, locGoiabeiras.id),
            eq(schema.commissionRules.serviceId, escovaLisaId),
          ),
        )
        .limit(1);
      if (existingUnitRule.length === 0) {
        await db.insert(schema.commissionRules).values({
          organizationId,
          scopeType: "service_default",
          locationId: locGoiabeiras.id,
          serviceId: escovaLisaId,
          professionalProfileId: null,
          ruleKind: "percentage",
          rateBps: 3800,
          fixedCents: null,
          effectiveFrom,
          effectiveUntil: null,
          status: "active",
          notes:
            "Regra exclusiva da Unidade Goiabeiras (38% vs 35% na Matriz) para demonstrar isolamento entre unidades.",
          version: 1,
        });
      }
    }
  }

  // 3) Perfil personalizado opcional que concede APENAS `commissions:view_own` para a conta demo profissional (Luciana Prado)
  let [ownCommProfile] = await db
    .select({ id: schema.tenantAccessProfiles.id })
    .from(schema.tenantAccessProfiles)
    .where(
      and(
        eq(schema.tenantAccessProfiles.organizationId, organizationId),
        eq(schema.tenantAccessProfiles.slug, "profissional-comissao-propria"),
      ),
    )
    .limit(1);

  if (!ownCommProfile) {
    const [inserted] = await db
      .insert(schema.tenantAccessProfiles)
      .values({
        organizationId,
        slug: "profissional-comissao-propria",
        name: "Profissional com comissão própria",
        description:
          "Perfil demonstrativo que autoriza a profissional a consultar exclusivamente a própria comissão e gorjetas.",
        scopeLevel: "location",
        status: "active",
        version: 1,
      })
      .returning({ id: schema.tenantAccessProfiles.id });
    ownCommProfile = inserted!;

    await db
      .insert(schema.tenantAccessProfilePermissions)
      .values({
        organizationId,
        profileId: ownCommProfile.id,
        permissionCode: "commissions:view_own",
      })
      .onConflictDoNothing();
  }

  const [profUser] = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, "profissional@escovato-demo.test"))
    .limit(1);
  if (profUser) {
    const profMemberships = await db
      .select({
        id: schema.memberships.id,
        locationId: schema.memberships.locationId,
      })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.organizationId, organizationId),
          eq(schema.memberships.userId, profUser.id),
          eq(schema.memberships.scopeType, "location"),
        ),
      );
    for (const m of profMemberships) {
      if (!m.locationId) continue;
      const existingAssign = await db
        .select({ id: schema.membershipAccessProfiles.id })
        .from(schema.membershipAccessProfiles)
        .where(
          and(
            eq(schema.membershipAccessProfiles.organizationId, organizationId),
            eq(schema.membershipAccessProfiles.membershipId, m.id),
            eq(schema.membershipAccessProfiles.profileId, ownCommProfile.id),
          ),
        )
        .limit(1);
      if (existingAssign.length === 0) {
        await db.insert(schema.membershipAccessProfiles).values({
          organizationId,
          locationId: m.locationId,
          membershipId: m.id,
          profileId: ownCommProfile.id,
          status: "active",
        });
      }
    }
  }
}

async function ensureDemoInventorySetup(
  db: ReturnType<typeof drizzle<typeof schema>>,
  organizationId: string,
) {
  const orgLocations = await db
    .select({ id: schema.locations.id, slug: schema.locations.slug })
    .from(schema.locations)
    .where(eq(schema.locations.organizationId, organizationId));

  const locMatriz = orgLocations.find((l) => l.slug === "matriz");
  const locGoiabeiras = orgLocations.find((l) => l.slug === "goiabeiras");
  if (!locMatriz) return;

  const [ownerUser] = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, "proprietaria@escovato-demo.test"))
    .limit(1);
  const actorId = ownerUser?.id ?? null;

  const catNames = [
    { key: "home_care", name: "Home Care e Revenda", sortOrder: 1 },
    { key: "lavatorio", name: "Lavatório e Tratamentos", sortOrder: 2 },
    { key: "coloracao", name: "Coloração Profissional", sortOrder: 3 },
  ];
  const catIdByKey = new Map<string, string>();
  for (const c of catNames) {
    const norm = normalizeSearchText(c.name);
    let [row] = await db
      .select({ id: schema.productCategories.id })
      .from(schema.productCategories)
      .where(
        and(
          eq(schema.productCategories.organizationId, organizationId),
          eq(schema.productCategories.nameNormalized, norm),
        ),
      )
      .limit(1);
    if (!row) {
      const [inserted] = await db
        .insert(schema.productCategories)
        .values({
          organizationId,
          name: c.name,
          nameNormalized: norm,
          sortOrder: c.sortOrder,
          status: "active",
        })
        .returning({ id: schema.productCategories.id });
      row = inserted!;
    }
    catIdByKey.set(c.key, row.id);
  }

  const ensureOpeningStock = async (params: {
    locationId: string;
    productId: string;
    qtyMilli: number;
    minQtyMilli: number;
    unitCostCents: number;
    stockUnit: string;
    productName: string;
  }) => {
    const [existingStock] = await db
      .select({ id: schema.productLocationStocks.id })
      .from(schema.productLocationStocks)
      .where(
        and(
          eq(schema.productLocationStocks.organizationId, organizationId),
          eq(schema.productLocationStocks.locationId, params.locationId),
          eq(schema.productLocationStocks.productId, params.productId),
        ),
      )
      .limit(1);
    if (existingStock) return;

    const now = new Date();
    const totalCostCents = Number(
      (BigInt(params.qtyMilli) * BigInt(params.unitCostCents) + BigInt(500)) /
        BigInt(1000),
    );
    await db.insert(schema.productLocationStocks).values({
      organizationId,
      locationId: params.locationId,
      productId: params.productId,
      availableQtyMilli: params.qtyMilli,
      minimumQtyMilli: params.minQtyMilli,
      weightedAvgCostCents: params.unitCostCents,
      lastMovementAt: now,
      version: 1,
    });
    if (params.qtyMilli > 0) {
      await db.insert(schema.stockMovements).values({
        organizationId,
        locationId: params.locationId,
        productId: params.productId,
        movementType: "opening_balance",
        direction: "in",
        quantityMilli: params.qtyMilli,
        signedQuantityMilli: params.qtyMilli,
        balanceAfterMilli: params.qtyMilli,
        enteredUnit: params.stockUnit,
        enteredQtyMilli: params.qtyMilli,
        unitCostCents: params.unitCostCents,
        totalCostCents,
        weightedAvgCostAfterCents: params.unitCostCents,
        sourceType: "manual",
        reason: `Saldo inicial demonstrativo — ${params.productName}`,
        occurredAt: now,
        recordedByUserId: actorId,
      });
    }
  };

  const resaleEnrichments = [
    {
      sku: "DEMO-SHAMP-300",
      barcode: "7890000100011",
      brand: "Escovato Care Demo",
      categoryKey: "home_care",
      referenceCostCents: 3100,
      matrizQtyMilli: 12000,
      goiabeirasQtyMilli: 6000,
      minQtyMilli: 4000,
    },
    {
      sku: "DEMO-MASC-250",
      barcode: "7890000100028",
      brand: "Escovato Care Demo",
      categoryKey: "home_care",
      referenceCostCents: 4200,
      matrizQtyMilli: 8000,
      goiabeirasQtyMilli: 4000,
      minQtyMilli: 3000,
    },
    {
      sku: "DEMO-OLEO-60",
      barcode: "7890000100035",
      brand: "Escovato Care Demo",
      categoryKey: "home_care",
      referenceCostCents: 2400,
      matrizQtyMilli: 3000,
      goiabeirasQtyMilli: 5000,
      minQtyMilli: 4000,
    },
    {
      sku: "DEMO-TERM-200",
      barcode: "7890000100042",
      brand: "Escovato Care Demo",
      categoryKey: "home_care",
      referenceCostCents: 2100,
      matrizQtyMilli: 10000,
      goiabeirasQtyMilli: 5000,
      minQtyMilli: 3000,
    },
  ];

  for (const item of resaleEnrichments) {
    const [prod] = await db
      .select()
      .from(schema.products)
      .where(
        and(
          eq(schema.products.organizationId, organizationId),
          eq(schema.products.sku, item.sku),
        ),
      )
      .limit(1);
    if (!prod) continue;

    await db
      .update(schema.products)
      .set({
        categoryId: catIdByKey.get(item.categoryKey) ?? null,
        barcode: item.barcode,
        brand: item.brand,
        purpose: "resale",
        referenceCostCents: item.referenceCostCents,
      })
      .where(eq(schema.products.id, prod.id));

    await ensureOpeningStock({
      locationId: locMatriz.id,
      productId: prod.id,
      qtyMilli: item.matrizQtyMilli,
      minQtyMilli: item.minQtyMilli,
      unitCostCents: item.referenceCostCents,
      stockUnit: prod.stockUnit,
      productName: prod.name,
    });
    if (locGoiabeiras) {
      await ensureOpeningStock({
        locationId: locGoiabeiras.id,
        productId: prod.id,
        qtyMilli: item.goiabeirasQtyMilli,
        minQtyMilli: item.minQtyMilli,
        unitCostCents: item.referenceCostCents,
        stockUnit: prod.stockUnit,
        productName: prod.name,
      });
    }
  }

  const consumableDefs = [
    {
      sku: "DEMO-COL-70",
      barcode: "7890000200018",
      brand: "ColorPro Demo",
      name: "Coloração Louro Médio 7.0 (Tubo 60g)",
      description: "Tubo de 60g para uso interno em coloração e retoque de raiz.",
      categoryKey: "coloracao",
      purpose: "internal_consumption" as const,
      stockUnit: "un" as const,
      consumptionUnit: "g" as const,
      conversionFactorMilli: 60_000,
      referenceCostCents: 2800,
      priceCents: 0,
      matrizQtyMilli: 15_000,
      goiabeirasQtyMilli: 6_000,
      minQtyMilli: 5_000,
      tracksExpiration: true,
      expirationNotes: "Conferir validade dos tubos no fechamento mensal.",
    },
    {
      sku: "DEMO-OX-20V",
      barcode: "7890000200025",
      brand: "ColorPro Demo",
      name: "Água Oxigenada 20 Vol (Frasco 1000ml)",
      description: "Frasco de 1000ml consumido em ml durante serviços químicos.",
      categoryKey: "coloracao",
      purpose: "internal_consumption" as const,
      stockUnit: "fr" as const,
      consumptionUnit: "ml" as const,
      conversionFactorMilli: 1_000_000,
      referenceCostCents: 3500,
      priceCents: 0,
      matrizQtyMilli: 6_000,
      goiabeirasQtyMilli: 3_000,
      minQtyMilli: 2_000,
      tracksExpiration: true,
      expirationNotes: "Manter protegido de calor e luz solar.",
    },
    {
      sku: "DEMO-LAV-1L",
      barcode: "7890000200032",
      brand: "Escovato Pro Demo",
      name: "Shampoo Lavatório Nutrição 1L",
      description: "Pode ser utilizado no lavatório (ml) ou revendido em frasco fechado.",
      categoryKey: "lavatorio",
      purpose: "both" as const,
      stockUnit: "l" as const,
      consumptionUnit: "ml" as const,
      conversionFactorMilli: 1_000_000,
      referenceCostCents: 6400,
      priceCents: 13500,
      matrizQtyMilli: 5_000,
      goiabeirasQtyMilli: 2_000,
      minQtyMilli: 2_000,
      tracksExpiration: false,
      expirationNotes: null,
    },
  ];

  const prodIdBySku = new Map<string, string>();
  for (const c of consumableDefs) {
    let [prod] = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.organizationId, organizationId),
          eq(schema.products.sku, c.sku),
        ),
      )
      .limit(1);

    if (!prod) {
      const [inserted] = await db
        .insert(schema.products)
        .values({
          organizationId,
          categoryId: catIdByKey.get(c.categoryKey) ?? null,
          sku: c.sku,
          barcode: c.barcode,
          brand: c.brand,
          name: c.name,
          nameNormalized: normalizeSearchText(c.name),
          description: c.description,
          purpose: c.purpose,
          stockUnit: c.stockUnit,
          consumptionUnit: c.consumptionUnit,
          conversionFactorMilli: c.conversionFactorMilli,
          referenceCostCents: c.referenceCostCents,
          priceCents: c.priceCents,
          tracksExpiration: c.tracksExpiration,
          expirationNotes: c.expirationNotes,
          status: "active",
          version: 1,
          createdByUserId: actorId,
          updatedByUserId: actorId,
        })
        .returning({ id: schema.products.id });
      prod = inserted!;
    }
    prodIdBySku.set(c.sku, prod.id);

    await ensureOpeningStock({
      locationId: locMatriz.id,
      productId: prod.id,
      qtyMilli: c.matrizQtyMilli,
      minQtyMilli: c.minQtyMilli,
      unitCostCents: c.referenceCostCents,
      stockUnit: c.stockUnit,
      productName: c.name,
    });
    if (locGoiabeiras) {
      await ensureOpeningStock({
        locationId: locGoiabeiras.id,
        productId: prod.id,
        qtyMilli: c.goiabeirasQtyMilli,
        minQtyMilli: c.minQtyMilli,
        unitCostCents: c.referenceCostCents,
        stockUnit: c.stockUnit,
        productName: c.name,
      });
    }
  }

  const [retoqueSvc] = await db
    .select({ id: schema.services.id })
    .from(schema.services)
    .where(
      and(
        eq(schema.services.organizationId, organizationId),
        eq(schema.services.nameNormalized, normalizeSearchText("Retoque de raiz")),
      ),
    )
    .limit(1);

  if (retoqueSvc) {
    const colId = prodIdBySku.get("DEMO-COL-70");
    const oxId = prodIdBySku.get("DEMO-OX-20V");
    if (colId) {
      await db
        .insert(schema.serviceMaterialTemplates)
        .values({
          organizationId,
          serviceId: retoqueSvc.id,
          productId: colId,
          suggestedQtyMilli: 30_000,
          notes: "Sugestão média de meio tubo para retoque padrão.",
        })
        .onConflictDoNothing();
    }
    if (oxId) {
      await db
        .insert(schema.serviceMaterialTemplates)
        .values({
          organizationId,
          serviceId: retoqueSvc.id,
          productId: oxId,
          suggestedQtyMilli: 45_000,
          notes: "Sugestão padrão proporção 1:1,5.",
        })
        .onConflictDoNothing();
    }
  }
}

/**
 * Configura emissor fiscal fictício e certificado A1 100% SINTÉTICO para demonstração
 * em modo simulador/homologação exclusivamente no ambiente local isolado.
 * - `nfce65Homologated = false` garante que produção permanece bloqueada.
 * - Nenhuma transmissão fiscal externa é executada.
 */
async function ensureDemoFiscalSetup(
  db: ReturnType<typeof drizzle<typeof schema>>,
  organizationId: string,
) {
  const orgLocations = await db
    .select({ id: schema.locations.id, slug: schema.locations.slug })
    .from(schema.locations)
    .where(eq(schema.locations.organizationId, organizationId));

  const locMatriz = orgLocations.find((l) => l.slug === "matriz");
  if (!locMatriz) return;

  const [ownerUser] = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, "proprietaria@escovato-demo.test"))
    .limit(1);
  const actorId = ownerUser?.id ?? null;

  const demoCnpj = "19876543000188"; // Fictício apenas para demo local
  let [issuer] = await db
    .select({ id: schema.fiscalIssuers.id })
    .from(schema.fiscalIssuers)
    .where(
      and(
        eq(schema.fiscalIssuers.organizationId, organizationId),
        eq(schema.fiscalIssuers.cnpj, demoCnpj),
      ),
    )
    .limit(1);

  if (!issuer) {
    const cscEnc = encryptFiscalSecret("DEMO-CSC-SIMULADOR-HOMOLOGACAO-MT-65");
    const [inserted] = await db
      .insert(schema.fiscalIssuers)
      .values({
        organizationId,
        cnpj: demoCnpj,
        legalName: "ESCOVATO DEMO BELEZA E ESTETICA LTDA",
        tradeName: "Escovato Demo — Matriz Cuiabá",
        email: "fiscal@escovato-demo.test",
        phone: "(65) 99000-0100",
        postalCode: "78005100",
        street: "Av. Getúlio Vargas",
        number: "450",
        neighborhood: "Centro",
        city: "Cuiabá",
        uf: "MT",
        ibgeMunicipalityCode: "5103403",
        municipalRegistration: "99001122",
        stateRegistration: "139900112",
        cnae: "9602501",
        taxRegime: "simples_nacional",
        crt: 1,
        emissionEnabled: true,
        nfseEnabled: true,
        nfseEnvironment: "homologacao",
        nfseLayoutVersion: "nt009",
        nfseProviderMode: "simulator",
        merchandiseModel: "65",
        nfe55Enabled: false,
        nfce65Enabled: true,
        nfce65Homologated: false, // Produção permanece estritamente travada!
        merchandiseEnvironment: "homologacao",
        merchandiseProviderMode: "simulator",
        nfceCscId: "000001",
        nfceCscTokenEncrypted: cscEnc.ciphertext,
        nfceCscKeyVersion: cscEnc.keyVersion,
        defaultNfseSeries: "1",
        defaultNfe55Series: 1,
        defaultNfce65Series: 1,
        status: "active",
        version: 1,
        createdByUserId: actorId,
        updatedByUserId: actorId,
      })
      .returning({ id: schema.fiscalIssuers.id });
    issuer = inserted!;

    await db
      .insert(schema.fiscalIssuerLocations)
      .values({
        organizationId,
        issuerId: issuer.id,
        locationId: locMatriz.id,
        isDefaultForServices: true,
        isDefaultForMerchandise: true,
        status: "active",
      })
      .onConflictDoNothing();
  }

  // Certificado A1 sintético autoassinado para assinatura XMLDSig em homologação simulada
  const existingCert = await db
    .select({ id: schema.fiscalCertificates.id })
    .from(schema.fiscalCertificates)
    .where(
      and(
        eq(schema.fiscalCertificates.organizationId, organizationId),
        eq(schema.fiscalCertificates.issuerId, issuer.id),
        eq(schema.fiscalCertificates.status, "active"),
      ),
    )
    .limit(1);

  if (existingCert.length === 0) {
    const certPwd = "DemoSinteticoA1#2026";
    const synth = generateSyntheticA1Pfx({
      cnpj: demoCnpj,
      legalName: "ESCOVATO DEMO BELEZA E ESTETICA LTDA",
      password: certPwd,
      validDays: 365,
    });
    const validated = parseAndValidateA1Pfx({
      pfxBuffer: synth.pfxBuffer,
      password: certPwd,
      expectedIssuerCnpj: demoCnpj,
    });
    if (!validated.ok) {
      throw new Error(`Falha ao validar certificado sintético demo: ${validated.error}`);
    }
    const cert = validated.data;
    const pfxEnc = encryptFiscalBuffer(synth.pfxBuffer);
    const pwdEnc = encryptFiscalSecret(certPwd);

    await db.insert(schema.fiscalCertificates).values({
      organizationId,
      issuerId: issuer.id,
      status: "active",
      sha256Fingerprint: cert.sha256Fingerprint,
      subjectCnMasked: cert.subjectCnMasked,
      holderCnpj: cert.holderCnpj,
      issuerAuthority: cert.issuerAuthority,
      serialNumber: cert.serialNumber,
      validFrom: cert.validFrom,
      validUntil: cert.validUntil,
      pfxCiphertextBase64: pfxEnc.ciphertextBase64,
      passwordCiphertext: pwdEnc.ciphertext,
      encryptionKeyVersion: pfxEnc.keyVersion,
      storageKey: `kibeleza-private/fiscal-certs/${organizationId}/${issuer.id}/${cert.sha256Fingerprint.slice(0, 16)}.pfx.enc`,
      isSynthetic: true,
      lastTestedAt: new Date(),
      lastTestOutcome: "ok_homologacao_simulada",
      lastTestMessage:
        "Certificado A1 sintético validado em homologação simulada (sem transmissão externa).",
      uploadedByUserId: actorId,
    });
  }

  // Perfil padrão de serviços de beleza (06.01.01) para a Matriz
  const existingSvcProf = await db
    .select({ id: schema.fiscalServiceProfiles.id })
    .from(schema.fiscalServiceProfiles)
    .where(
      and(
        eq(schema.fiscalServiceProfiles.organizationId, organizationId),
        eq(schema.fiscalServiceProfiles.issuerId, issuer.id),
      ),
    )
    .limit(1);

  if (existingSvcProf.length === 0) {
    await db.insert(schema.fiscalServiceProfiles).values({
      organizationId,
      issuerId: issuer.id,
      serviceId: null,
      name: "Cabeleireiro e Beleza Padrão (06.01.01)",
      catalogVersion: "LC116-2026 / NBS-2.0 / NT009-2026",
      catalogSource: "Portal Nacional NFS-e (gov.br/nfse) — vigência 2026",
      effectiveFrom: "2026-01-01",
      cnae: "9602501",
      cTribNac: "060101",
      nbsCode: "122021000",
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
      status: "active",
      version: 1,
      createdByUserId: actorId,
    });
  }

  // Classificação fiscal (NCM/CFOP/CSOSN) para produtos de revenda do catálogo 04F
  const resaleProducts = await db
    .select({
      id: schema.products.id,
      name: schema.products.name,
      purpose: schema.products.purpose,
    })
    .from(schema.products)
    .where(eq(schema.products.organizationId, organizationId));

  for (const prod of resaleProducts) {
    if (prod.purpose === "internal_consumption") continue;
    const isShampoo = prod.name.toLowerCase().includes("shampoo");
    await db
      .insert(schema.fiscalProductProfiles)
      .values({
        organizationId,
        productId: prod.id,
        ncm: isShampoo ? "33051000" : "33059000",
        origin: 0,
        commercialUnit: "UN",
        cfopInternal: "5102",
        cfopInterstate: "6102",
        csosn: "102",
        pisCst: "49",
        cofinsCst: "49",
        catalogVersion: "TIPI-NCM-2026 / MOC-NF-e-4.00",
        effectiveFrom: "2026-01-01",
        status: "active",
        version: 1,
        updatedByUserId: actorId,
      })
      .onConflictDoNothing();
  }
}

async function ensureDemoDashboardShowcase(
  db: ReturnType<typeof drizzle<typeof schema>>,
  organizationId: string,
  todayIso: string,
  tz: string,
) {
  // 1) Preenche sugestão de retorno (dias) nos serviços demo
  const returnDefaults: Record<string, number> = {
    manicure: 15,
    pedicure: 20,
    "pe e mao": 15,
    "depilacao meia perna": 25,
    "design de sobrancelhas": 20,
    "retoque de raiz": 30,
    "hidratacao profunda": 30,
    "corte feminino": 45,
  };

  const orgServices = await db
    .select({
      id: schema.services.id,
      name: schema.services.name,
      nameNormalized: schema.services.nameNormalized,
      durationMinutes: schema.services.durationMinutes,
      priceCents: schema.services.priceCents,
      suggestedReturnDays: schema.services.suggestedReturnDays,
    })
    .from(schema.services)
    .where(eq(schema.services.organizationId, organizationId));

  const svcByNorm = new Map(orgServices.map((s) => [s.nameNormalized, s]));
  for (const s of orgServices) {
    const targetDays = returnDefaults[s.nameNormalized];
    if (targetDays && s.suggestedReturnDays === null) {
      await db
        .update(schema.services)
        .set({ suggestedReturnDays: targetDays })
        .where(eq(schema.services.id, s.id));
    }
  }

  // 2) Aniversariantes fictícios (2 hoje, 2 nos próximos 5 dias) + datas de cadastro variadas para destacar novos 10d
  const customers = await db
    .select({
      customerId: schema.customerProfiles.id,
      personId: schema.persons.id,
      fullName: schema.persons.fullName,
      birthDate: schema.persons.birthDate,
    })
    .from(schema.customerProfiles)
    .innerJoin(
      schema.persons,
      and(
        eq(schema.persons.organizationId, schema.customerProfiles.organizationId),
        eq(schema.persons.id, schema.customerProfiles.personId),
      ),
    )
    .where(eq(schema.customerProfiles.organizationId, organizationId));

  customers.sort((a, b) => a.fullName.localeCompare(b.fullName, "pt-BR"));
  const anyBirthDate = customers.some((c) => c.birthDate !== null);

  if (!anyBirthDate && customers.length >= 16) {
    const plus2 = addDaysToIsoDate(todayIso, 2);
    const plus5 = addDaysToIsoDate(todayIso, 5);
    const todayMd = todayIso.slice(5);
    const plus2Md = plus2.slice(5);
    const plus5Md = plus5.slice(5);

    const bdayUpdates: Array<{ idx: number; birthDate: string }> = [
      { idx: 4, birthDate: `1991-${todayMd}` }, // Eduarda Bastos (hoje)
      { idx: 5, birthDate: `1987-${todayMd}` }, // Fabiana Rezende (hoje)
      { idx: 6, birthDate: `1994-${plus2Md}` }, // Gabriela Peixoto (+2d)
      { idx: 7, birthDate: `1989-${plus5Md}` }, // Helena Queiroz (+5d)
    ];

    for (const u of bdayUpdates) {
      const target = customers[u.idx];
      if (!target) continue;
      await db
        .update(schema.persons)
        .set({ birthDate: u.birthDate })
        .where(eq(schema.persons.id, target.personId));
    }

    // Ajusta createdAt para que 4 clientes sem histórico antigo apareçam em "Novos 10d"
    const newRecentIndices = new Set([0, 1, customers.length - 2, customers.length - 1]);
    let newSlot = 1;
    for (let i = 0; i < customers.length; i++) {
      const c = customers[i]!;
      const daysBack = newRecentIndices.has(i) ? newSlot++ * 2 : 35 + i * 3;
      const dt = zonedDateMinuteToUtc(
        addDaysToIsoDate(todayIso, -daysBack),
        600,
        tz,
      );
      await db
        .update(schema.customerProfiles)
        .set({ createdAt: dt })
        .where(eq(schema.customerProfiles.id, c.customerId));
    }
  }

  // 3) Histórico sintético de visitas concluídas (manutenções vencidas + radar 30/60/90+ dias) — idempotente por idempotencyKey
  const [locMatriz] = await db
    .select({ id: schema.locations.id })
    .from(schema.locations)
    .where(
      and(
        eq(schema.locations.organizationId, organizationId),
        eq(schema.locations.slug, "matriz"),
      ),
    )
    .limit(1);
  if (!locMatriz || customers.length < 18) return;

  const profs = await db
    .select({
      id: schema.professionalProfiles.id,
      displayName: schema.professionalProfiles.displayName,
    })
    .from(schema.professionalProfiles)
    .where(eq(schema.professionalProfiles.organizationId, organizationId));
  const profByNorm = new Map(
    profs.map((p) => [normalizeSearchText(p.displayName), p]),
  );

  const histSpecs: Array<{
    key: string;
    custIdx: number;
    svcNorm: string;
    profNorm: string;
    daysAgo: number;
  }> = [
    // Aniversariante de hoje que não aparece há 75 dias — demonstra gancho emocional no bolinho 🎂!
    {
      key: "demo-hist-bday-absent-75",
      custIdx: 4, // Eduarda Bastos
      svcNorm: "retoque de raiz",
      profNorm: "renata",
      daysAgo: 75,
    },
    // Manutenções vencidas (retornos na hora certa!)
    {
      key: "demo-hist-ret-manicure",
      custIdx: 8,
      svcNorm: "manicure",
      profNorm: "fernanda",
      daysAgo: 19,
    },
    {
      key: "demo-hist-ret-raiz",
      custIdx: 9,
      svcNorm: "retoque de raiz",
      profNorm: "renata",
      daysAgo: 34,
    },
    {
      key: "demo-hist-ret-depil",
      custIdx: 10,
      svcNorm: "depilacao meia perna",
      profNorm: "luciana",
      daysAgo: 27,
    },
    {
      key: "demo-hist-ret-sobr",
      custIdx: 11,
      svcNorm: "design de sobrancelhas",
      profNorm: "luciana",
      daysAgo: 20,
    },
    // Radar 30+ dias (30..59)
    {
      key: "demo-hist-inact-38",
      custIdx: 12,
      svcNorm: "escova lisa",
      profNorm: "patricia",
      daysAgo: 38,
    },
    {
      key: "demo-hist-inact-49",
      custIdx: 13,
      svcNorm: "corte feminino",
      profNorm: "patricia",
      daysAgo: 49,
    },
    // Radar 60+ dias (60..89)
    {
      key: "demo-hist-inact-68",
      custIdx: 14,
      svcNorm: "hidratacao profunda",
      profNorm: "camila",
      daysAgo: 68,
    },
    {
      key: "demo-hist-inact-81",
      custIdx: 15,
      svcNorm: "pe e mao",
      profNorm: "fernanda",
      daysAgo: 81,
    },
    // Radar 90+ dias
    {
      key: "demo-hist-inact-97",
      custIdx: 16,
      svcNorm: "escova modelada",
      profNorm: "camila",
      daysAgo: 97,
    },
    {
      key: "demo-hist-inact-118",
      custIdx: 17,
      svcNorm: "corte feminino",
      profNorm: "renata",
      daysAgo: 118,
    },
  ];

  for (const h of histSpecs) {
    const cust = customers[h.custIdx];
    const svc = svcByNorm.get(h.svcNorm);
    const prof = profByNorm.get(h.profNorm);
    if (!cust || !svc || !prof) continue;

    const existingAppt = await db
      .select({ id: schema.appointments.id })
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.organizationId, organizationId),
          eq(schema.appointments.idempotencyKey, h.key),
        ),
      )
      .limit(1);
    if (existingAppt.length > 0) continue;

    const dateIso = addDaysToIsoDate(todayIso, -h.daysAgo);
    const startsAt = zonedDateMinuteToUtc(dateIso, 600, tz);
    const endsAt = zonedDateMinuteToUtc(dateIso, 600 + svc.durationMinutes, tz);

    await db.insert(schema.appointments).values({
      organizationId,
      locationId: locMatriz.id,
      customerProfileId: cust.customerId,
      professionalProfileId: prof.id,
      serviceId: svc.id,
      startsAt,
      endsAt,
      timezone: tz,
      serviceNameSnapshot: svc.name,
      durationMinutesSnapshot: svc.durationMinutes,
      priceCentsSnapshot: svc.priceCents,
      status: "completed",
      bookingSource: "reception",
      idempotencyKey: h.key,
    });
  }

  // 4) 1 comanda aberta de ontem na Matriz para demonstrar o alerta vermelho "comanda pendente do dia anterior"
  const prevCmdKey = "demo-prev-day-open-cmd";
  const existingPrevCmd = await db
    .select({ id: schema.commands.id })
    .from(schema.commands)
    .where(
      and(
        eq(schema.commands.organizationId, organizationId),
        eq(schema.commands.idempotencyKey, prevCmdKey),
      ),
    )
    .limit(1);

  if (existingPrevCmd.length === 0) {
    const svcEscova = svcByNorm.get("escova lisa");
    const profPat = profByNorm.get("patricia");
    const cust = customers[6]; // Gabriela Peixoto
    if (svcEscova && profPat && cust) {
      const yesterdayUtc = zonedDateMinuteToUtc(
        addDaysToIsoDate(todayIso, -1),
        1020,
        tz,
      ); // ontem 17:00
      await db.transaction(async (tx) => {
        const [counter] = await tx
          .select()
          .from(schema.locationCommandCounters)
          .where(
            and(
              eq(schema.locationCommandCounters.organizationId, organizationId),
              eq(schema.locationCommandCounters.locationId, locMatriz.id),
            ),
          )
          .for("update")
          .limit(1);

        let nextNumber = 1;
        if (counter) {
          nextNumber = counter.lastNumber + 1;
          await tx
            .update(schema.locationCommandCounters)
            .set({ lastNumber: nextNumber, updatedAt: new Date() })
            .where(
              and(
                eq(
                  schema.locationCommandCounters.organizationId,
                  organizationId,
                ),
                eq(schema.locationCommandCounters.locationId, locMatriz.id),
              ),
            );
        } else {
          await tx.insert(schema.locationCommandCounters).values({
            organizationId,
            locationId: locMatriz.id,
            lastNumber: 1,
          });
        }

        const price = svcEscova.priceCents ?? 8500;
        const [cmd] = await tx
          .insert(schema.commands)
          .values({
            organizationId,
            locationId: locMatriz.id,
            commandNumber: nextNumber,
            customerProfileId: cust.customerId,
            originType: "walk_in",
            status: "open",
            openedAt: yesterdayUtc,
            subtotalServicesCents: price,
            grossSubtotalCents: price,
            netTotalCents: price,
            notes: "Comanda demonstrativa deixada em aberto no dia anterior.",
            idempotencyKey: prevCmdKey,
          })
          .returning();

        await tx.insert(schema.commandItems).values({
          organizationId,
          locationId: locMatriz.id,
          commandId: cmd!.id,
          itemType: "service",
          originType: "manual",
          status: "active",
          serviceId: svcEscova.id,
          professionalProfileId: profPat.id,
          descriptionSnapshot: svcEscova.name,
          professionalNameSnapshot: profPat.displayName,
          quantity: 1,
          catalogUnitPriceCents: price,
          unitPriceCents: price,
          grossAmountCents: price,
          discountCents: 0,
          netAmountCents: price,
          servicePerformed: true,
        });
      });
    }
  }
}

main().catch((error) => {
  console.error(
    "Falha no seed Escovato Demo:",
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
