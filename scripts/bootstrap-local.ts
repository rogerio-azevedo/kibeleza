import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../db/schema";
import { assertIsolatedLocalDatabase } from "../lib/db-url";

/**
 * Bootstrap controlado EXCLUSIVO para banco PostgreSQL descartável local.
 * Cria dados 100% sintéticos (2 organizações, 3 unidades, 0/1/N contextos e papéis do MVP)
 * para homologação local e validação no navegador, sem jamais tocar em produção.
 */
async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  assertIsolatedLocalDatabase(databaseUrl, "bootstrap:local");

  const pool = new Pool({ connectionString: databaseUrl, max: 2, ssl: false });
  const db = drizzle(pool, { schema });

  const syntheticPassword =
    process.env.LOCAL_SEED_PASSWORD ?? "KiBeleza#2026!";

  try {
    const existingSuperadmin = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, "superadmin@exemplo.local"))
      .limit(1);

    if (existingSuperadmin.length === 0) {
      const superHash = await hashPassword(syntheticPassword);
      const superId = crypto.randomUUID();
      const nowSuper = new Date();
      await db.transaction(async (tx) => {
        await tx.insert(schema.user).values({
          id: superId,
          name: "Administrador Plataforma (Sintético)",
          email: "superadmin@exemplo.local",
          emailVerified: true,
          accountStatus: "active",
          createdAt: nowSuper,
          updatedAt: nowSuper,
        });
        await tx.insert(schema.account).values({
          id: crypto.randomUUID(),
          accountId: superId,
          providerId: "credential",
          userId: superId,
          password: superHash,
          createdAt: nowSuper,
          updatedAt: nowSuper,
        });
        await tx.insert(schema.platformAdmins).values({
          userId: superId,
          role: "superadmin",
          status: "active",
          grantedBy: "local_synthetic_seed",
        });
        await tx.insert(schema.auditEvents).values({
          actorUserId: superId,
          action: "platform.superadmin.bootstrapped",
          targetType: "platform_admin",
          targetId: superId,
          outcome: "succeeded",
          metadata: { mode: "local_synthetic_fixture" },
        });
      });
    }

    const existingOrg = await db
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, "salao-aurora"))
      .limit(1);

    if (existingOrg.length > 0) {
      console.log(
        "Fixture sintética local já aplicada (salao-aurora encontrado). Nenhuma alteração feita.",
      );
      return;
    }

    const passwordHash = await hashPassword(syntheticPassword);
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

      // 2 organizações sintéticas + 3 unidades sintéticas
      const [orgAurora] = await tx
        .insert(schema.organizations)
        .values({
          name: "Salão Aurora",
          slug: "salao-aurora",
          status: "active",
        })
        .returning();

      const [orgBrisa] = await tx
        .insert(schema.organizations)
        .values({
          name: "Studio Brisa",
          slug: "studio-brisa",
          status: "active",
        })
        .returning();

      const [locCentro] = await tx
        .insert(schema.locations)
        .values({
          organizationId: orgAurora!.id,
          name: "Unidade Centro",
          slug: "centro",
          timezone: "America/Cuiaba",
          status: "active",
        })
        .returning();

      const [locJardins] = await tx
        .insert(schema.locations)
        .values({
          organizationId: orgAurora!.id,
          name: "Unidade Jardins",
          slug: "jardins",
          timezone: "America/Cuiaba",
          status: "active",
        })
        .returning();

      const [locNorte] = await tx
        .insert(schema.locations)
        .values({
          organizationId: orgBrisa!.id,
          name: "Unidade Norte",
          slug: "norte",
          timezone: "America/Cuiaba",
          status: "active",
        })
        .returning();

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
      };

      // 1) Proprietária com N contextos (Org Aurora + Centro + Jardins)
      const ownerId = await createAccount(
        "Clara Mendes",
        "proprietaria@exemplo.local",
      );
      await grantScope({
        userId: ownerId,
        organizationId: orgAurora!.id,
        locationId: null,
        roleCode: "proprietario",
        grantedByUserId: ownerId,
      });
      await grantScope({
        userId: ownerId,
        organizationId: orgAurora!.id,
        locationId: locCentro!.id,
        roleCode: "proprietario",
        grantedByUserId: ownerId,
      });
      await grantScope({
        userId: ownerId,
        organizationId: orgAurora!.id,
        locationId: locJardins!.id,
        roleCode: "proprietario",
        grantedByUserId: ownerId,
      });

      // 2) Gestor com 1 contexto único (apenas Unidade Centro — negado em Jardins e Norte)
      const gestorCentroId = await createAccount(
        "Rafael Duarte",
        "gestor.centro@exemplo.local",
      );
      await grantScope({
        userId: gestorCentroId,
        organizationId: orgAurora!.id,
        locationId: locCentro!.id,
        roleCode: "gestor",
        grantedByUserId: ownerId,
      });

      // 3) Recepcionista com 1 contexto (Unidade Centro)
      const recepId = await createAccount(
        "Beatriz Nogueira",
        "recepcao.centro@exemplo.local",
      );
      await grantScope({
        userId: recepId,
        organizationId: orgAurora!.id,
        locationId: locCentro!.id,
        roleCode: "recepcionista",
        grantedByUserId: ownerId,
      });

      // 4) Profissional com 1 contexto (Unidade Jardins)
      const profId = await createAccount(
        "Lúcia Ferreira",
        "profissional.jardins@exemplo.local",
      );
      await grantScope({
        userId: profId,
        organizationId: orgAurora!.id,
        locationId: locJardins!.id,
        roleCode: "profissional",
        grantedByUserId: ownerId,
      });

      // 5) Operador com N contextos cruzando duas organizações (Centro + Norte)
      const multiOrgId = await createAccount(
        "Eduardo Rocha",
        "multi.unidades@exemplo.local",
      );
      await grantScope({
        userId: multiOrgId,
        organizationId: orgAurora!.id,
        locationId: locCentro!.id,
        roleCode: "gestor",
        grantedByUserId: ownerId,
      });
      await grantScope({
        userId: multiOrgId,
        organizationId: orgBrisa!.id,
        locationId: locNorte!.id,
        roleCode: "proprietario",
        grantedByUserId: multiOrgId,
      });
      await grantScope({
        userId: multiOrgId,
        organizationId: orgBrisa!.id,
        locationId: null,
        roleCode: "proprietario",
        grantedByUserId: multiOrgId,
      });

      // 6) Conta autenticada com 0 contextos (sem vínculo ativo)
      await createAccount("Camila Tavares", "sem.vinculo@exemplo.local");

      await tx.insert(schema.auditEvents).values({
        organizationId: orgAurora!.id,
        locationId: locCentro!.id,
        actorUserId: ownerId,
        action: "bootstrap.completed",
        targetType: "organization",
        targetId: orgAurora!.id,
        outcome: "succeeded",
        metadata: {
          mode: "local_synthetic_fixture",
          organizationsCount: 2,
          locationsCount: 3,
        },
      });
    });

    const rolesCount = await db
      .select({ code: schema.roles.code })
      .from(schema.roles);
    const activeMemberships = await db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.status, "active")));

    console.log(
      `Bootstrap sintético local concluído (${rolesCount.length} papéis, ${activeMemberships.length} vínculos ativos).`,
    );
    console.log("Contas sintéticas locais (somente banco descartável):");
    console.log("  - Superadmin global (0 salões): superadmin@exemplo.local");
    console.log("  - N contextos (Proprietária): proprietaria@exemplo.local");
    console.log("  - 1 contexto (Gestor Centro): gestor.centro@exemplo.local");
    console.log("  - 1 contexto (Recepcionista): recepcao.centro@exemplo.local");
    console.log("  - 1 contexto (Profissional):  profissional.jardins@exemplo.local");
    console.log("  - N contextos (2 orgs):       multi.unidades@exemplo.local");
    console.log("  - 0 contextos (Sem vínculo):  sem.vinculo@exemplo.local");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(
    "Falha no bootstrap sintético local:",
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
