import { BRAND } from "./brand";

export function buildInviteUrl(invitePath: string, origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const cleanPath = invitePath.startsWith("/") ? invitePath : `/${invitePath}`;
  return `${cleanOrigin}${cleanPath}`;
}

export function buildInviteShareMessage(params: {
  organizationName: string;
  locationName?: string | null;
  roleName: string;
  inviteUrl: string;
}): string {
  const lines = [
    `Olá! Você recebeu um convite para acessar o ${BRAND.name}.`,
    "",
    `Salão: ${params.organizationName}`,
  ];

  if (params.locationName) {
    lines.push(`Unidade: ${params.locationName}`);
  }

  lines.push(
    `Perfil: ${params.roleName}`,
    "",
    "Acesse o link abaixo para ativar seu acesso (uso único):",
    params.inviteUrl,
  );

  return lines.join("\n");
}

export function buildWhatsAppShareUrl(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
