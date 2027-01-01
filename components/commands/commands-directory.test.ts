import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { CUSTOM_PROFILE_PERMISSION_GROUPS } from "@/modules/authorization/permissions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/actions/commands", () => ({ openCommandAction: vi.fn() }));
vi.mock("@/components/ui/sheet", () => ({ Sheet: () => null }));

import { CommandsDirectory } from "./commands-directory";

const defaultProps: ComponentProps<typeof CommandsDirectory> = {
  organizationSlug: "salon-test", locationSlug: "matriz", locationName: "Matriz", locationTimezone: "America/Cuiaba", todayIso: "2026-12-31",
  isOwnOnly: false, ownProfessionalFound: false, ownItems: [],
  period: {mode:"month",from:"2026-12-01",to:"2026-12-31"},
  currentMonth: {mode:"month",from:"2026-12-01",to:"2026-12-31"},
  filters: {}, professionals: [], canManageCommands: true, canManageCustomers: true,
  data: {
    total:1,page:1,pageSize:25,totalPages:1,
    counts:{all:1,open:1,ready_for_payment:0,closed:0,cancelled:0,refunded:0},
    professionalOptions:[],
    items:[{
      id:"cmd-synthetic",commandNumber:123,legacyCommandCode:"456",locationId:"unit",locationName:"Matriz",customerProfileId:"customer",customerName:"Cliente Sintético",
      customerPhoneDisplay:null,originType:"walk_in",status:"open",financialStatus:"pending",openedAt:"2026-12-31T12:00:00Z",
      readyAt:null,closedAt:null,cancelledAt:null,attendantName:null,activeItemsCount:1,unperformedServicesCount:0,
      professionalNames:["Profissional Sintético"],subtotalServicesCents:9000,subtotalProductsCents:0,subtotalTipsCents:0,
      itemDiscountsCents:0,globalDiscountCents:0,grossSubtotalCents:9000,totalDiscountCents:0,netTotalCents:9000,version:1,
    }],
  },
};

describe("Comandas — listagem única e catálogo no menu Produtos", () => {
  it("distingue comanda estornada da encerrada e oferece filtro próprio", () => {
    const original=defaultProps.data.items[0];
    const html=renderToStaticMarkup(createElement(CommandsDirectory,{...defaultProps,data:{...defaultProps.data,items:[{...original,status:"closed",financialStatus:"refunded"}],counts:{all:1,open:0,ready_for_payment:0,closed:0,cancelled:0,refunded:1}}}));
    expect(html).toContain('value="refunded"');
    expect(html).toContain('Estornadas (1)');
    expect(html).toMatch(/>Estornada<\//);
    expect(html).not.toMatch(/>Encerrada<\//);
  });
  it("renderiza somente uma tabela responsiva, filtros e ação principal; não renderiza abas, catálogo ou cards duplicados", () => {
    const html=renderToStaticMarkup(createElement(CommandsDirectory,defaultProps));
    expect(html.match(/<table[\s>]/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Lista de comandas"');
    expect(html).toContain("table-fixed md:table-auto");
    expect(html).toContain("Cliente Sintético");
    expect(html).toContain("/comandas/cmd-synthetic");
    expect(html).toContain('name="busca"');
    expect(html).toContain('name="situacao"');
    expect(html).toContain('name="periodo"');
    expect(html).toContain('name="profissional"');
    expect(html).toContain("Nova comanda");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("Produtos de venda");
    expect(html).not.toContain("Novo produto");
    expect(html).not.toContain("Exibindo:");
    expect(html.match(/aria-label="Paginação e densidade da lista de comandas"/g)).toHaveLength(1);
  });

  it("mantém consulta read-only sem CTA e restaura filtros sem cadastro de produtos", () => {
    const html=renderToStaticMarkup(createElement(CommandsDirectory,{...defaultProps,canManageCommands:false,filters:{search:"Cliente"}}));
    expect(html).not.toContain("Nova comanda");
    expect(html).toContain("Limpar filtros e restaurar mês atual");
    expect(html).toContain('aria-label="Lista de comandas"');
  });

  it("mantém as permissões de produtos na seção Produtos/Custos/Estoque, não em Comandas",()=>{
    const command= CUSTOM_PROFILE_PERMISSION_GROUPS.find(g=>g.id==="comandas")!;
    const products= CUSTOM_PROFILE_PERMISSION_GROUPS.find(g=>g.id==="estoque")!;
    expect(command.permissions.map(p=>p.code)).not.toContain("products:manage");
    expect(products.permissions.map(p=>p.code)).toContain("products:manage");
    expect(products.permissions.map(p=>p.code)).toContain("products:view");
  });
});
