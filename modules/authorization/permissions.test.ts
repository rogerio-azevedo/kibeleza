import { describe, expect, it } from "vitest";
import { sanitizeAuditMetadata } from "@/modules/audit/schemas";
import {
  canDelegateLocationRole,
  canRevokeTargetRoles,
  getDelegableLocationRoles,
  ROLE_PERMISSIONS,
} from "./permissions";

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const rgb = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Política de papéis, delegação e não-ampliação", () => {
  it("impede ampliação de papéis e garante delegação estrita por hierarquia", () => {
    expect(
      getDelegableLocationRoles(
        ["proprietario"],
        ROLE_PERMISSIONS.proprietario,
      ),
    ).toEqual(["gestor", "recepcionista", "profissional"]);

    // Nunca permite delegar proprietário via convite de unidade
    expect(
      canDelegateLocationRole({
        issuerRoles: ["proprietario"],
        issuerPermissions: ROLE_PERMISSIONS.proprietario,
        targetRole: "proprietario",
      }),
    ).toBe(false);

    // Gestor delega somente recepcionista e profissional, nunca gestor nem proprietário
    expect(
      getDelegableLocationRoles(["gestor"], ROLE_PERMISSIONS.gestor),
    ).toEqual(["recepcionista", "profissional"]);
    expect(
      canDelegateLocationRole({
        issuerRoles: ["gestor"],
        issuerPermissions: ROLE_PERMISSIONS.gestor,
        targetRole: "gestor",
      }),
    ).toBe(false);
    expect(
      canDelegateLocationRole({
        issuerRoles: ["gestor"],
        issuerPermissions: ROLE_PERMISSIONS.gestor,
        targetRole: "proprietario",
      }),
    ).toBe(false);

    // Recepcionista e profissional não delegam nenhum papel
    expect(
      getDelegableLocationRoles(
        ["recepcionista"],
        ROLE_PERMISSIONS.recepcionista,
      ),
    ).toEqual([]);
    expect(
      getDelegableLocationRoles(
        ["profissional"],
        ROLE_PERMISSIONS.profissional,
      ),
    ).toEqual([]);
  });

  it("impede revogação de papel superior ou equivalente por gestor", () => {
    expect(
      canRevokeTargetRoles({
        actorRoles: ["gestor"],
        actorPermissions: ROLE_PERMISSIONS.gestor,
        targetRoles: ["proprietario"],
      }),
    ).toBe(false);

    expect(
      canRevokeTargetRoles({
        actorRoles: ["gestor"],
        actorPermissions: ROLE_PERMISSIONS.gestor,
        targetRoles: ["gestor"],
      }),
    ).toBe(false);

    expect(
      canRevokeTargetRoles({
        actorRoles: ["gestor"],
        actorPermissions: ROLE_PERMISSIONS.gestor,
        targetRoles: ["recepcionista"],
      }),
    ).toBe(true);

    expect(
      canRevokeTargetRoles({
        actorRoles: ["proprietario"],
        actorPermissions: ROLE_PERMISSIONS.proprietario,
        targetRoles: ["gestor"],
      }),
    ).toBe(true);
  });

  it("mantém recepcionista e profissional sem permissões administrativas e com remuneração estritamente própria", () => {
    expect(ROLE_PERMISSIONS.recepcionista).not.toContain("invitations:manage");
    expect(ROLE_PERMISSIONS.recepcionista).not.toContain("memberships:manage");
    expect(ROLE_PERMISSIONS.recepcionista).not.toContain("compensation:view");
    expect(ROLE_PERMISSIONS.profissional).not.toContain("clients:view");
    expect(ROLE_PERMISSIONS.profissional).not.toContain("team:view");
    expect(ROLE_PERMISSIONS.profissional).not.toContain("compensation:view");
    expect(ROLE_PERMISSIONS.profissional).toContain("schedule:book_own");
    expect(ROLE_PERMISSIONS.profissional).toContain("commissions:view_own");
    for(const permission of ["schedule:manage","commissions:view_all","commissions:payout_manage","commissions:adjust","finance:view"]) expect(ROLE_PERMISSIONS.profissional).not.toContain(permission);
  });

  it("remove chaves sensíveis dos metadados de auditoria", () => {
    const sanitized = sanitizeAuditMetadata({
      reason: "invalid_credentials",
      password: "secret",
      resetToken: "abc",
      userEmail: "a@b.com",
      cpf: "000.000.000-00",
      attempt: 2,
    });

    expect(sanitized).toEqual({
      reason: "invalid_credentials",
      attempt: 2,
    });
  });

  it("valida contraste WCAG AA (>= 4.5:1) para todos os pares semânticos do Design System v0", () => {
    const pairs: Array<[string, string, string]> = [
      ["foreground sobre background", "#2A211D", "#F9F6F2"],
      ["foreground sobre card", "#2A211D", "#FFFFFF"],
      ["primary-foreground sobre primary", "#FFFFFF", "#594136"],
      ["foreground sobre secondary", "#2A211D", "#EDE5DD"],
      ["muted-foreground sobre background", "#675950", "#F9F6F2"],
      ["muted-foreground sobre muted", "#675950", "#F4EEE8"],
      ["accent-foreground sobre accent", "#2A211D", "#D9B69A"],
      ["destructive-foreground sobre destructive", "#FFFFFF", "#A62D32"],
      ["destructive sobre destructive-surface", "#A62D32", "#FCEEEF"],
      ["success sobre success-surface", "#23634A", "#EBF5F0"],
      ["warning sobre warning-surface", "#89570B", "#FDF4E6"],
      ["info sobre info-surface", "#255D82", "#ECF4FA"],
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${label} (${fg} em ${bg})`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
