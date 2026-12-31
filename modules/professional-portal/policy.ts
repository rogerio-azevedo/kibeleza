import type { PermissionCode, RoleCode } from "@/modules/authorization/permissions";

/** Only use the dedicated shell when no other operational privilege is present. */
export function isProfessionalPortalOnly(scope: {permissions: readonly PermissionCode[]; roles: readonly RoleCode[]}) {
  const ownPermissions = new Set<PermissionCode>(["operations:view", "schedule:view_own", "schedule:book_own", "profile:view_own", "commissions:view_own"]);
  return scope.roles.includes("profissional") && scope.roles.every(role => role === "profissional") &&
    scope.permissions.includes("schedule:view_own") && scope.permissions.every(permission => ownPermissions.has(permission));
}
