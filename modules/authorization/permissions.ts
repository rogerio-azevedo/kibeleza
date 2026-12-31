export const ROLE_CODES = [
  "proprietario",
  "gestor",
  "recepcionista",
  "profissional",
] as const;

export type RoleCode = (typeof ROLE_CODES)[number];

export const PERMISSION_CODES = [
  "org:view",
  "org:manage",
  "locations:view",
  "locations:manage",
  "operations:view",
  "memberships:view",
  "memberships:manage",
  "invitations:view",
  "invitations:manage",
  "audit:view",
  "clients:view",
  "clients:manage",
  "commercial_conditions:manage",
  "team:view",
  "team:manage",
  "services:view",
  "services:manage",
  "compensation:view",
  "schedule:view",
  "schedule:manage",
  "schedule:view_own",
  "schedule:book_own",
  "commands:view",
  "commands:view_own",
  "commands:manage",
  "commands:discount",
  "commands:cancel",
  "products:view",
  "products:manage",
  "products:cost_view",
  "inventory:view",
  "inventory:manage",
  "inventory:consume",
  "payments:config_view",
  "payments:config_manage",
  "payments:record",
  "payments:credit_sale",
  "payments:reverse",
  "commands:close",
  "commands:refund",
  "cash:operate",
  "cash:manage",
  "finance:view",
  "finance:manage",
  "finance:transfer",
  "commissions:view_own",
  "commissions:view_all",
  "commissions:rules_manage",
  "commissions:payout_manage",
  "commissions:adjust",
  "fiscal:view",
  "fiscal:issuers_manage",
  "fiscal:tax_config_manage",
  "fiscal:emit",
  "fiscal:reprocess",
  "fiscal:cancel",
  "migrations:view",
  "migrations:manage",
  "profile:view_own",
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export const ROLE_LABELS: Record<RoleCode, string> = {
  proprietario: "Proprietário",
  gestor: "Gestor",
  recepcionista: "Recepcionista",
  profissional: "Profissional",
};

export const ROLE_DESCRIPTIONS: Record<RoleCode, string> = {
  proprietario:
    "Administração da organização e das unidades explicitamente concedidas; pode convidar gestores e equipe.",
  gestor:
    "Opera unidade(s) delegadas, equipe e convites operacionais dentro do escopo autorizado.",
  recepcionista:
    "Operação de recepção, clientes e agenda operacional sem administração de permissões nem acesso a remuneração.",
  profissional:
    "Agenda, agendamentos próprios e comissões próprias, sem acesso geral a clientes, equipe ou financeiro.",
};

export const ROLE_HIERARCHY: Record<RoleCode, number> = {
  proprietario: 100,
  gestor: 60,
  recepcionista: 30,
  profissional: 20,
};

export const ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  proprietario: [
    "org:view",
    "org:manage",
    "locations:view",
    "locations:manage",
    "operations:view",
    "memberships:view",
    "memberships:manage",
    "invitations:view",
    "invitations:manage",
    "audit:view",
    "clients:view",
    "clients:manage",
    "commercial_conditions:manage",
    "team:view",
    "team:manage",
    "services:view",
    "services:manage",
    "compensation:view",
    "schedule:view",
    "schedule:manage",
    "commands:view",
    "commands:manage",
    "commands:discount",
    "commands:cancel",
    "products:view",
    "products:manage",
    "products:cost_view",
    "inventory:view",
    "inventory:manage",
    "inventory:consume",
    "payments:config_view",
    "payments:config_manage",
    "payments:record",
    "payments:credit_sale",
    "payments:reverse",
    "commands:close",
    "commands:refund",
    "cash:operate",
    "cash:manage",
    "finance:view",
    "finance:manage",
    "finance:transfer",
    "commissions:view_own",
    "commissions:view_all",
    "commissions:rules_manage",
    "commissions:payout_manage",
    "commissions:adjust",
    "fiscal:view",
    "fiscal:issuers_manage",
    "fiscal:tax_config_manage",
    "fiscal:emit",
    "fiscal:reprocess",
    "fiscal:cancel",
    "migrations:view",
    "migrations:manage",
    "profile:view_own",
  ],
  gestor: [
    "locations:view",
    "operations:view",
    "memberships:view",
    "memberships:manage",
    "invitations:view",
    "invitations:manage",
    "audit:view",
    "clients:view",
    "clients:manage",
    "commercial_conditions:manage",
    "team:view",
    "team:manage",
    "services:view",
    "services:manage",
    "schedule:view",
    "schedule:manage",
    "commands:view",
    "commands:manage",
    "commands:discount",
    "commands:cancel",
    "products:view",
    "products:manage",
    "products:cost_view",
    "inventory:view",
    "inventory:manage",
    "inventory:consume",
    "payments:config_view",
    "payments:config_manage",
    "payments:record",
    "payments:credit_sale",
    "payments:reverse",
    "commands:close",
    "commands:refund",
    "cash:operate",
    "cash:manage",
    "finance:view",
    "finance:manage",
    "finance:transfer",
    "commissions:view_all",
    "commissions:rules_manage",
    "commissions:payout_manage",
    "commissions:adjust",
    "fiscal:view",
    "fiscal:tax_config_manage",
    "fiscal:emit",
    "fiscal:reprocess",
    "fiscal:cancel",
    "profile:view_own",
  ],
  recepcionista: [
    "operations:view",
    "clients:view",
    "clients:manage",
    "services:view",
    "schedule:view",
    "schedule:manage",
    "commands:view",
    "commands:manage",
    "commands:discount",
    "commands:cancel",
    "products:view",
    "inventory:consume",
    "payments:record",
    "commands:close",
    "cash:operate",
    "fiscal:emit",
    "profile:view_own",
  ],
  profissional: ["operations:view", "schedule:view_own", "schedule:book_own", "commissions:view_own", "profile:view_own"],
};

export const ORGANIZATION_SCOPE_PERMISSIONS: ReadonlySet<PermissionCode> =
  new Set<PermissionCode>([
    "org:view",
    "org:manage",
    "locations:view",
    "locations:manage",
    "memberships:view",
    "memberships:manage",
    "invitations:view",
    "invitations:manage",
    "audit:view",
    "compensation:view",
    "migrations:view",
    "migrations:manage",
  ]);

export const LOCATION_SCOPE_PERMISSIONS: ReadonlySet<PermissionCode> =
  new Set<PermissionCode>([
    "locations:view",
    "operations:view",
    "memberships:view",
    "memberships:manage",
    "invitations:view",
    "invitations:manage",
    "audit:view",
    "clients:view",
    "clients:manage",
    "commercial_conditions:manage",
    "team:view",
    "team:manage",
    "services:view",
    "services:manage",
    "compensation:view",
    "schedule:view",
    "schedule:manage",
    "schedule:view_own",
    "schedule:book_own",
    "commands:view",
    "commands:view_own",
    "commands:manage",
    "commands:discount",
    "commands:cancel",
    "products:view",
    "products:manage",
    "products:cost_view",
    "inventory:view",
    "inventory:manage",
    "inventory:consume",
    "payments:config_view",
    "payments:config_manage",
    "payments:record",
    "payments:credit_sale",
    "payments:reverse",
    "commands:close",
    "commands:refund",
    "cash:operate",
    "cash:manage",
    "finance:view",
    "finance:manage",
    "finance:transfer",
    "commissions:view_own",
    "commissions:view_all",
    "commissions:rules_manage",
    "commissions:payout_manage",
    "commissions:adjust",
    "fiscal:view",
    "fiscal:issuers_manage",
    "fiscal:tax_config_manage",
    "fiscal:emit",
    "fiscal:reprocess",
    "fiscal:cancel",
    "migrations:view",
    "migrations:manage",
    "profile:view_own",
  ]);

/**
 * Papéis que cada papel pode delegar via convite na unidade.
 * Impede autoatribuição e ampliação de privilégios:
 * - Proprietário pode convidar Gestor, Recepcionista e Profissional.
 * - Gestor pode convidar apenas Recepcionista e Profissional na(s) unidade(s) onde opera.
 * - Recepcionista e Profissional não podem emitir convites.
 */
export const DELEGABLE_LOCATION_ROLES: Record<RoleCode, readonly RoleCode[]> = {
  proprietario: ["gestor", "recepcionista", "profissional"],
  gestor: ["recepcionista", "profissional"],
  recepcionista: [],
  profissional: [],
};

export function isRoleCode(value: string): value is RoleCode {
  return (ROLE_CODES as readonly string[]).includes(value);
}

export function isPermissionCode(value: string): value is PermissionCode {
  return (PERMISSION_CODES as readonly string[]).includes(value);
}

export function getHighestRoleRank(roles: readonly RoleCode[]): number {
  return roles.reduce(
    (highest, role) => Math.max(highest, ROLE_HIERARCHY[role]),
    0,
  );
}

export function getDelegableLocationRoles(
  issuerRoles: readonly RoleCode[],
  issuerPermissions: readonly PermissionCode[],
): RoleCode[] {
  if (!issuerPermissions.includes("invitations:manage")) {
    return [];
  }

  const allowed = new Set<RoleCode>();
  for (const issuerRole of issuerRoles) {
    for (const candidate of DELEGABLE_LOCATION_ROLES[issuerRole]) {
      if (
        canDelegateLocationRole({
          issuerRoles,
          issuerPermissions,
          targetRole: candidate,
        })
      ) {
        allowed.add(candidate);
      }
    }
  }

  return Array.from(allowed);
}

export function canDelegateLocationRole(params: {
  issuerRoles: readonly RoleCode[];
  issuerPermissions: readonly PermissionCode[];
  targetRole: RoleCode;
}): boolean {
  const { issuerRoles, issuerPermissions, targetRole } = params;

  if (!issuerPermissions.includes("invitations:manage")) {
    return false;
  }

  // Nenhum convite operacional de unidade pode conceder papel de Proprietário.
  if (targetRole === "proprietario") {
    return false;
  }

  const allowedByAnyRole = issuerRoles.some((role) =>
    DELEGABLE_LOCATION_ROLES[role].includes(targetRole),
  );
  if (!allowedByAnyRole) {
    return false;
  }

  // Regra estrita de não-ampliação: o emissor precisa possuir todas as permissões
  // efetivas do papel alvo no escopo da unidade (exceto permissões próprias restritas).
  const issuerPermSet = new Set(issuerPermissions);
  const targetPerms = ROLE_PERMISSIONS[targetRole].filter(
    (perm) =>
      LOCATION_SCOPE_PERMISSIONS.has(perm) &&
      perm !== "schedule:view_own" &&
      !(perm === "schedule:book_own" && issuerPermissions.includes("schedule:manage")) &&
      !(perm === "commissions:view_own" && issuerPermissions.includes("commissions:view_all")) &&
      perm !== "commands:view_own" &&
      perm !== "profile:view_own",
  );

  return targetPerms.every((perm) => issuerPermSet.has(perm));
}

export const RESERVED_ROLE_SLUGS: ReadonlySet<string> = new Set([
  ...ROLE_CODES,
  "superadmin",
  "admin",
  "administrador",
  "plataforma",
]);

export type PermissionCatalogGroup = {
  id: string;
  label: string;
  description: string;
  permissions: Array<{
    code: PermissionCode;
    label: string;
    description: string;
  }>;
};

/**
 * Permissões operacionais atualmente implementadas e delegáveis em perfis
 * personalizáveis de unidade.
 * - Exclui explicitamente administração organizacional (`org:*`, `locations:*`),
 *   delegação de acessos (`memberships:manage`, `invitations:manage`),
 *   remuneração (`compensation:view`) e módulos ainda não habilitados.
 */
export const CUSTOM_PROFILE_PERMISSION_GROUPS: readonly PermissionCatalogGroup[] =
  [
    {
      id: "clientes",
      label: "Clientes",
      description: "Consulta e manutenção da base de clientes do salão.",
      permissions: [
        {
          code: "clients:view",
          label: "Visualizar clientes",
          description: "Permite buscar e abrir fichas de clientes do salão.",
        },
        {
          code: "clients:manage",
          label: "Cadastrar e editar clientes",
          description:
            "Permite cadastrar, editar, inativar/reativar e registrar consentimentos.",
        },
      ],
    },
    {
      id: "equipe",
      label: "Equipe e profissionais",
      description:
        "Consulta e gestão cadastral de colaboradores e profissionais (sem remuneração).",
      permissions: [
        {
          code: "team:view",
          label: "Visualizar equipe e profissionais",
          description:
            "Permite consultar a equipe vinculada e profissionais habilitados.",
        },
        {
          code: "team:manage",
          label: "Gerenciar equipe e profissionais",
          description:
            "Permite cadastrar, editar, vincular unidades e inativar colaboradores/profissionais.",
        },
      ],
    },
    {
      id: "servicos",
      label: "Serviços e disponibilidade",
      description:
        "Catálogo de serviços, habilitações e grades de horários de atendimento.",
      permissions: [
        {
          code: "services:view",
          label: "Visualizar serviços e disponibilidade",
          description:
            "Permite consultar catálogo, preços, durações e horários livres.",
        },
        {
          code: "services:manage",
          label: "Gerenciar serviços e horários",
          description:
            "Permite editar catálogo, habilitar profissionais e configurar grades/exceções.",
        },
      ],
    },
    {
      id: "agenda",
      label: "Agenda e agendamentos",
      description:
        "Consulta e operação diária de agendamentos da unidade (sem caixa ou remuneração).",
      permissions: [
        {
          code: "schedule:view",
          label: "Visualizar agenda da unidade",
          description:
            "Permite visualizar colunas de profissionais, horários livres e agendamentos da unidade.",
        },
        {
          code: "schedule:manage",
          label: "Agendar, remarcar e cancelar atendimentos",
          description:
            "Permite operar a agenda de recepção e atualizar status dos atendimentos.",
        },
        {
          code: "schedule:view_own",
          label: "Visualizar somente a própria agenda",
          description:
            "Restringe a visualização aos agendamentos vinculados ao próprio perfil profissional.",
        },
      ],
    },
    {
      id: "comandas",
      label: "Comandas",
      description:
        "Abertura e edição de comandas e ajustes autorizados (sem remuneração).",
      permissions: [
        {
          code: "commands:view",
          label: "Visualizar comandas da unidade",
          description:
            "Permite consultar comandas abertas, prontas, encerradas e histórico de atendimento.",
        },
        {
          code: "commands:view_own",
          label: "Visualizar somente itens próprios realizados",
          description:
            "Permite ao profissional autorizado ver apenas seus próprios itens de serviço/gorjeta.",
        },
        {
          code: "commands:manage",
          label: "Abrir e editar comandas",
          description:
            "Permite abrir comandas pela agenda ou avulsas, agrupar agendamentos e lançar serviços, produtos e gorjetas.",
        },
        {
          code: "commands:discount",
          label: "Aplicar descontos e ajustes de preço",
          description:
            "Permite conceder descontos por item ou globais e ajustar preços com motivo auditado.",
        },
        {
          code: "commands:cancel",
          label: "Cancelar comandas abertas",
          description:
            "Permite cancelar comandas ainda não encerradas mediante motivo obrigatório.",
        },
      ],
    },
    {
      id: "estoque",
      label: "Produtos, custos e estoque",
      description:
        "Separação entre visualização de custo/margem, consumo interno de materiais e administração de estoque por unidade.",
      permissions: [
        {
          code: "products:view",
          label: "Visualizar catálogo de produtos",
          description:
            "Permite consultar o catálogo de produtos do salão.",
        },
        {
          code: "products:manage",
          label: "Gerenciar catálogo de produtos",
          description:
            "Permite cadastrar, editar e inativar produtos do salão.",
        },
        {
          code: "products:cost_view",
          label: "Visualizar custo e margem de produtos",
          description:
            "Permite consultar custo de referência, custo médio ponderado, margem e custo estimado de consumo.",
        },
        {
          code: "inventory:view",
          label: "Visualizar estoque e histórico de movimentos",
          description:
            "Permite acompanhar saldos, alertas de mínimo e trilha de entradas e saídas da unidade.",
        },
        {
          code: "inventory:manage",
          label: "Administrar estoque, entradas, transferências e inventário",
          description:
            "Permite lançar saldo inicial, compras, transferências entre unidades autorizadas, devoluções físicas, perdas e aprovar recontagens.",
        },
        {
          code: "inventory:consume",
          label: "Registrar consumo interno de material em atendimentos",
          description:
            "Permite lançar consumo fracionado de material usado no serviço sem faturar ao cliente.",
        },
      ],
    },
    {
      id: "pagamentos",
      label: "Pagamentos e meios aceitos",
      description:
        "Separação entre configuração gerencial de meios/taxas e lançamento operacional na comanda.",
      permissions: [
        {
          code: "payments:record",
          label: "Registrar pagamentos na comanda",
          description:
            "Permite lançar pagamentos divididos, calcular troco em dinheiro e remover lançamentos pendentes.",
        },
        {
          code: "payments:credit_sale",
          label: "Autorizar pagamento a prazo",
          description:
            "Permite registrar saldo a prazo / conta a receber com vencimento explícito.",
        },
        {
          code: "payments:reverse",
          label: "Estornar pagamentos lançados",
          description:
            "Permite estornar lançamentos de pagamento com motivo auditado preservando histórico.",
        },
        {
          code: "payments:config_view",
          label: "Consultar configuração de meios e taxas",
          description:
            "Permite consultar meios aceitos, bandeiras, prazos e regras de taxa da unidade.",
        },
        {
          code: "payments:config_manage",
          label: "Gerenciar meios, bandeiras e taxas",
          description:
            "Permite criar, alterar e inativar meios de pagamento e regras de taxa/parcelamento.",
        },
      ],
    },
    {
      id: "caixa_financeiro",
      label: "Caixa, fechamento e contas financeiras",
      description:
        "Operação de turno de caixa, fechamento atômico de comandas, estornos, contas a receber/pagar e transferências.",
      permissions: [
        {
          code: "commands:close",
          label: "Fechar comandas (checkout atômico)",
          description:
            "Permite finalizar comandas com pagamentos integralmente destinados.",
        },
        {
          code: "commands:refund",
          label: "Estornar comandas encerradas",
          description:
            "Permite registrar estorno compensatório de comanda encerrada com motivo obrigatório.",
        },
        {
          code: "cash:operate",
          label: "Operar caixa da unidade",
          description:
            "Permite abrir/fechar turno de caixa, registrar sangrias e suprimentos do caixa físico.",
        },
        {
          code: "cash:manage",
          label: "Gerenciar turnos e divergências de caixa",
          description:
            "Permite consultar histórico completo de turnos, relatórios por meio e divergências.",
        },
        {
          code: "finance:view",
          label: "Visualizar contas financeiras, a receber e a pagar",
          description:
            "Permite consultar saldos bancários/carteiras, contas a receber e contas a pagar da unidade.",
        },
        {
          code: "finance:manage",
          label: "Gerenciar contas, despesas e liquidações manuais",
          description:
            "Permite criar contas financeiras, registrar despesas e dar baixa manual em títulos.",
        },
        {
          code: "finance:transfer",
          label: "Registrar transferências entre contas",
          description:
            "Permite transferir saldo entre contas com lançamentos espelhados (sem duplicar receita).",
        },
      ],
    },
    {
      id: "comissoes",
      label: "Comissões e repasses",
      description:
        "Regras de comissão, visão individual ou gerencial, ajustes compensatórios e baixa manual de repasses.",
      permissions: [
        {
          code: "commissions:view_own",
          label: "Visualizar própria comissão e gorjetas",
          description:
            "Permite ao profissional consultar exclusivamente os próprios lançamentos de comissão e gorjetas.",
        },
        {
          code: "commissions:view_all",
          label: "Visualizar comissões de toda a equipe",
          description:
            "Permite consultar relatórios consolidados, regras ativas e repasses da unidade.",
        },
        {
          code: "commissions:rules_manage",
          label: "Configurar regras e política de comissão",
          description:
            "Permite definir comissão padrão, exceções, base de cálculo e política de reconhecimento.",
        },
        {
          code: "commissions:payout_manage",
          label: "Registrar repasses e baixas manuais",
          description:
            "Permite aprovar e dar baixa manual em comissões devidas e gorjetas (sem transferências externas).",
        },
        {
          code: "commissions:adjust",
          label: "Registrar ajustes compensatórios de comissão",
          description:
            "Permite lançar ajustes compensatórios com motivo obrigatório preservando o snapshot original.",
        },
      ],
    },
    {
      id: "fiscal",
      label: "Faturamento fiscal e notas",
      description:
        "Permissões granulares de consulta fiscal, tributação, solicitação de emissão, reprocessamento e cancelamento (certificado A1 restrito ao proprietário).",
      permissions: [
        {
          code: "fiscal:view",
          label: "Visualizar central fiscal, XML e PDF",
          description:
            "Permite consultar fila fiscal, documentos emitidos, pendências e baixar XML/DANFSe/DANFE da unidade.",
        },
        {
          code: "fiscal:tax_config_manage",
          label: "Configurar perfis tributários de serviços e produtos",
          description:
            "Permite configurar CNAE, cTribNac, NBS, ISS, IBS/CBS, NCM, CEST, CFOP e CSOSN.",
        },
        {
          code: "fiscal:emit",
          label: "Solicitar emissão fiscal no fechamento",
          description:
            "Permite disparar fila fiscal de NFS-e / NFC-e / NF-e na comanda quando habilitada no emissor.",
        },
        {
          code: "fiscal:reprocess",
          label: "Consultar autoridade e reprocessar pendências fiscais",
          description:
            "Permite consultar situação, corrigir dados tratáveis e reenviar documentos rejeitados sem duplicar venda.",
        },
        {
          code: "fiscal:cancel",
          label: "Solicitar cancelamento de documentos fiscais",
          description:
            "Permite solicitar cancelamento formal com motivo obrigatório junto à autoridade fiscal.",
        },
      ],
    },
    {
      id: "acessos_leitura",
      label: "Consulta de acessos e auditoria",
      description:
        "Permissões somente leitura; nunca concede criação ou revogação de contas/convites.",
      permissions: [
        {
          code: "memberships:view",
          label: "Visualizar vínculos da unidade",
          description:
            "Permite ver quem possui acesso ativo na unidade (somente leitura).",
        },
        {
          code: "invitations:view",
          label: "Visualizar convites da unidade",
          description:
            "Permite consultar convites emitidos (sem emitir ou revogar).",
        },
        {
          code: "audit:view",
          label: "Visualizar auditoria operacional",
          description:
            "Permite consultar eventos recentes registrados no salão.",
        },
      ],
    },
  ];

export const ALLOWED_CUSTOM_PROFILE_PERMISSIONS: ReadonlySet<PermissionCode> =
  new Set<PermissionCode>([
    "operations:view",
    "profile:view_own",
    ...CUSTOM_PROFILE_PERMISSION_GROUPS.flatMap((group) =>
      group.permissions.map((perm) => perm.code),
    ),
  ]);

export function isReservedRoleSlug(slug: string): boolean {
  return RESERVED_ROLE_SLUGS.has(slug.trim().toLowerCase());
}

export function canRevokeTargetRoles(params: {
  actorRoles: readonly RoleCode[];
  actorPermissions: readonly PermissionCode[];
  targetRoles: readonly RoleCode[];
}): boolean {
  if (!params.actorPermissions.includes("memberships:manage")) {
    return false;
  }

  const actorRank = getHighestRoleRank(params.actorRoles);
  const targetRank = getHighestRoleRank(params.targetRoles);

  // Não permite revogar alguém com papel superior ou igual se não for proprietário.
  if (targetRank >= actorRank) {
    return false;
  }

  return true;
}
