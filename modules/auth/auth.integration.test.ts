import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as authPostHandler } from "@/app/api/auth/[...all]/route";
import { closeDb, getDb } from "@/db";
import { auditEvents, session as sessionTable, user as userTable } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  clearSyntheticOutbox,
  getSyntheticOutbox,
} from "@/modules/auth/email-delivery";
import {
  confirmPasswordReset,
  requestPasswordResetByEmail,
  signInWithEmailPassword,
  signOutCurrentSession,
} from "@/modules/auth/service";
import {
  getServerSession,
  listActiveUserSessions,
  revokeOwnSessionById,
} from "@/modules/auth/session";
import { bootstrapInitialTenant } from "@/modules/bootstrap/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

describe("Autenticação Better Auth, sessões revogáveis e recuperação sintética", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("bloqueia cadastro público irrestrito via Better Auth endpoint", async () => {
    const req = new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({
        name: "Invasor Público",
        email: "publico@exemplo.local",
        password: "SenhaPublica#2026",
      }),
    });

    const res = await authPostHandler(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("EMAIL_PASSWORD_SIGN_UP_DISABLED");

    const db = getDb();
    const users = await db.select().from(userTable);
    expect(users).toHaveLength(0);
  });

  it("realiza bootstrap controlado, normaliza e-mail, rejeita duplicidade e autentica com sessão persistida", async () => {
    const boot = await bootstrapInitialTenant({
      organizationName: "Salão Aurora",
      organizationSlug: "salao-aurora",
      locationName: "Unidade Centro",
      locationSlug: "centro",
      locationTimezone: "America/Cuiaba",
      ownerName: "Clara Mendes",
      ownerEmail: "  Clara.Mendes@Exemplo.Local ",
      ownerPassword: "SenhaForte#2026",
    });

    expect(boot.ownerEmail).toBe("clara.mendes@exemplo.local");

    // Impede e-mail duplicado mesmo com maiúsculas/espaços
    await expect(
      bootstrapInitialTenant({
        organizationName: "Outro Salão",
        organizationSlug: "outro-salao",
        locationName: "Unidade 1",
        locationSlug: "u1",
        locationTimezone: "America/Cuiaba",
        ownerName: "Duplicada",
        ownerEmail: "CLARA.MENDES@EXEMPLO.LOCAL",
        ownerPassword: "OutraSenha#2026",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Login inválido retorna erro genérico sem diferenciar usuário inexistente vs senha errada
    const invalidHeaders = new Headers({ "x-forwarded-for": "10.0.0.1" });
    await expect(
      signInWithEmailPassword(
        { email: "clara.mendes@exemplo.local", password: "SenhaErrada#1" },
        invalidHeaders,
      ),
    ).rejects.toThrow("E-mail ou senha inválidos.");

    await expect(
      signInWithEmailPassword(
        { email: "inexistente@exemplo.local", password: "SenhaErrada#1" },
        invalidHeaders,
      ),
    ).rejects.toThrow("E-mail ou senha inválidos.");

    // Login válido com espaços e maiúsculas no e-mail
    const loginResult = await signInWithEmailPassword(
      { email: "  CLARA.MENDES@exemplo.local  ", password: "SenhaForte#2026" },
      new Headers({
        "x-forwarded-for": "10.0.0.2",
        "user-agent": "VitestClient/1.0",
      }),
    );

    expect(loginResult.ok).toBe(true);
    const setCookieHeader =
      loginResult.responseHeaders?.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain("kibeleza.session_token=");
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    expect(setCookieHeader.toLowerCase()).toContain("samesite=lax");

    const cookieHeader = extractCookieHeaderFromSetCookie(
      loginResult.responseHeaders,
    );
    const sessionActor = await getServerSession(
      new Headers({ cookie: cookieHeader }),
    );
    expect(sessionActor).not.toBeNull();
    expect(sessionActor?.userId).toBe(boot.ownerUserId);
    expect(sessionActor?.email).toBe("clara.mendes@exemplo.local");

    // Logout revoga a sessão no banco e invalida imediatamente o cookie anterior
    await signOutCurrentSession(new Headers({ cookie: cookieHeader }));
    const afterLogout = await getServerSession(
      new Headers({ cookie: cookieHeader }),
    );
    expect(afterLogout).toBeNull();

    // Verifica que nenhuma senha foi gravada nos metadados de auditoria
    const db = getDb();
    const events = await db.select().from(auditEvents);
    const serializedAudit = JSON.stringify(events);
    expect(serializedAudit).not.toContain("SenhaForte#2026");
    expect(serializedAudit).not.toContain("SenhaErrada#1");
  });

  it("rejeita sessões expiradas, revogadas e contas suspensas na próxima requisição", async () => {
    const boot = await bootstrapInitialTenant({
      organizationName: "Salão Aurora",
      organizationSlug: "salao-aurora",
      locationName: "Unidade Centro",
      locationSlug: "centro",
      locationTimezone: "America/Cuiaba",
      ownerName: "Clara Mendes",
      ownerEmail: "clara@exemplo.local",
      ownerPassword: "SenhaForte#2026",
    });

    const login1 = await signInWithEmailPassword(
      { email: "clara@exemplo.local", password: "SenhaForte#2026" },
      new Headers({ "x-forwarded-for": "10.0.1.1" }),
    );
    const cookie1 = extractCookieHeaderFromSetCookie(login1.responseHeaders);

    const login2 = await signInWithEmailPassword(
      { email: "clara@exemplo.local", password: "SenhaForte#2026" },
      new Headers({ "x-forwarded-for": "10.0.1.2" }),
    );
    const cookie2 = extractCookieHeaderFromSetCookie(login2.responseHeaders);

    const actor1 = await getServerSession(new Headers({ cookie: cookie1 }));
    const actor2 = await getServerSession(new Headers({ cookie: cookie2 }));
    expect(actor1).not.toBeNull();
    expect(actor2).not.toBeNull();

    const activeSessions = await listActiveUserSessions(actor1!);
    expect(activeSessions).toHaveLength(2);

    // Revogação explícita da sessão 2 a partir da sessão 1
    await revokeOwnSessionById(actor1!, actor2!.sessionId);
    expect(
      await getServerSession(new Headers({ cookie: cookie2 })),
    ).toBeNull();
    expect(
      await getServerSession(new Headers({ cookie: cookie1 })),
    ).not.toBeNull();

    // Sessão expirada é rejeitada imediatamente
    const db = getDb();
    await db
      .update(sessionTable)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessionTable.id, actor1!.sessionId));
    expect(
      await getServerSession(new Headers({ cookie: cookie1 })),
    ).toBeNull();

    // Nova sessão + suspensão da conta -> rejeitada imediatamente na próxima requisição
    const login3 = await signInWithEmailPassword(
      { email: "clara@exemplo.local", password: "SenhaForte#2026" },
      new Headers({ "x-forwarded-for": "10.0.1.3" }),
    );
    const cookie3 = extractCookieHeaderFromSetCookie(login3.responseHeaders);
    expect(
      await getServerSession(new Headers({ cookie: cookie3 })),
    ).not.toBeNull();

    await db
      .update(userTable)
      .set({ accountStatus: "suspended" })
      .where(eq(userTable.id, boot.ownerUserId));

    expect(
      await getServerSession(new Headers({ cookie: cookie3 })),
    ).toBeNull();
  });

  it("executa recuperação de senha sintética sem vazar existência de conta e revoga sessões antigas", async () => {
    await bootstrapInitialTenant({
      organizationName: "Salão Aurora",
      organizationSlug: "salao-aurora",
      locationName: "Unidade Centro",
      locationSlug: "centro",
      locationTimezone: "America/Cuiaba",
      ownerName: "Clara Mendes",
      ownerEmail: "clara@exemplo.local",
      ownerPassword: "SenhaAntiga#2026",
    });

    const loginBefore = await signInWithEmailPassword(
      { email: "clara@exemplo.local", password: "SenhaAntiga#2026" },
      new Headers({ "x-forwarded-for": "10.0.2.1" }),
    );
    const oldCookie = extractCookieHeaderFromSetCookie(
      loginBefore.responseHeaders,
    );
    expect(
      await getServerSession(new Headers({ cookie: oldCookie })),
    ).not.toBeNull();

    clearSyntheticOutbox();

    // Solicitação para e-mail inexistente retorna a mesma mensagem genérica e não gera entrega
    const unknownResp = await requestPasswordResetByEmail(
      { email: "naoexiste@exemplo.local" },
      new Headers({ "x-forwarded-for": "10.0.2.2" }),
    );
    expect(unknownResp.ok).toBe(true);
    expect(getSyntheticOutbox()).toHaveLength(0);

    // Solicitação para e-mail existente retorna mensagem idêntica e grava na caixa sintética
    const knownResp = await requestPasswordResetByEmail(
      { email: "  CLARA@EXEMPLO.LOCAL " },
      new Headers({ "x-forwarded-for": "10.0.2.3" }),
    );
    expect(knownResp.message).toBe(unknownResp.message);
    const outbox = getSyntheticOutbox();
    expect(outbox).toHaveLength(1);
    const resetMessage = outbox[0]!;
    expect(resetMessage.toEmail).toBe("clara@exemplo.local");
    expect(resetMessage.token.length).toBeGreaterThan(10);

    // Token inválido é rejeitado
    await expect(
      confirmPasswordReset(
        { token: "token-invalido-000000000", newPassword: "NovaSenha#2026" },
        new Headers({ "x-forwarded-for": "10.0.2.4" }),
      ),
    ).rejects.toBeInstanceOf(DomainError);

    // Token válido redefine senha e revoga sessões anteriores
    const confirmed = await confirmPasswordReset(
      { token: resetMessage.token, newPassword: "NovaSenha#2026" },
      new Headers({ "x-forwarded-for": "10.0.2.5" }),
    );
    expect(confirmed.ok).toBe(true);

    // Sessão antiga imediatamente revogada
    expect(
      await getServerSession(new Headers({ cookie: oldCookie })),
    ).toBeNull();

    // Senha antiga falha, nova senha funciona
    await expect(
      signInWithEmailPassword(
        { email: "clara@exemplo.local", password: "SenhaAntiga#2026" },
        new Headers({ "x-forwarded-for": "10.0.2.6" }),
      ),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });

    const loginAfter = await signInWithEmailPassword(
      { email: "clara@exemplo.local", password: "NovaSenha#2026" },
      new Headers({ "x-forwarded-for": "10.0.2.7" }),
    );
    expect(loginAfter.ok).toBe(true);
  });

  it("aplica rate limit persistido no PostgreSQL após excesso de tentativas de login", async () => {
    await bootstrapInitialTenant({
      organizationName: "Salão Aurora",
      organizationSlug: "salao-aurora",
      locationName: "Unidade Centro",
      locationSlug: "centro",
      locationTimezone: "America/Cuiaba",
      ownerName: "Clara Mendes",
      ownerEmail: "rate@exemplo.local",
      ownerPassword: "SenhaForte#2026",
    });

    for (let i = 0; i < 6; i++) {
      await expect(
        signInWithEmailPassword(
          { email: "rate@exemplo.local", password: "Errada#2026" },
          new Headers({ "x-forwarded-for": `10.0.9.${i + 1}` }),
        ),
      ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    }

    // 7ª tentativa na mesma janela para o mesmo e-mail deve ser bloqueada por rate limit
    await expect(
      signInWithEmailPassword(
        { email: "rate@exemplo.local", password: "SenhaForte#2026" },
        new Headers({ "x-forwarded-for": "10.0.9.99" }),
      ),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
  });
});
