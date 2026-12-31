import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeMigrationSources } from "./analyzer";
import { formatAggregatedReportHuman, parseCliArgs } from "./cli-runner";
import { REASON_CODES } from "./constants";
import {
  normalizeLegacyBirthDate,
  normalizeLegacyCommissionBps,
  normalizeLegacyCpf,
  normalizeLegacyDurationMinutes,
  normalizeLegacyEmail,
  normalizeLegacyMoneyCents,
  normalizeLegacyPhone,
  normalizeLegacyTimestamp,
  parseLegacyCalendarDate,
} from "./normalizers";
import { loadPendingsManifestFromBuffer } from "./pendings-manifest";
import { loadSourceBuffer } from "./reader";
import {
  escapeExcelCsvCell,
  exportLocalDecisionReviewFiles,
} from "./review-exporter";
import {
  buildSyntheticXlsxBuffer,
  makeSyntheticValidCpf,
} from "./test-xlsx-builder";

describe("05A.1 — Leitor seguro XLSX/JSON e normalizadores de domínio", () => {
  it("lê planilha .xlsx sintética preservando acentos, zeros à esquerda, datas seriais e fórmulas como texto", () => {
    const cpfLeadingZero = makeSyntheticValidCpf("012345678");
    const xlsx = buildSyntheticXlsxBuffer({
      sheetName: "Clientes",
      headers: [
        "Nome Completo",
        "DDI",
        "Celular",
        "CPF",
        "Cadastro",
        "Obs",
        "Login",
        "Senha",
      ],
      rows: [
        [
          "João Conceição Júnior",
          "55",
          "(65) 99000-1122",
          cpfLeadingZero,
          { value: "45940.4375", numeric: true, styleIndex: 2 }, // 10/10/2025 10:30
          { value: "Cliente VIP", formula: '=HYPERLINK("http://evil.test","VIP")' },
          "joao_legado",
          "segredo-nunca-importar",
        ],
      ],
    });

    const loaded = loadSourceBuffer({
      dataset: "customers_active",
      filename: "clientes_sintetico.xlsx",
      buffer: xlsx,
    });

    expect(loaded.format).toBe("xlsx");
    expect(loaded.sheetName).toBe("Clientes");
    expect(loaded.rows).toHaveLength(1);
    expect(loaded.formulaCellsCount).toBe(1);
    expect(loaded.rows[0]!.hadFormulaCell).toBe(true);
    expect(loaded.rows[0]!.cells["Nome Completo"]).toBe("João Conceição Júnior");
    expect(loaded.rows[0]!.cells["CPF"]).toBe(cpfLeadingZero);
    expect(loaded.rows[0]!.cells["Cadastro"]).toBe("10/10/2025 10:30");
    expect(loaded.rows[0]!.cells["Obs"]).toBe("Cliente VIP");
    // Campos proibidos (Login/Senha) redigidos na leitura
    expect(loaded.rows[0]!.cells["Senha"]).toBe("[REDACTED_LEGACY_FIELD]");
    expect(loaded.rows[0]!.cells["Login"]).toBe("[REDACTED_LEGACY_FIELD]");
  });

  it("rejeita planilhas com macros (.xlsm ou vbaProject.bin), XXE e path traversal", () => {
    const macroXlsx = buildSyntheticXlsxBuffer({
      headers: ["Nome"],
      rows: [["Teste"]],
      extraZipEntries: [
        { name: "xl/vbaProject.bin", content: Buffer.from("fake-macro") },
      ],
    });

    expect(() =>
      loadSourceBuffer({
        dataset: "customers_active",
        filename: "com_macro.xlsx",
        buffer: macroXlsx,
      }),
    ).toThrow(/macros/i);

    const xlsmValidZip = buildSyntheticXlsxBuffer({
      headers: ["Nome"],
      rows: [["Teste"]],
    });
    expect(() =>
      loadSourceBuffer({
        dataset: "customers_active",
        filename: "arquivo.xlsm",
        buffer: xlsmValidZip,
      }),
    ).toThrow(/\.xlsm/i);

    const xxeXlsx = buildSyntheticXlsxBuffer({
      headers: ["Nome"],
      rows: [["Teste"]],
      overrideSheetXmlPrefix:
        '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
    });
    expect(() =>
      loadSourceBuffer({
        dataset: "customers_active",
        filename: "xxe.xlsx",
        buffer: xxeXlsx,
      }),
    ).toThrow(/DOCTYPE|ENTITY/i);

    const traversalXlsx = buildSyntheticXlsxBuffer({
      headers: ["Nome"],
      rows: [["Teste"]],
      extraZipEntries: [
        { name: "../escape.txt", content: Buffer.from("bad") },
      ],
    });
    expect(() =>
      loadSourceBuffer({
        dataset: "customers_active",
        filename: "traversal.xlsx",
        buffer: traversalXlsx,
      }),
    ).toThrow(/caminho interno inválido/i);
  });

  it("lê JSON nos formatos array direto, DataTables {data} e staging tabular {headers, rows}, descartando DT_RowId e HTML", () => {
    const dataTablesJson = Buffer.from(
      JSON.stringify({
        recordsTotal: 2,
        recordsFiltered: 2,
        data: [
          {
            DT_RowId: "row_99999",
            Codigo: "5001",
            Nome: "<b>Ana Sintética</b>",
            Celular: "(65) 99000-2211",
            Acoes: "<button onclick='x()'>Editar</button>",
            Senha: "nao-armazenar",
          },
        ],
      }),
      "utf8",
    );

    const loadedDt = loadSourceBuffer({
      dataset: "customers_active",
      filename: "ativos.json",
      buffer: dataTablesJson,
    });
    expect(loadedDt.rows).toHaveLength(1);
    expect(loadedDt.rows[0]!.cells["Codigo"]).toBe("5001");
    expect(loadedDt.rows[0]!.cells["Nome"]).toBe("Ana Sintética");
    expect(loadedDt.rows[0]!.cells["DT_RowId"]).toBe("[REDACTED_LEGACY_FIELD]");
    expect(loadedDt.rows[0]!.cells["Senha"]).toBe("[REDACTED_LEGACY_FIELD]");

    const tabularJson = Buffer.from(
      JSON.stringify({
        headers: ["Ser_Codigo", "Descricao", "Valor", "Tempo", "Comissao"],
        rows: [["301", "Escova Modelada", "85,50", "45", "60"]],
      }),
      "utf8",
    );

    const loadedTab = loadSourceBuffer({
      dataset: "services",
      filename: "servicos_staging.json",
      buffer: tabularJson,
    });
    expect(loadedTab.rows).toHaveLength(1);
    expect(loadedTab.rows[0]!.cells["Ser_Codigo"]).toBe("301");
    expect(loadedTab.rows[0]!.cells["Valor"]).toBe("85,50");
  });

  it("normaliza telefones BR/DDI 1 sem inventar DDD, valida CPF com zero à esquerda, centavos, bps e datas BR", () => {
    expect(normalizeLegacyPhone("55", "(65) 99000-1234")).toEqual({
      kind: "valid",
      ddi: "55",
      e164: "+5565990001234",
      formatted: "(65) 99000-1234",
    });
    expect(normalizeLegacyPhone("1", "(407) 555-0199")).toEqual({
      kind: "valid",
      ddi: "1",
      e164: "+14075550199",
      formatted: "+14075550199",
    });
    // 9 dígitos (sem DDD) e 2 dígitos -> rejeita sem inventar DDD!
    expect(normalizeLegacyPhone("55", "990001234")).toEqual({
      kind: "too_short",
      ddi: "55",
      digitsLength: 9,
    });
    expect(normalizeLegacyPhone("55", "65")).toEqual({
      kind: "too_short",
      ddi: "55",
      digitsLength: 2,
    });

    const validCpf = makeSyntheticValidCpf("004567891");
    expect(normalizeLegacyCpf(validCpf)).toEqual({
      kind: "valid",
      cpf: validCpf,
    });
    expect(normalizeLegacyCpf("004.567.891-99")).toEqual({
      kind: "invalid",
      cpf: null,
    });
    expect(normalizeLegacyCpf("")).toEqual({ kind: "empty", cpf: null });

    expect(normalizeLegacyEmail("  Teste.User@Exemplo.Test ")).toEqual({
      kind: "valid",
      email: "teste.user@exemplo.test",
    });
    expect(normalizeLegacyEmail("invalido@@test")).toEqual({
      kind: "invalid",
      email: null,
    });

    expect(normalizeLegacyMoneyCents("R$ 1.256,00")).toEqual({
      kind: "valid",
      cents: 125_600,
    });
    expect(normalizeLegacyMoneyCents("85,50")).toEqual({
      kind: "valid",
      cents: 8_550,
    });
    expect(normalizeLegacyMoneyCents("-10,00")).toEqual({
      kind: "invalid",
      cents: null,
    });

    expect(normalizeLegacyDurationMinutes("15")).toEqual({
      kind: "valid",
      minutes: 15,
    });
    expect(normalizeLegacyDurationMinutes("01:30")).toEqual({
      kind: "valid",
      minutes: 90,
    });
    expect(normalizeLegacyDurationMinutes("3")).toEqual({
      kind: "out_of_range",
      minutes: 3,
    });
    expect(normalizeLegacyDurationMinutes("700")).toEqual({
      kind: "out_of_range",
      minutes: 700,
    });

    expect(normalizeLegacyCommissionBps("60")).toEqual({
      kind: "valid",
      bps: 6000,
    });
    expect(normalizeLegacyCommissionBps("50%")).toEqual({
      kind: "valid",
      bps: 5000,
    });
    expect(normalizeLegacyCommissionBps("100,00")).toEqual({
      kind: "valid",
      bps: 10000,
    });
    expect(normalizeLegacyCommissionBps("")).toEqual({
      kind: "empty",
      bps: null,
    });

    // America/Cuiaba é UTC-4 (sem DST em 2025/2026)
    const ts = normalizeLegacyTimestamp("10/10/2025 14:35", "America/Cuiaba");
    expect(ts).toEqual({
      kind: "valid",
      utcIso: "2025-10-10T18:35:00.000Z",
      dateIso: "2025-10-10",
    });

    expect(
      normalizeLegacyBirthDate("15/08/1992", new Date("2026-12-30T12:00:00Z")),
    ).toEqual({ kind: "valid", isoDate: "1992-08-15", year: 1992 });
    expect(
      normalizeLegacyBirthDate("31/02/1992", new Date("2026-12-30T12:00:00Z")),
    ).toEqual({ kind: "invalid", isoDate: null });
    expect(parseLegacyCalendarDate("19/10/2163")).toEqual({
      kind: "valid",
      isoDate: "2163-10-19",
      year: 2163,
    });
  });
});

describe("05A.2–05A.4 — Analisador completo com fixture sintética realista e garantia ZERO PII", () => {
  it("contabiliza 100% das linhas, reconcilia XLSX+JSON de IDs, valida prévia de pacotes (8/4/11/17 sessões/2163) e não vaza PII", () => {
    const cpfMaria = makeSyntheticValidCpf("011223344");
    const cpfProfCliente = makeSyntheticValidCpf("055667788");
    const cpfConflitoRemovido = makeSyntheticValidCpf("099887766");

    // 1) Clientes ativos XLSX + JSON complementar com IDs (incluindo tupla repetida com IDs distintos, DDI 1, telefone curto, CPF inválido, família, homônimo)
    const clientesAtivosXlsx = buildSyntheticXlsxBuffer({
      headers: [
        "Nome Completo",
        "DDI",
        "Celular",
        "CPF",
        "E-mail",
        "Nascimento",
        "Cadastro",
        "Ultima Visita",
        "Pontos",
        "ComoSoube",
        "Obs",
        "RG",
        "Login",
      ],
      rows: [
        [
          "Maria Sintética Alfa",
          "55",
          "(65) 99000-0101",
          cpfMaria,
          "maria.alfa@exemplo.test",
          "12/04/1990",
          "10/10/2025 09:15",
          "20/12/2026",
          "120",
          "Instagram",
          "Observacao sigilosa sintetica XYZ-987",
          "1234567-8",
          "maria_login",
        ],
        // Tupla idêntica (sem CPF) #1 e #2 com IDs diferentes -> preservar ambas separadamente!
        [
          "Carla Dupla Sintética",
          "55",
          "(65) 99000-0102",
          "",
          "",
          "",
          "15/11/2025 11:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        [
          "Carla Dupla Sintética",
          "55",
          "(65) 99000-0102",
          "",
          "",
          "",
          "15/11/2025 11:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // Telefone compartilhado (família) com Maria Alfa
        [
          "Pedro Família Sintético",
          "55",
          "(65) 99000-0101",
          "",
          "",
          "",
          "01/02/2026 10:00",
          "",
          "",
          "Indicação",
          "",
          "",
          "",
        ],
        // Homônimo com telefone diferente
        [
          "Maria Sintética Alfa",
          "55",
          "(65) 99000-0199",
          "",
          "",
          "",
          "05/03/2026 16:40",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // Cliente internacional DDI 1
        [
          "Laura Exterior Sintética",
          "1",
          "(407) 555-0144",
          "",
          "",
          "",
          "10/06/2026 14:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // Telefone curto (9 dígitos sem DDD) -> inválido sem inventar DDD
        [
          "Beatriz Tel Curto",
          "55",
          "990001234",
          "",
          "",
          "",
          "11/06/2026 14:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // Telefone curto (2 dígitos) -> inválido sem inventar DDD
        [
          "Sofia Dois Digitos",
          "55",
          "65",
          "",
          "",
          "",
          "12/06/2026 14:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // CPF inválido -> retido como invalid_data
        [
          "Helena Cpf Invalido",
          "55",
          "(65) 99000-0108",
          "111.111.111-11",
          "",
          "",
          "13/06/2026 14:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // Cliente que também é profissional (mesmo CPF válido)
        [
          "Fernanda Prof Cliente",
          "55",
          "(65) 99000-0109",
          cpfProfCliente,
          "fernanda.prof@exemplo.test",
          "",
          "20/07/2026 08:30",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        // Cliente ativa cujo CPF aparecerá também na lista de removidos
        [
          "Juliana Ativa Conflito",
          "55",
          "(65) 99000-0110",
          cpfConflitoRemovido,
          "",
          "",
          "30/12/2026 18:00",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
      ],
    });

    const clientesAtivosIdsJson = Buffer.from(
      JSON.stringify({
        recordsTotal: 11,
        data: [
          { Codigo: "1001", Nome: "Maria Sintética Alfa", CPF: cpfMaria, Celular: "(65) 99000-0101", Email: "maria.alfa@exemplo.test" },
          { Codigo: "1002", Nome: "Carla Dupla Sintética", CPF: "", Celular: "(65) 99000-0102", Email: "" },
          { Codigo: "1003", Nome: "Carla Dupla Sintética", CPF: "", Celular: "(65) 99000-0102", Email: "" },
          { Codigo: "1004", Nome: "Pedro Família Sintético", CPF: "", Celular: "(65) 99000-0101", Email: "" },
          { Codigo: "1005", Nome: "Maria Sintética Alfa", CPF: "", Celular: "(65) 99000-0199", Email: "" },
          { Codigo: "1006", Nome: "Laura Exterior Sintética", CPF: "", DDI: "1", Celular: "(407) 555-0144", Email: "" },
          { Codigo: "1007", Nome: "Beatriz Tel Curto", CPF: "", Celular: "990001234", Email: "" },
          { Codigo: "1008", Nome: "Sofia Dois Digitos", CPF: "", Celular: "65", Email: "" },
          { Codigo: "1009", Nome: "Helena Cpf Invalido", CPF: "111.111.111-11", Celular: "(65) 99000-0108", Email: "" },
          { Codigo: "1010", Nome: "Fernanda Prof Cliente", CPF: cpfProfCliente, Celular: "(65) 99000-0109", Email: "fernanda.prof@exemplo.test" },
          { Codigo: "1011", Nome: "Juliana Ativa Conflito", CPF: cpfConflitoRemovido, Celular: "(65) 99000-0110", Email: "" },
        ],
      }),
      "utf8",
    );

    // 2) Clientes removidos (incluindo conflito de CPF com ativo, sobreposição de telefone sem CPF e tupla duplicada com IDs distintos)
    const clientesRemovidosJson = Buffer.from(
      JSON.stringify([
        { Pes_Codigo: "2001", id: "2001", Nome: "Juliana Removida Cpf", DDI: "55", Celular: "(65) 99000-0201", CPF: cpfConflitoRemovido, Email: "" },
        { Pes_Codigo: "2002", id: "2002", Nome: "Maria Removida Tel", DDI: "55", Celular: "(65) 99000-0101", CPF: "", Email: "" },
        { Pes_Codigo: "2003", id: "2003", Nome: "Dupla Removida", DDI: "55", Celular: "(65) 99000-0203", CPF: "", Email: "" },
        { Pes_Codigo: "2004", id: "2004", Nome: "Dupla Removida", DDI: "55", Celular: "(65) 99000-0203", CPF: "", Email: "" },
      ]),
      "utf8",
    );

    // 3) Profissionais ativos e removidos
    const profAtivosJson = Buffer.from(
      JSON.stringify([
        { Pes_Codigo: "3001", Nome: "Amanda Gestora Sintética", Apelido: "Amanda", Celular: "(65) 99000-0301", Email: "amanda@exemplo.test", Gestor: "Sim", Disp: "" },
        { Pes_Codigo: "3002", Nome: "Fernanda Prof Cliente", Apelido: "Fê", Celular: "(65) 99000-0109", CPF: cpfProfCliente, Email: "fernanda.prof@exemplo.test", Gestor: "Não", Disp: "" },
        // Mesmo telefone que cliente Pedro (sem CPF) -> revisão manual!
        { Pes_Codigo: "3003", Nome: "Renata Candidata", Apelido: "Rê", Celular: "(65) 99000-0101", Email: "", Gestor: "Não", Disp: "" },
      ]),
      "utf8",
    );
    const profRemovidosJson = Buffer.from(
      JSON.stringify([
        { Pes_Codigo: "3101", Nome: "Ex Profissional Sintético", Apelido: "ExPro", Celular: "(65) 99000-0399", Email: "", Gestor: "Não", Disp: "" },
      ]),
      "utf8",
    );

    // 4) Serviços (60%, 50%, 100%, vazio, categoria/disp vazios, Ser_Dis_Apresentacao 0/1)
    const servicosXlsx = buildSyntheticXlsxBuffer({
      headers: ["Descricao", "Valor", "Tempo", "Comissao", "Categoria", "Disponivel"],
      rows: [
        ["Escova Lisa Sintética", "95,00", "45", "60", "", ""],
        ["Hidratação Profunda Sintética", "140,00", "60", "50", "", ""],
        ["Serviço Especial 100%", "200,00", "120", "100", "", ""],
        ["Avaliação Sem Comissão", "0,00", "15", "", "", ""],
        ["Serviço Duração Inválida", "50,00", "3", "50", "", ""],
      ],
    });
    const servicosIdsJson = Buffer.from(
      JSON.stringify([
        { Ser_Codigo: "4001", Descricao: "Escova Lisa Sintética", Valor: "95,00", Tempo: "45", Comissao: "60", TCa_Codigo: "", TCa_Descricao: "", Ser_Dis_Apresentacao: "1" },
        { Ser_Codigo: "4002", Descricao: "Hidratação Profunda Sintética", Valor: "140,00", Tempo: "60", Comissao: "50", TCa_Codigo: "", TCa_Descricao: "", Ser_Dis_Apresentacao: "0" },
        { Ser_Codigo: "4003", Descricao: "Serviço Especial 100%", Valor: "200,00", Tempo: "120", Comissao: "100", TCa_Codigo: "", TCa_Descricao: "", Ser_Dis_Apresentacao: "0" },
        { Ser_Codigo: "4004", Descricao: "Avaliação Sem Comissão", Valor: "0,00", Tempo: "15", Comissao: "", TCa_Codigo: "", TCa_Descricao: "", Ser_Dis_Apresentacao: "1" },
        { Ser_Codigo: "4005", Descricao: "Serviço Duração Inválida", Valor: "50,00", Tempo: "3", Comissao: "50", TCa_Codigo: "", TCa_Descricao: "", Ser_Dis_Apresentacao: "0" },
      ]),
      "utf8",
    );

    // 5) 8 pacotes, 4 combos, 11 vendas de pacote (espelhando totais exatos do plano 05A §6-§7: 109 contratadas, 92 usadas, 17 restantes em 8 vendas, R$ 1.256,00 crédito, R$ 9.001,00 vendas, validade 19/10/2163)
    const pacotesJson = Buffer.from(
      JSON.stringify(
        Array.from({ length: 8 }, (_, idx) => ({
          Codigo: String(5001 + idx),
          Descricao: `Pacote Sintético ${idx + 1}`,
          Valor: `${(idx + 1) * 100},00`,
        })),
      ),
      "utf8",
    );
    const combosJson = Buffer.from(
      JSON.stringify(
        Array.from({ length: 4 }, (_, idx) => ({
          CBo_Codigo: String(6001 + idx),
          Descricao: `Combo Sintético ${idx + 1}`,
          Valor: `${250 + idx * 50},00`,
          Duracao: `${90 + idx * 15}`,
          Ativo: "1",
        })),
      ),
      "utf8",
    );
    // 11 vendas: soma contratadas=109, usadas=92, restantes=17 (em 8 vendas > 0), credito=1256,00, venda=9001,00
    const salesSpec = [
      { id: "7001", cli: "1001", pac: "5001", c: 10, u: 8, r: 2, cred: "160,00", val: "800,00", exp: "31/03/2027" },
      { id: "7002", cli: "1002", pac: "5002", c: 10, u: 8, r: 2, cred: "150,00", val: "850,00", exp: "30/04/2027" },
      { id: "7003", cli: "1003", pac: "5003", c: 10, u: 7, r: 3, cred: "210,00", val: "900,00", exp: "15/05/2027" },
      { id: "7004", cli: "1004", pac: "5004", c: 10, u: 8, r: 2, cred: "140,00", val: "750,00", exp: "19/10/2163" }, // Validade anômala!
      { id: "7005", cli: "1005", pac: "5005", c: 10, u: 8, r: 2, cred: "146,00", val: "800,00", exp: "30/06/2027" },
      { id: "7006", cli: "1006", pac: "5006", c: 10, u: 8, r: 2, cred: "150,00", val: "800,00", exp: "30/06/2027" },
      { id: "7007", cli: "1010", pac: "5007", c: 10, u: 8, r: 2, cred: "150,00", val: "800,00", exp: "30/06/2027" },
      { id: "7008", cli: "1011", pac: "5008", c: 10, u: 8, r: 2, cred: "150,00", val: "800,00", exp: "30/06/2027" },
      { id: "7009", cli: "1001", pac: "5001", c: 10, u: 10, r: 0, cred: "0,00", val: "800,00", exp: "31/12/2026" },
      { id: "7010", cli: "1004", pac: "5002", c: 10, u: 10, r: 0, cred: "0,00", val: "850,00", exp: "31/12/2026" },
      { id: "7011", cli: "1005", pac: "5003", c: 9, u: 9, r: 0, cred: "0,00", val: "851,00", exp: "31/12/2026" },
    ];
    const vendasPacotesJson = Buffer.from(
      JSON.stringify(
        salesSpec.map((s) => ({
          PPa_Codigo: s.id,
          Pes_Codigo: s.cli,
          Pac_Codigo: s.pac,
          Sessoes: String(s.c),
          Usadas: String(s.u),
          Restantes: String(s.r),
          Credito: s.cred,
          ValorVenda: s.val,
          Validade: s.exp,
        })),
      ),
      "utf8",
    );

    const analyzed = analyzeMigrationSources({
      sources: {
        customers_active: {
          primary: loadSourceBuffer({
            dataset: "customers_active",
            filename: "clientes_ativos.xlsx",
            buffer: clientesAtivosXlsx,
          }),
          idComplement: loadSourceBuffer({
            dataset: "customers_active",
            filename: "clientes_ativos_ids.json",
            buffer: clientesAtivosIdsJson,
          }),
        },
        customers_removed: {
          primary: loadSourceBuffer({
            dataset: "customers_removed",
            filename: "clientes_removidos.json",
            buffer: clientesRemovidosJson,
          }),
        },
        professionals_active: {
          primary: loadSourceBuffer({
            dataset: "professionals_active",
            filename: "profissionais_ativos.json",
            buffer: profAtivosJson,
          }),
        },
        professionals_removed: {
          primary: loadSourceBuffer({
            dataset: "professionals_removed",
            filename: "profissionais_removidos.json",
            buffer: profRemovidosJson,
          }),
        },
        services: {
          primary: loadSourceBuffer({
            dataset: "services",
            filename: "servicos.xlsx",
            buffer: servicosXlsx,
          }),
          idComplement: loadSourceBuffer({
            dataset: "services",
            filename: "servicos_ids.json",
            buffer: servicosIdsJson,
          }),
        },
        packages_catalog: {
          primary: loadSourceBuffer({
            dataset: "packages_catalog",
            filename: "pacotes_catalogo.json",
            buffer: pacotesJson,
          }),
        },
        combos_catalog: {
          primary: loadSourceBuffer({
            dataset: "combos_catalog",
            filename: "combos_catalogo.json",
            buffer: combosJson,
          }),
        },
        package_sales: {
          primary: loadSourceBuffer({
            dataset: "package_sales",
            filename: "vendas_pacotes.json",
            buffer: vendasPacotesJson,
          }),
        },
      },
      timezone: "America/Cuiaba",
      referenceDate: new Date("2026-12-30T23:47:00-04:00"),
    });

    const r = analyzed.report;
    // 100% das linhas contabilizadas sem descarte silencioso
    expect(r.baseCoreRowsTotal).toBe(11 + 4 + 3 + 1 + 5);
    expect(r.complementaryCatalogRowsTotal).toBe(8 + 4 + 11);
    expect(r.totalRowsAllDatasets).toBe(47);
    const sumClassifications = Object.values(r.totalsByClassification).reduce(
      (acc, n) => acc + n,
      0,
    );
    expect(sumClassifications).toBe(r.totalRowsAllDatasets);

    // Reconciliação de IDs de clientes ativos (9 inequívocos + 2 tupla repetida com IDs distintos)
    expect(r.byDataset.customers_active?.idReconciliation).toEqual({
      matchedUnambiguous: 9,
      matchedMultiTupleDistinctIds: 2,
      unmatchedPrimary: 0,
      unmatchedIdRows: 0,
    });

    // Qualidade de clientes
    expect(r.qualityMetrics.customers.activeRows).toBe(11);
    expect(r.qualityMetrics.customers.removedRows).toBe(4);
    expect(r.qualityMetrics.customers.distinctOfficialIds).toBe(15);
    expect(r.qualityMetrics.customers.shortPhoneCount).toBe(2);
    expect(r.qualityMetrics.customers.invalidCpfCount).toBe(1);
    expect(r.qualityMetrics.customers.ddiDistribution["1"]).toBe(1);
    expect(r.qualityMetrics.customers.duplicateTupleDistinctIdCount).toBe(4); // 2 ativos + 2 removidos
    expect(r.qualityMetrics.customers.removedActiveCpfConflictCount).toBe(1);
    expect(r.qualityMetrics.customers.registeredAtMinDateIso).toBe("2025-10-10");
    expect(r.qualityMetrics.customers.registeredAtMaxDateIso).toBe("2026-12-30");

    // Qualidade de profissionais
    expect(r.qualityMetrics.professionals.activeRows).toBe(3);
    expect(r.qualityMetrics.professionals.removedRows).toBe(1);
    expect(r.qualityMetrics.professionals.legacyManagerFlagCount).toBe(1);
    expect(r.qualityMetrics.professionals.matchedExistingCustomerByCpfCount).toBe(1);
    expect(r.qualityMetrics.professionals.candidateCustomerReviewCount).toBe(1);

    // Qualidade de serviços
    expect(r.qualityMetrics.services.totalRows).toBe(5);
    expect(r.qualityMetrics.services.missingCategoryCount).toBe(5);
    expect(r.qualityMetrics.services.missingAvailabilityCount).toBe(5);
    expect(r.qualityMetrics.services.presentationFlagDistribution).toEqual({
      "0": 3,
      "1": 2,
    });
    expect(r.qualityMetrics.services.outOfRangeDurationCount).toBe(1);
    expect(r.qualityMetrics.services.commissionDistribution).toEqual({
      bps6000: 1,
      bps5000: 2,
      bps10000: 1,
      empty: 1,
      other: 0,
      invalid: 0,
    });

    // Prévia de pacotes, combos e vendas (exatamente os números do plano)
    expect(r.qualityMetrics.packagesPreview.packagesCatalogCount).toBe(8);
    expect(r.qualityMetrics.packagesPreview.combosCatalogCount).toBe(4);
    expect(r.qualityMetrics.packagesPreview.packageSalesCount).toBe(11);
    expect(r.qualityMetrics.packagesPreview.salesLinkedToCustomerCount).toBe(11);
    expect(r.qualityMetrics.packagesPreview.salesLinkedToPackageCount).toBe(11);
    expect(r.qualityMetrics.packagesPreview.orphanCustomerSalesCount).toBe(0);
    expect(r.qualityMetrics.packagesPreview.orphanPackageSalesCount).toBe(0);
    expect(r.qualityMetrics.packagesPreview.totalContractedSessions).toBe(109);
    expect(r.qualityMetrics.packagesPreview.totalUsedSessions).toBe(92);
    expect(r.qualityMetrics.packagesPreview.totalRemainingSessions).toBe(17);
    expect(r.qualityMetrics.packagesPreview.salesWithRemainingSessionsCount).toBe(8);
    expect(r.qualityMetrics.packagesPreview.totalOriginalCreditCents).toBe(125_600);
    expect(r.qualityMetrics.packagesPreview.totalReportedSaleValueCents).toBe(900_100);
    expect(r.qualityMetrics.packagesPreview.anomalousExpiryCount).toBe(1);
    expect(r.qualityMetrics.packagesPreview.anomalousExpiryYears).toEqual([2163]);
    expect(r.reasonCodeHistogram[REASON_CODES.ANOMALOUS_EXPIRY_DATE_REQUIRES_REVIEW]).toBe(1);

    // GARANTIA ZERO PII no JSON agregado E no relatório humano da CLI!
    const serializedJson = JSON.stringify(r);
    const formattedHuman = formatAggregatedReportHuman({
      mode: "dry_run",
      offline: true,
      organizationSlug: "escovato",
      locationSlug: "matriz",
      wroteToDatabase: false,
      report: r,
    });
    const combinedOutput = `${serializedJson}\n${formattedHuman}`;

    const forbiddenSyntheticPii = [
      "Maria Sintética Alfa",
      "Carla Dupla Sintética",
      "Amanda Gestora Sintética",
      "maria.alfa@exemplo.test",
      "fernanda.prof@exemplo.test",
      "99000-0101",
      "990000101",
      cpfMaria,
      cpfProfCliente,
      cpfConflitoRemovido,
      "XYZ-987",
      "maria_login",
    ];
    for (const pii of forbiddenSyntheticPii) {
      expect(combinedOutput).not.toContain(pii);
    }
  });
});

describe("05A.5 — Validação de argumentos e travas de segurança da CLI", () => {
  it("exige --org e --location explicitamente e recusa escrita sem --confirm-local-write", () => {
    expect(() =>
      parseCliArgs(["--offline", "--services", "fake.json"]),
    ).toThrow(/--org.*--location/i);

    expect(() =>
      parseCliArgs([
        "--org",
        "escovato",
        "--location",
        "matriz",
        "--apply",
        "--services",
        "fake.json",
      ]),
    ).toThrow(/--confirm-local-write/i);

    expect(() =>
      parseCliArgs([
        "--org",
        "escovato",
        "--location",
        "matriz",
        "--offline",
        "--apply",
        "--confirm-local-write",
        "--services",
        "fake.json",
      ]),
    ).toThrow(/--offline/i);
  });

  it("separa pendências em CSVs locais prontos para Excel (BOM + anti-fórmula) e segura removidos com --hold-removed", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kibeleza-05a-rev-"));
    try {
      const plan = analyzeMigrationSources({
        holdRemoved: true,
        sources: {
          customers_active: {
            primary: loadSourceBuffer({
              dataset: "customers_active",
              filename: "ca.json",
              buffer: Buffer.from(
                JSON.stringify([
                  { Codigo: "1", Nome: "Cliente Normal", DDI: "55", Celular: "(65) 99000-0001" },
                  { Codigo: "2", Nome: "=ClienteFormula", DDI: "55", Celular: "990000002" },
                  { Codigo: "3", Nome: "Duplicado A", DDI: "55", Celular: "(65) 99000-0003" },
                  { Codigo: "4", Nome: "Duplicado A", DDI: "55", Celular: "(65) 99000-0003" },
                ]),
                "utf8",
              ),
            }),
          },
          customers_removed: {
            primary: loadSourceBuffer({
              dataset: "customers_removed",
              filename: "cr.json",
              buffer: Buffer.from(
                JSON.stringify([
                  { Pes_Codigo: "99", Nome: "Cliente Removido", DDI: "55", Celular: "(65) 99000-0099" },
                ]),
                "utf8",
              ),
            }),
          },
          professionals_active: {
            primary: loadSourceBuffer({
              dataset: "professionals_active",
              filename: "pa.json",
              buffer: Buffer.from(
                JSON.stringify([
                  { Pes_Codigo: "201", Nome: "Prof Gestor", Apelido: "Gest", Celular: "(65) 99000-0201", Gestor: "Sim" },
                ]),
                "utf8",
              ),
            }),
          },
          services: {
            primary: loadSourceBuffer({
              dataset: "services",
              filename: "sv.json",
              buffer: Buffer.from(
                JSON.stringify([
                  { Ser_Codigo: "301", Descricao: "Escova 60", Valor: "80,00", Tempo: "45", Comissao: "60" },
                  { Ser_Codigo: "302", Descricao: "Servico 100", Valor: "120,00", Tempo: "60", Comissao: "100" },
                  { Ser_Codigo: "303", Descricao: "Servico Sem Comissao", Valor: "50,00", Tempo: "30", Comissao: "" },
                ]),
                "utf8",
              ),
            }),
          },
        },
      });

      // Com holdRemoved=true, o cliente removido fica retido em conflict_requires_review
      expect(
        plan.report.reasonCodeHistogram[
          REASON_CODES.REMOVED_HELD_FOR_LATER_DECISION
        ],
      ).toBe(1);

      const summary = await exportLocalDecisionReviewFiles({
        plan,
        outputDir: tmpDir,
      });

      // Resumo agregado retornado para stdout não contém PII
      const summaryJson = JSON.stringify(summary);
      expect(summaryJson).not.toContain("ClienteFormula");
      expect(summaryJson).not.toContain("Duplicado A");
      expect(summaryJson).not.toContain("Prof Gestor");
      expect(summary.counts.customersInvalidPhoneOrCpf).toBe(1);
      expect(summary.counts.customersDuplicateTupleDistinctId).toBe(2);
      expect(summary.counts.customersOtherConflicts).toBe(1); // o removido segurado
      expect(summary.counts.professionalsForReview).toBe(1);
      expect(summary.counts.servicesForReview).toBe(2); // 100% + vazia

      // CSV tem BOM UTF-8 e neutralização contra injeção de fórmula
      const custCsv = await readFile(
        path.join(tmpDir, "clientes_decisao_pendente.csv"),
        "utf8",
      );
      expect(custCsv.startsWith("\uFEFF")).toBe(true);
      expect(custCsv).toContain("'=ClienteFormula");
      expect(custCsv).not.toContain("Cliente Normal"); // cliente sem pendência não polui a lista!
      expect(escapeExcelCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");

      const svcCsv = await readFile(
        path.join(tmpDir, "servicos_comissao_revisao.csv"),
        "utf8",
      );
      expect(svcCsv).toContain("Servico 100");
      expect(svcCsv).toContain("Servico Sem Comissao");
      expect(svcCsv).not.toContain("Escova 60");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserva padrão estrito por default e libera celular pendente, profissional separado e manifesto de pendências somente via opt-in (zero PII)", () => {
    const manifest = loadPendingsManifestFromBuffer({
      filename: "manifesto_sintetico.json",
      buffer: Buffer.from(
        JSON.stringify({
          version: "1",
          sourceSystem: "appbeleza",
          entries: [
            {
              dataset: "customers_active",
              legacyId: "501",
              reasonCode: "duplicate_cpf_cleared",
              description: "CPF duplicado removido em ambos os cadastros.",
            },
            // Duplicata exata no manifesto deve ser deduplicada
            {
              dataset: "customers_active",
              legacyId: "501",
              reasonCode: "duplicate_cpf_cleared",
              description: "Entrada duplicada ignorada.",
            },
            {
              dataset: "customers_active",
              legacyId: "502",
              reasonCode: "duplicate_cpf_cleared",
              description: "CPF duplicado removido em ambos os cadastros.",
            },
            {
              dataset: "professionals_active",
              legacyId: "901",
              reasonCode: "legacy_manager_review",
              description: "Marcador Gestor preservado apenas para revisão.",
            },
          ],
        }),
        "utf8",
      ),
    });

    expect(manifest.entries).toHaveLength(3);
    expect(manifest.sha256).toHaveLength(64);
    expect(() =>
      loadPendingsManifestFromBuffer({
        filename: "invalido.json",
        buffer: Buffer.from(JSON.stringify({ version: "2", entries: [] }), "utf8"),
      }),
    ).toThrow(/Manifesto de pendências inválido/i);

    const sources = {
      customers_active: {
        primary: loadSourceBuffer({
          dataset: "customers_active",
          filename: "ca_optin.json",
          buffer: Buffer.from(
            JSON.stringify([
              { Codigo: "501", Nome: "Marina Par Um", DDI: "55", Celular: "(65) 99100-0501" },
              { Codigo: "502", Nome: "Marina Par Dois", DDI: "55", Celular: "(65) 99100-0502" },
              { Codigo: "503", Nome: "Clara Sem Celular", DDI: "55", Celular: "99100503" },
            ]),
            "utf8",
          ),
        }),
      },
      professionals_active: {
        primary: loadSourceBuffer({
          dataset: "professionals_active",
          filename: "pa_optin.json",
          buffer: Buffer.from(
            JSON.stringify([
              {
                Pes_Codigo: "901",
                Nome: "Vanessa Prof Separada",
                Apelido: "Van",
                Celular: "(65) 99100-0501",
                Gestor: "Sim",
              },
            ]),
            "utf8",
          ),
        }),
      },
    };

    // 1) Padrão ESTRITO (sem opt-in): bloqueia celular curto e contato compartilhado
    const strictPlan = analyzeMigrationSources({ sources });
    expect(strictPlan.report.totalsByClassification.invalid_data).toBe(1);
    expect(strictPlan.report.totalsByClassification.conflict_requires_review).toBe(1);
    expect(strictPlan.report.totalsByClassification.valid_new).toBe(2);

    // 2) Com opt-in explícito + manifesto local: preserva os 4 IDs sem mesclar nem inventar telefone
    const optInPlan = analyzeMigrationSources({
      sources,
      allowIncompleteLegacyPhone: true,
      allowSeparateProfessionalContact: true,
      pendingsManifest: manifest,
    });
    expect(optInPlan.report.totalsByClassification.valid_new).toBe(4);
    expect(optInPlan.report.totalsByClassification.invalid_data).toBe(0);
    expect(optInPlan.report.totalsByClassification.conflict_requires_review).toBe(0);
    expect(optInPlan.report.pendingsSummary).toMatchObject({
      allowIncompleteLegacyPhone: true,
      allowSeparateProfessionalContact: true,
      incompleteLegacyPhoneCount: 1,
      separateProfessionalContactCount: 1,
      manifestEntriesTotal: 3,
      manifestMatchedCount: 3,
      manifestUnmatchedCount: 0,
      totalPendingsToOpen: 5, // 2 duplicate_cpf_cleared + 1 missing_valid_phone + 1 shared_contact_separate_identity + 1 legacy_manager_review
      byReasonCode: {
        duplicate_cpf_cleared: 2,
        missing_valid_phone: 1,
        shared_contact_separate_identity: 1,
        legacy_manager_review: 1,
      },
    });

    // Verifica que o nome real não foi alterado e o telefone pendente é nulo (não fabricado)
    const claraRow = optInPlan.rows.find((r) => r.legacyId === "503")!;
    expect(claraRow.normalizedPayload.kind).toBe("customer");
    if (claraRow.normalizedPayload.kind === "customer") {
      expect(claraRow.normalizedPayload.fullName).toBe("Clara Sem Celular");
      expect(claraRow.normalizedPayload.contactStatus).toBe("pending_phone");
      expect(claraRow.normalizedPayload.phoneRaw).toBeNull();
      expect(claraRow.normalizedPayload.phoneE164).toBeNull();
    }

    const vanessaRow = optInPlan.rows.find((r) => r.legacyId === "901")!;
    expect(vanessaRow.normalizedPayload.kind).toBe("professional");
    if (vanessaRow.normalizedPayload.kind === "professional") {
      expect(vanessaRow.normalizedPayload.fullName).toBe("Vanessa Prof Separada");
      expect(vanessaRow.normalizedPayload.matchedPersonId).toBeNull();
      expect(vanessaRow.normalizedPayload.matchedBatchCustomerLegacyId).toBeNull();
      expect(
        vanessaRow.normalizedPayload.autoPendings.map((p) => p.reasonCode).sort(),
      ).toEqual(["legacy_manager_review", "shared_contact_separate_identity"]);
    }

    // Flags da CLI
    const parsedStrictCli = parseCliArgs([
      "--offline",
      "--org",
      "escovato",
      "--location",
      "matriz",
      "--customers-active",
      "ca.json",
    ]);
    expect(parsedStrictCli.allowIncompleteLegacyPhone).toBe(false);
    expect(parsedStrictCli.allowSeparateProfessionalContact).toBe(false);
    expect(parsedStrictCli.pendingsManifestPath).toBeNull();

    const parsedOptInCli = parseCliArgs([
      "--offline",
      "--org",
      "escovato",
      "--location",
      "matriz",
      "--customers-active",
      "ca.json",
      "--allow-incomplete-legacy-phone",
      "--allow-separate-professional-contact",
      "--pendings-manifest",
      "pendencias.json",
    ]);
    expect(parsedOptInCli.allowIncompleteLegacyPhone).toBe(true);
    expect(parsedOptInCli.allowSeparateProfessionalContact).toBe(true);
    expect(parsedOptInCli.pendingsManifestPath).toBe("pendencias.json");

    // Zero PII no relatório agregado e texto humano
    const human = formatAggregatedReportHuman({
      mode: "dry_run",
      offline: true,
      organizationSlug: "escovato",
      locationSlug: "matriz",
      wroteToDatabase: false,
      report: optInPlan.report,
    });
    const combined = `${JSON.stringify(optInPlan.report)}\n${human}`;
    for (const pii of ["Marina Par Um", "Clara Sem Celular", "Vanessa Prof Separada", "99100-0501"]) {
      expect(combined).not.toContain(pii);
    }
    expect(human).toContain("Pendências");
  });
});
