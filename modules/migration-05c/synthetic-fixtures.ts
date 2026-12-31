import crypto from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  customerProfiles,
  legacyEntityMappings,
  legacyMigrationBatches,
  locations,
  organizations,
  persons,
  professionalProfiles,
  services,
  staffLocationLinks,
  staffMembers,
} from "@/db/schema";
import { normalizeSearchText } from "@/lib/br-format";
import type { Migration05CDb } from "./engine-db";

/**
 * Fixtures 100% SINTÉTICOS e equivalentes em cardinalidade e anomalias à coleta
 * real 05C (31/12/2026) — ZERO dado pessoal real de clientes ou equipe:
 * - 5 tipos oficiais de pagamento (Crédito, Débito, Desconto de Comissão, Dinheiro, PIX)
 * - 22 profissionais ativos (17 com exatamente 96 jornadas semanais; 5 vazios: Admin, Recepção, Contabilidade, Apoio, Financeiro)
 * - 126 serviços (incluindo 4 com comissão 100%, 3 com comissão em branco, serviços internos não agendáveis e MANICURE)
 * - 597/597 vínculos profissional × serviço mapeados por IDs oficiais sintéticos, único override explícito 60% (MANICURE), demais 596 em branco
 * - 37 registros únicos na agenda de quinta-feira 2026-12-31 com offset -03:00 na fonte (hora de parede America/Cuiaba):
 *   - 31 agendamentos + 6 bloqueios reais
 *   - 22 clientes distintos, 14 serviços distintos, 9 recursos/profissionais distintos
 *   - 23 comandas associadas (incluindo itens e referências de pacote)
 *   - 3 agendamentos fora da jornada semanal + 3 pares sobrepostos (5 registros)
 *   - 31/31 vínculos profissional × serviço comprovados (0 exceções de vínculo)
 */

export type Synthetic05CFixtureBundle = {
  paymentTypesJson: Record<string, unknown>;
  schedulesJson: Record<string, unknown>;
  habilitacoesJson: Record<string, unknown>;
  agendaJson: Record<string, unknown>;
  preflightRefJson: Record<string, unknown>;
  servicesCommissionsJson: Record<string, unknown>;
  catalogMeta: {
    customers: Array<{ legacyId: string; fullName: string; phoneE164: string }>;
    professionals: Array<{
      legacyId: string;
      fullName: string;
      displayName: string;
      roleLabel: string;
      hasSchedule: boolean;
    }>;
    services: Array<{
      legacyId: string;
      name: string;
      durationMinutes: number;
      priceCents: number;
      commissionBps: number | null;
      commissionWasEmpty: boolean;
      isInternal: boolean;
    }>;
    canaryPiiStrings: string[];
  };
};

export function buildSynthetic05CFixtures(): Synthetic05CFixtureBundle {
  // 1) 22 profissionais sintéticos (IDs 9001..9022):
  //    - 9001..9017: 17 profissionais com 96 jornadas semanais (14*6 + 3*4 = 84 + 12 = 96!)
  //    - 9018..9022: 5 perfis sem jornada (Admin, Recepção, Contabilidade, Apoio, Financeiro)
  const nonSchedRoles = [
    "Administracao Sintetica",
    "Recepcao Sintetica",
    "Contabilidade Sintetica",
    "Apoio Interno Sintetico",
    "Financeiro Sintetico",
  ];
  const profs = Array.from({ length: 22 }, (_, idx) => {
    const num = idx + 1;
    const legacyId = String(9000 + num);
    const hasSchedule = idx < 17;
    const roleLabel = hasSchedule
      ? idx === 0
        ? "Manicure"
        : idx < 8
          ? "Cabeleireira"
          : "Especialista"
      : nonSchedRoles[idx - 17]!;
    return {
      legacyId,
      fullName: `Profissional Sintetico ${String(num).padStart(2, "0")} ${roleLabel}`,
      displayName: `Prof. Sintetica ${String(num).padStart(2, "0")}`,
      roleLabel,
      hasSchedule,
    };
  });

  // 2) 126 serviços sintéticos (IDs 8001..8126):
  //    - 8001 = MANICURE (único override 60% para prof 9001)
  //    - 8120..8123 = 4 serviços com comissão 100% (devem ficar retidos em staging!)
  //    - 8124..8126 = 3 serviços com comissão em branco (não viram 0%!)
  //    - 8115..8119 = serviços internos (preservar bookable = false!)
  const svcList = Array.from({ length: 126 }, (_, idx) => {
    const num = idx + 1;
    const legacyId = String(8000 + num);
    const isManicure = num === 1;
    const is100 = num >= 120 && num <= 123;
    const isBlank = num >= 124 && num <= 126;
    const isInternal = num >= 115 && num <= 119;
    const name = isManicure
      ? "MANICURE"
      : isInternal
        ? `Uso Interno Sintetico ${num}`
        : `Servico Sintetico ${String(num).padStart(3, "0")}`;
    return {
      legacyId,
      name,
      durationMinutes: num % 3 === 0 ? 45 : num % 2 === 0 ? 60 : 30,
      priceCents: 4500 + (num % 10) * 1500,
      commissionBps: isBlank ? null : is100 ? 10000 : num % 2 === 0 ? 5000 : 4000,
      commissionWasEmpty: isBlank,
      isInternal,
    };
  });

  // 3) 22 clientes sintéticos (IDs 7001..7022)
  const customers = Array.from({ length: 22 }, (_, idx) => {
    const num = idx + 1;
    return {
      legacyId: String(7000 + num),
      fullName: `Cliente Ficticio ${String(num).padStart(2, "0")} Exemplo`,
      phoneE164: `+556599900${String(1000 + num)}`,
    };
  });

  // 4) 5 tipos oficiais de pagamento (zero taxas/prazos/bandeiras inventadas)
  const paymentTypesJson = {
    captured_at: "2026-12-31T05:30:00-04:00",
    source: "appbeleza_ui_sintetico",
    tipos_pagamento: [
      { id: "1", nome: "Cartão de Crédito", bandeiras: [] },
      { id: "2", nome: "Cartão de Débito", bandeiras: [] },
      { id: "3", nome: "Desconto de Comissão" },
      { id: "4", nome: "Dinheiro" },
      { id: "5", nome: "PIX" },
    ],
  };

  // 5) Jornadas semanais: 22 profissionais (17 com EXATAMENTE 96 jornadas, 5 vazios)
  //    - 14 profissionais (9001..9014) trabalham 6 dias (Seg..Sáb) = 84 entradas
  //      (Quinta-feira = dia 4 -> 08:00 às 18:00, com intervalo almoço 12:00-13:00 nos ímpares)
  //    - 3 profissionais (9015..9017) trabalham 4 dias (Ter, Qua, Sex, Sáb — SEM quinta!) = 12 entradas
  //    Total = 84 + 12 = 96 entradas de jornada!
  //    - 5 profissionais (9018..9022) com `jornadas: []` (Admin, Recepção, Contabilidade, etc.)
  const sixDayNames = [
    "Segunda-feira",
    "Terça-feira",
    "Quarta-feira",
    "Quinta-feira",
    "Sexta-feira",
    "Sábado",
  ];
  const fourDayNamesNoThu = ["Terça-feira", "Quarta-feira", "Sexta-feira", "Sábado"];

  const schedulesJson = {
    captured_at: "2026-12-31T05:30:00-04:00",
    profissionais: profs.map((p, idx) => {
      if (!p.hasSchedule) {
        return {
          legacy_professional_id: p.legacyId,
          nome: p.fullName,
          jornadas: [],
        };
      }
      const days = idx < 14 ? sixDayNames : fourDayNamesNoThu;
      return {
        legacy_professional_id: p.legacyId,
        nome: p.fullName,
        jornadas: days.map((dia) => ({
          dia_semana: dia,
          ativo: true,
          inicio: "08:00",
          fim: "18:00",
          ...(idx % 2 === 1
            ? { intervalo_inicio: "12:00", intervalo_fim: "13:00" }
            : {}),
        })),
      };
    }),
  };

  // 6) Habilitações: exatamente 597/597 vínculos distribuídos pelos 22 profissionais!
  //    - Garantimos que os 9 recursos da agenda (9001..9008 + 9015) têm todos os 14 serviços (8001..8014) habilitados!
  //    - 17 profissionais * 33 serviços = 561 links
  //    - 4 profissionais (9018..9021) * 9 serviços = 36 links -> 561 + 36 = 597 links exatos!
  //    - Prof 9022 (Financeiro) = 0 links
  //    - Único override explícito: prof 9001 + serviço 8001 (MANICURE) = "60%"! Todos os demais 596 = "" (em branco)!
  const habilitacoesJson = {
    captured_at: "2026-12-31T08:11:00-04:00",
    profissionais: profs.map((p, idx) => {
      const count = idx < 17 ? 33 : idx < 21 ? 9 : 0;
      const servicos = [];
      for (let s = 0; s < count; s += 1) {
        const svc = svcList[s]!;
        const isTheSingleOverride = p.legacyId === "9001" && svc.legacyId === "8001";
        servicos.push({
          legacy_service_id: svc.legacyId,
          nome_servico: svc.name,
          comissao: isTheSingleOverride ? "60%" : "",
        });
      }
      return {
        legacy_professional_id: p.legacyId,
        nome: p.fullName,
        servicos,
      };
    }),
  };

  // 7) Agenda operacional de quinta-feira 2026-12-31 (offset -03:00 na fonte, parede Cuiabá):
  //    - 37 IDs únicos (AG31001..AG31031 = 31 agendamentos; BL31001..BL31006 = 6 bloqueios)
  //    - 22 clientes distintos (7001..7022)
  //    - 14 serviços distintos (8001..8014 — todos habilitados nos 9 recursos!)
  //    - 9 recursos/profissionais distintos: 9001..9008 (com jornada quinta 08:00-18:00) + 9015 (SEM jornada quinta!)
  //    - 23 comandas associadas distintas (CMD50001..CMD50023)
  //    - EXATAMENTE 3 agendamentos fora da jornada semanal:
  //        1) AG31001 (prof 9001, 07:00-07:45 — antes das 08:00!)
  //        2) AG31002 (prof 9002, 18:15-19:00 — depois das 18:00!)
  //        3) AG31003 (prof 9015, 10:00-11:00 — profissional sem jornada na quinta!)
  //    - EXATAMENTE 3 pares sobrepostos envolvendo EXATAMENTE 5 registros:
  //        - Par 1 + Par 2 (cadeia de 3 registros em prof 9003):
  //            AG31004 (09:00-10:00) sobrepõe AG31005 (09:30-10:30)
  //            AG31005 (09:30-10:30) sobrepõe AG31006 (10:00-11:00)
  //            (AG31004 termina às 10:00 e AG31006 inicia às 10:00 -> não se sobrepõem!)
  //            => 2 pares, 3 registros!
  //        - Par 3 (par independente em prof 9004):
  //            AG31007 (14:00-15:00) sobrepõe AG31008 (14:30-15:30)
  //            => +1 par, +2 registros!
  //        Total = 3 pares sobrepostos, 5 registros!
  //    - Todos os demais 23 agendamentos (AG31009..AG31031) dentro da jornada e sem sobreposição!
  //    - 6 bloqueios reais (BL31001..BL31006) em intervalos livres dos recursos!
  type ApptSpec = {
    id: string;
    profIdx: number; // index into resourceIds
    custIdx: number; // 0..21
    svcIdx: number; // 0..13
    startHHMM: string;
    endHHMM: string;
    status: string;
    confirmado: boolean;
    notes: string | null;
    commandCode: string | null;
    commandItemId: string | null;
    packageRef: string | null;
    bookingSource: string;
  };

  const resourceIds = [
    "9001", // 0 (par: 08-18 contínuo)
    "9002", // 1 (ímpar: 08-12, 13-18)
    "9003", // 2 (par: 08-18 contínuo)
    "9004", // 3 (ímpar: 08-12, 13-18)
    "9005", // 4 (par: 08-18 contínuo)
    "9006", // 5 (ímpar: 08-12, 13-18)
    "9007", // 6 (par: 08-18 contínuo)
    "9008", // 7 (ímpar: 08-12, 13-18)
    "9015", // 8 (SEM jornada na quinta!)
  ];

  const apptSpecs: ApptSpec[] = [
    // 3 fora da jornada semanal
    {
      id: "31001",
      profIdx: 0,
      custIdx: 0,
      svcIdx: 0,
      startHHMM: "07:00",
      endHHMM: "07:45",
      status: "Confirmado",
      confirmado: true,
      notes: "Atendimento antecipado combinado com recepcao",
      commandCode: "50001",
      commandItemId: "60001",
      packageRef: null,
      bookingSource: "Recepcao",
    },
    {
      id: "31002",
      profIdx: 1,
      custIdx: 1,
      svcIdx: 1,
      startHHMM: "18:15",
      endHHMM: "19:00",
      status: "Agendado",
      confirmado: true, // promove para confirmed!
      notes: "Encaixe fim de expediente 31/12",
      commandCode: "50002",
      commandItemId: "60002",
      packageRef: "PAC-2026-01",
      bookingSource: "Recepcao",
    },
    {
      id: "31003",
      profIdx: 8, // 9015 sem jornada quinta
      custIdx: 2,
      svcIdx: 2,
      startHHMM: "10:00",
      endHHMM: "11:00",
      status: "Agendado",
      confirmado: false,
      notes: "Plantao especial de vespera",
      commandCode: "50003",
      commandItemId: "60003",
      packageRef: null,
      bookingSource: "Profissional",
    },

    // 3 pares sobrepostos (5 registros): prof 9003 (cadeia 3) + prof 9004 (par 2)
    {
      id: "31004",
      profIdx: 2,
      custIdx: 3,
      svcIdx: 3,
      startHHMM: "09:00",
      endHHMM: "10:00",
      status: "Confirmado",
      confirmado: true,
      notes: "Tintura + pausa",
      commandCode: "50004",
      commandItemId: "60004",
      packageRef: null,
      bookingSource: "Recepcao",
    },
    {
      id: "31005",
      profIdx: 2,
      custIdx: 4,
      svcIdx: 4,
      startHHMM: "09:30",
      endHHMM: "10:30",
      status: "Agendado",
      confirmado: true,
      notes: "Encaixe durante tempo de acao",
      commandCode: "50005",
      commandItemId: "60005",
      packageRef: "PAC-2026-02",
      bookingSource: "Recepcao",
    },
    {
      id: "31006",
      profIdx: 2,
      custIdx: 5,
      svcIdx: 5,
      startHHMM: "10:00",
      endHHMM: "11:00",
      status: "Confirmado",
      confirmado: true,
      notes: null,
      commandCode: "50006",
      commandItemId: "60006",
      packageRef: null,
      bookingSource: "Online",
    },
    {
      id: "31007",
      profIdx: 3,
      custIdx: 6,
      svcIdx: 6,
      startHHMM: "14:00",
      endHHMM: "15:00",
      status: "Concluido",
      confirmado: true,
      notes: "Finalizado antes do corte",
      commandCode: "50007",
      commandItemId: "60007",
      packageRef: null,
      bookingSource: "Recepcao",
    },
    {
      id: "31008",
      profIdx: 3,
      custIdx: 7,
      svcIdx: 7,
      startHHMM: "14:30",
      endHHMM: "15:30",
      status: "Agendado",
      confirmado: false,
      notes: "Sobreposicao autorizada na recepcao",
      commandCode: "50008",
      commandItemId: "60008",
      packageRef: null,
      bookingSource: "Recepcao",
    },

    // Demais 23 agendamentos regulares dentro da jornada (AG31009..AG31031)
    { id: "31009", profIdx: 0, custIdx: 8, svcIdx: 8, startHHMM: "08:30", endHHMM: "09:15", status: "Confirmado", confirmado: true, notes: null, commandCode: "50009", commandItemId: "60009", packageRef: null, bookingSource: "Recepcao" },
    { id: "31010", profIdx: 0, custIdx: 9, svcIdx: 9, startHHMM: "09:30", endHHMM: "10:15", status: "Agendado", confirmado: false, notes: "Preferencia esmalte claro", commandCode: "50010", commandItemId: "60010", packageRef: null, bookingSource: "Recepcao" },
    { id: "31011", profIdx: 0, custIdx: 10, svcIdx: 10, startHHMM: "10:30", endHHMM: "11:30", status: "Confirmado", confirmado: true, notes: null, commandCode: "50011", commandItemId: "60011", packageRef: "PAC-2026-03", bookingSource: "Recepcao" },
    { id: "31012", profIdx: 0, custIdx: 11, svcIdx: 11, startHHMM: "14:00", endHHMM: "15:00", status: "Agendado", confirmado: false, notes: null, commandCode: "50012", commandItemId: "60012", packageRef: null, bookingSource: "Online" },
    { id: "31013", profIdx: 1, custIdx: 12, svcIdx: 12, startHHMM: "08:00", endHHMM: "09:00", status: "Concluido", confirmado: true, notes: null, commandCode: "50013", commandItemId: "60013", packageRef: null, bookingSource: "Recepcao" },
    { id: "31014", profIdx: 1, custIdx: 13, svcIdx: 13, startHHMM: "09:15", endHHMM: "10:00", status: "Confirmado", confirmado: true, notes: "Chegou no horario", commandCode: "50014", commandItemId: "60014", packageRef: null, bookingSource: "Recepcao" },
    { id: "31015", profIdx: 1, custIdx: 14, svcIdx: 0, startHHMM: "10:30", endHHMM: "11:15", status: "Agendado", confirmado: false, notes: null, commandCode: "50015", commandItemId: "60015", packageRef: null, bookingSource: "Recepcao" },
    { id: "31016", profIdx: 1, custIdx: 15, svcIdx: 1, startHHMM: "13:30", endHHMM: "14:30", status: "Confirmado", confirmado: true, notes: null, commandCode: "50016", commandItemId: "60016", packageRef: null, bookingSource: "Recepcao" },
    { id: "31017", profIdx: 2, custIdx: 16, svcIdx: 2, startHHMM: "13:00", endHHMM: "14:00", status: "Agendado", confirmado: false, notes: null, commandCode: "50017", commandItemId: "60017", packageRef: null, bookingSource: "Recepcao" },
    { id: "31018", profIdx: 2, custIdx: 17, svcIdx: 3, startHHMM: "14:30", endHHMM: "15:30", status: "Confirmado", confirmado: true, notes: null, commandCode: "50018", commandItemId: "60018", packageRef: null, bookingSource: "Recepcao" },
    { id: "31019", profIdx: 3, custIdx: 18, svcIdx: 4, startHHMM: "08:30", endHHMM: "09:30", status: "Confirmado", confirmado: true, notes: null, commandCode: "50019", commandItemId: "60019", packageRef: null, bookingSource: "Recepcao" },
    { id: "31020", profIdx: 3, custIdx: 19, svcIdx: 5, startHHMM: "10:00", endHHMM: "11:00", status: "Agendado", confirmado: true, notes: null, commandCode: "50020", commandItemId: "60020", packageRef: null, bookingSource: "Recepcao" },
    { id: "31021", profIdx: 4, custIdx: 20, svcIdx: 6, startHHMM: "08:00", endHHMM: "09:00", status: "Confirmado", confirmado: true, notes: "Cliente VIP fidelidade", commandCode: "50021", commandItemId: "60021", packageRef: null, bookingSource: "Recepcao" },
    { id: "31022", profIdx: 4, custIdx: 21, svcIdx: 7, startHHMM: "09:30", endHHMM: "10:30", status: "Agendado", confirmado: false, notes: null, commandCode: "50022", commandItemId: "60022", packageRef: null, bookingSource: "Recepcao" },
    { id: "31023", profIdx: 4, custIdx: 0, svcIdx: 8, startHHMM: "11:00", endHHMM: "12:00", status: "Confirmado", confirmado: true, notes: null, commandCode: "50023", commandItemId: "60023", packageRef: null, bookingSource: "Recepcao" },
    // 8 agendamentos SEM comanda associada ainda (para manter exatamente 23 comandas associadas!)
    { id: "31024", profIdx: 4, custIdx: 1, svcIdx: 9, startHHMM: "14:00", endHHMM: "15:00", status: "Agendado", confirmado: false, notes: null, commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
    { id: "31025", profIdx: 5, custIdx: 2, svcIdx: 10, startHHMM: "08:30", endHHMM: "09:30", status: "Confirmado", confirmado: true, notes: null, commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
    { id: "31026", profIdx: 5, custIdx: 3, svcIdx: 11, startHHMM: "10:00", endHHMM: "11:00", status: "Agendado", confirmado: false, notes: "Confirmar presenca 1h antes", commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Online" },
    { id: "31027", profIdx: 5, custIdx: 4, svcIdx: 12, startHHMM: "14:00", endHHMM: "15:00", status: "Cancelado", confirmado: false, notes: "Desmarcado pela cliente", commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
    { id: "31028", profIdx: 6, custIdx: 5, svcIdx: 13, startHHMM: "09:00", endHHMM: "10:00", status: "Confirmado", confirmado: true, notes: null, commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
    { id: "31029", profIdx: 6, custIdx: 6, svcIdx: 0, startHHMM: "10:30", endHHMM: "11:15", status: "Faltou", confirmado: false, notes: "Nao compareceu", commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
    { id: "31030", profIdx: 7, custIdx: 7, svcIdx: 1, startHHMM: "08:30", endHHMM: "09:30", status: "Confirmado", confirmado: true, notes: null, commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
    { id: "31031", profIdx: 7, custIdx: 8, svcIdx: 2, startHHMM: "14:00", endHHMM: "15:00", status: "Agendado", confirmado: false, notes: "Sem comanda aberta ainda", commandCode: null, commandItemId: null, packageRef: null, bookingSource: "Recepcao" },
  ];

  // 6 bloqueios reais (em horários livres para não interferir nos agendamentos)
  const blockSpecs = [
    { id: "31101", profIdx: 0, startHHMM: "12:00", endHHMM: "13:00", reason: "Intervalo almoco 31/12" },
    { id: "31102", profIdx: 2, startHHMM: "11:30", endHHMM: "12:30", reason: "Pausa tecnica" },
    { id: "31103", profIdx: 4, startHHMM: "12:30", endHHMM: "13:30", reason: "Almoco" },
    { id: "31104", profIdx: 5, startHHMM: "16:00", endHHMM: "18:00", reason: "Saida antecipada vespera" },
    { id: "31105", profIdx: 6, startHHMM: "13:00", endHHMM: "15:00", reason: "Bloqueio administrativo" },
    { id: "31106", profIdx: 7, startHHMM: "16:30", endHHMM: "18:00", reason: "Fechamento antecipado" },
  ];

  const agendaJson = {
    captured_at: "2026-12-31T05:30:00-04:00",
    date: "2026-12-31",
    source_offset_note: "Fonte AppBeleza serializa -03:00; preservar hora de parede em America/Cuiaba",
    recursos: resourceIds.map((profId) => ({
      resource_id: `res_${profId}`,
      legacy_professional_id: profId,
    })),
    registros: [
      ...apptSpecs.map((a) => {
        const profId = resourceIds[a.profIdx]!;
        const cust = customers[a.custIdx]!;
        const svc = svcList[a.svcIdx]!;
        return {
          id: a.id,
          tipo: "agendamento",
          resourceId: `res_${profId}`,
          start: `2026-12-31T${a.startHHMM}:00-03:00`,
          end: `2026-12-31T${a.endHHMM}:00-03:00`,
          extendedProps: {
            legacy_customer_id: cust.legacyId,
            legacy_professional_id: profId,
            legacy_service_id: svc.legacyId,
            servico_nome: svc.name,
            valor: (svc.priceCents / 100).toFixed(2).replace(".", ","),
            status: a.status,
            confirmado: a.confirmado,
            origem: a.bookingSource,
            observacao: a.notes,
            comanda_id: a.commandCode,
            comanda_item_id: a.commandItemId,
            pacote_ref: a.packageRef,
          },
        };
      }),
      ...blockSpecs.map((b) => {
        const profId = resourceIds[b.profIdx]!;
        return {
          id: b.id,
          tipo: "bloqueio",
          is_block: true,
          resourceId: `res_${profId}`,
          legacy_professional_id: profId,
          start: `2026-12-31T${b.startHHMM}:00-03:00`,
          end: `2026-12-31T${b.endHHMM}:00-03:00`,
          motivo: b.reason,
        };
      }),
    ],
  };

  const preflightRefJson = {
    generated_at: "2026-12-31T08:11:00-04:00",
    date: "2026-12-31",
    summary: {
      total_unique_records: 37,
      appointments_count: 31,
      blocks_count: 6,
      distinct_customers: 22,
      distinct_professionals: 9,
      distinct_services: 14,
      associated_commands: 23,
      outside_weekly_schedule: 3,
      overlapping_pairs: 3,
      overlapping_records: 5,
      unproven_service_links: 0,
    },
  };

  const servicesCommissionsJson = {
    servicos: svcList.map((s) => ({
      legacy_service_id: s.legacyId,
      comissao:
        s.commissionBps === null ? "" : `${(s.commissionBps / 100).toFixed(0)}%`,
    })),
  };

  return {
    paymentTypesJson,
    schedulesJson,
    habilitacoesJson,
    agendaJson,
    preflightRefJson,
    servicesCommissionsJson,
    catalogMeta: {
      customers,
      professionals: profs,
      services: svcList,
      canaryPiiStrings: [
        customers[0]!.fullName,
        customers[0]!.phoneE164,
        profs[0]!.fullName,
        "Atendimento antecipado combinado com recepcao",
        "Cliente VIP fidelidade",
      ],
    },
  };
}

export async function writeSynthetic05CFixturesToDir(
  dirPath: string,
  bundle: Synthetic05CFixtureBundle = buildSynthetic05CFixtures(),
): Promise<{
  paymentTypesPath: string;
  schedulesPath: string;
  habilitacoesPath: string;
  agendaPath: string;
  preflightRefPath: string;
  servicesCommissionsPath: string;
  bundle: Synthetic05CFixtureBundle;
}> {
  await mkdir(dirPath, { recursive: true });
  const paymentTypesPath = path.join(dirPath, "tipos_pagamento_2026-12-31.json");
  const schedulesPath = path.join(
    dirPath,
    "jornadas_profissionais_2026-12-31.json",
  );
  const habilitacoesPath = path.join(
    dirPath,
    "habilitacoes_profissionais_2026-12-31.json",
  );
  const agendaPath = path.join(dirPath, "agenda_2026-12-31_operacional.json");
  const preflightRefPath = path.join(
    dirPath,
    "agenda_2026-12-31_preflight_05c.json",
  );
  const servicesCommissionsPath = path.join(
    dirPath,
    "servicos_comissoes_base_sintetico.json",
  );

  await Promise.all([
    writeFile(
      paymentTypesPath,
      JSON.stringify(bundle.paymentTypesJson, null, 2),
      "utf8",
    ),
    writeFile(
      schedulesPath,
      JSON.stringify(bundle.schedulesJson, null, 2),
      "utf8",
    ),
    writeFile(
      habilitacoesPath,
      JSON.stringify(bundle.habilitacoesJson, null, 2),
      "utf8",
    ),
    writeFile(agendaPath, JSON.stringify(bundle.agendaJson, null, 2), "utf8"),
    writeFile(
      preflightRefPath,
      JSON.stringify(bundle.preflightRefJson, null, 2),
      "utf8",
    ),
    writeFile(
      servicesCommissionsPath,
      JSON.stringify(bundle.servicesCommissionsJson, null, 2),
      "utf8",
    ),
  ]);

  return {
    paymentTypesPath,
    schedulesPath,
    habilitacoesPath,
    agendaPath,
    preflightRefPath,
    servicesCommissionsPath,
    bundle,
  };
}

/**
 * Semeia a base 05A sintética (22 clientes, 22 profissionais ativos com acceptsBookings=false,
 * 126 serviços com bookable=false e metadados de comissão 05A) em uma organização/unidade isolada.
 */
export async function seedSynthetic05ABaseFor05C(params: {
  db: Migration05CDb;
  orgSlug: string;
  orgName?: string;
  locationSlug: string;
  locationName?: string;
  bundle?: Synthetic05CFixtureBundle;
}): Promise<{
  organizationId: string;
  locationId: string;
  customerIdByLegacyId: Map<string, string>;
  professionalIdByLegacyId: Map<string, string>;
  serviceIdByLegacyId: Map<string, string>;
}> {
  const bundle = params.bundle ?? buildSynthetic05CFixtures();
  const now = new Date();

  const [org] = await params.db
    .insert(organizations)
    .values({
      slug: params.orgSlug,
      name: params.orgName ?? "Salão Ensaio 05C Sintético",
    })
    .returning({ id: organizations.id });

  const [loc] = await params.db
    .insert(locations)
    .values({
      organizationId: org!.id,
      slug: params.locationSlug,
      name: params.locationName ?? "Matriz Cuiabá",
      timezone: "America/Cuiaba",
    })
    .returning({ id: locations.id });

  const [batch05A] = await params.db
    .insert(legacyMigrationBatches)
    .values({
      organizationId: org!.id,
      locationId: loc!.id,
      sourceSystem: "appbeleza",
      batchKind: "base_05a",
      mode: "apply",
      status: "applied",
      parserVersion: "05a-v1",
      manifestChecksum: `synthetic-05a-${params.orgSlug}`,
      appliedAt: now,
    })
    .returning({ id: legacyMigrationBatches.id });

  const customerIdByLegacyId = new Map<string, string>();
  const professionalIdByLegacyId = new Map<string, string>();
  const serviceIdByLegacyId = new Map<string, string>();

  const personsRows: Array<typeof persons.$inferInsert> = [];
  const custRows: Array<typeof customerProfiles.$inferInsert> = [];
  const staffRows: Array<typeof staffMembers.$inferInsert> = [];
  const staffLocRows: Array<typeof staffLocationLinks.$inferInsert> = [];
  const profRows: Array<typeof professionalProfiles.$inferInsert> = [];
  const svcRows: Array<typeof services.$inferInsert> = [];
  const mappingRows: Array<typeof legacyEntityMappings.$inferInsert> = [];

  for (const c of bundle.catalogMeta.customers) {
    const personId = crypto.randomUUID();
    const custId = crypto.randomUUID();
    customerIdByLegacyId.set(c.legacyId, custId);

    personsRows.push({
      id: personId,
      organizationId: org!.id,
      fullName: c.fullName,
      fullNameNormalized: normalizeSearchText(c.fullName),
      phoneRaw: c.phoneE164,
      phoneE164: c.phoneE164,
      contactStatus: "valid",
      status: "active",
    });
    custRows.push({
      id: custId,
      organizationId: org!.id,
      personId,
      originLocationId: loc!.id,
      status: "active",
      legacyExternalId: c.legacyId,
    });
    mappingRows.push({
      organizationId: org!.id,
      sourceSystem: "appbeleza",
      entityType: "customer_profile",
      legacyId: c.legacyId,
      idKind: "official_id",
      sourceDataset: "customers_active",
      sourceIdField: "Pes_Codigo",
      targetEntityId: custId,
      targetTable: "customer_profiles",
      createdByBatchId: batch05A!.id,
      createdTargetInBatch: true,
      lastSeenBatchId: batch05A!.id,
      rowFingerprint: `fp-cust-${c.legacyId}`,
      resolutionStatus: "active",
    });
  }

  for (const p of bundle.catalogMeta.professionals) {
    const personId = crypto.randomUUID();
    const staffId = crypto.randomUUID();
    const profId = crypto.randomUUID();
    professionalIdByLegacyId.set(p.legacyId, profId);
    const phoneNum = `+556599800${String(Number(p.legacyId) % 10000).padStart(4, "0")}`;

    personsRows.push({
      id: personId,
      organizationId: org!.id,
      fullName: p.fullName,
      fullNameNormalized: normalizeSearchText(p.fullName),
      phoneRaw: phoneNum,
      phoneE164: phoneNum,
      contactStatus: "valid",
      status: "active",
    });
    staffRows.push({
      id: staffId,
      organizationId: org!.id,
      personId,
      jobTitle: p.roleLabel,
      status: "active",
    });
    staffLocRows.push({
      id: crypto.randomUUID(),
      organizationId: org!.id,
      staffMemberId: staffId,
      locationId: loc!.id,
      status: "active",
    });
    profRows.push({
      id: profId,
      organizationId: org!.id,
      personId,
      staffMemberId: staffId,
      displayName: p.displayName,
      specialty: p.roleLabel,
      colorToken: "terracotta",
      // Regra 05A: TODOS os profissionais começam com acceptsBookings = false!
      acceptsBookings: false,
      status: "active",
    });
    mappingRows.push({
      organizationId: org!.id,
      sourceSystem: "appbeleza",
      entityType: "professional_profile",
      legacyId: p.legacyId,
      idKind: "official_id",
      sourceDataset: "professionals_active",
      sourceIdField: "Pes_Codigo",
      targetEntityId: profId,
      targetTable: "professional_profiles",
      createdByBatchId: batch05A!.id,
      createdTargetInBatch: true,
      lastSeenBatchId: batch05A!.id,
      rowFingerprint: `fp-prof-${p.legacyId}`,
      resolutionStatus: "active",
    });
  }

  for (const s of bundle.catalogMeta.services) {
    const svcId = crypto.randomUUID();
    serviceIdByLegacyId.set(s.legacyId, svcId);
    svcRows.push({
      id: svcId,
      organizationId: org!.id,
      name: s.name,
      nameNormalized: normalizeSearchText(s.name),
      durationMinutes: s.durationMinutes,
      priceCents: s.priceCents,
      // Regra 05A: serviços entram com bookable = false (incluindo internos!)
      bookable: false,
      status: "active",
    });
    mappingRows.push({
      organizationId: org!.id,
      sourceSystem: "appbeleza",
      entityType: "service",
      legacyId: s.legacyId,
      idKind: "official_id",
      sourceDataset: "services",
      sourceIdField: "Ser_Codigo",
      targetEntityId: svcId,
      targetTable: "services",
      createdByBatchId: batch05A!.id,
      createdTargetInBatch: true,
      lastSeenBatchId: batch05A!.id,
      rowFingerprint: `fp-svc-${s.legacyId}`,
      resolutionStatus: "active",
      legacyMetadata: {
        legacyCommissionBps: s.commissionBps,
        commissionWasEmpty: s.commissionWasEmpty,
        isInternalService: s.isInternal,
      },
    });
  }

  await params.db.insert(persons).values(personsRows);
  await params.db.insert(customerProfiles).values(custRows);
  await params.db.insert(staffMembers).values(staffRows);
  await params.db.insert(staffLocationLinks).values(staffLocRows);
  await params.db.insert(professionalProfiles).values(profRows);
  await params.db.insert(services).values(svcRows);
  await params.db.insert(legacyEntityMappings).values(mappingRows);

  return {
    organizationId: org!.id,
    locationId: loc!.id,
    customerIdByLegacyId,
    professionalIdByLegacyId,
    serviceIdByLegacyId,
  };
}
