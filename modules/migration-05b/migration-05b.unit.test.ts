import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSyntheticXlsxBuffer,
  makeSyntheticValidCpf,
} from "@/modules/migration-05a/test-xlsx-builder";
import { parseCli05BArgs } from "./cli-runner";
import {
  analyzeHistory05BFromDisk,
  mapLegacyPaymentMethod,
} from "./parser-05b";
import { analyzeRound2FromDisk } from "./parser-r2";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("migration-05b — unit tests (parsers, regras contábeis e CLI)", () => {
  it("mapeia corretamente formas de pagamento legadas e bandeiras de cartão", () => {
    expect(mapLegacyPaymentMethod("Dinheiro")).toEqual({
      key: "cash",
      cardBrand: null,
    });
    expect(mapLegacyPaymentMethod("PIX")).toEqual({
      key: "pix",
      cardBrand: null,
    });
    expect(mapLegacyPaymentMethod("Cartão de Crédito / Visa")).toEqual({
      key: "credit_card",
      cardBrand: "Visa",
    });
    expect(mapLegacyPaymentMethod("Cartão de Débito / MasterCard")).toEqual({
      key: "debit_card",
      cardBrand: "MasterCard",
    });
    expect(mapLegacyPaymentMethod("Desconto Comissão")).toEqual({
      key: "professional_discount",
      cardBrand: null,
    });
    expect(mapLegacyPaymentMethod("Cortesia Interna")).toEqual({
      key: "other",
      cardBrand: null,
    });
  });

  it("analisa Onda 1 (05A-R2): removidos, catálogo oficial + estoque fracionado e descoberta de serviços/produtos removidos do histórico", async () => {
    const root = await makeTempDir("kibeleza-05b-r2-");
    const comandasRoot = path.join(root, "Comandas", "2025", "10-2025");
    await mkdir(comandasRoot, { recursive: true });

    const custRemovedPath = path.join(root, "customers_removed.json");
    const profRemovedPath = path.join(root, "professionals_removed.json");
    const prodCatalogPath = path.join(root, "produtos_catalogo.json");
    const prodStockXlsxPath = path.join(root, "estoque.xlsx");

    await writeFile(
      custRemovedPath,
      JSON.stringify([
        {
          legacyPersonId: "700001",
          name: "Cliente Removida Um",
          ddi: "55",
          cell: "(65) 99999-1001",
          cpf: makeSyntheticValidCpf("111222333"),
          email: "cliente.removida1@exemplo.local",
        },
        {
          legacyPersonId: "700002",
          name: "Cliente Removida Sem Telefone",
          ddi: "55",
          cell: "",
          cpf: "",
        },
      ]),
      "utf8",
    );

    await writeFile(
      profRemovedPath,
      JSON.stringify([
        {
          legacyPersonId: "600001",
          name: "Profissional Removida Completa",
          alias: "PROF REM",
          ddi: "55",
          cell: "(65) 98888-2001",
        },
      ]),
      "utf8",
    );

    await writeFile(
      prodCatalogPath,
      JSON.stringify([
        {
          Codigo: "5001",
          Descricao: "Shampoo Sintetico 300ml",
          Marca: "Marca Alpha",
          Valor: "120,00",
          Comissao: "10,00",
          Saldo: "5",
          QtdMinima: "2",
        },
        {
          Codigo: "5002",
          Descricao: "Mascara Fracionada Sintetica",
          Marca: "Marca Beta",
          Valor: "240,50",
          Comissao: "15,00",
          Saldo: "2.5 d",
          QtdMinima: "1",
        },
      ]),
      "utf8",
    );

    const stockBuf = buildSyntheticXlsxBuffer({
      headers: [
        "Código",
        "Descrição",
        "Marca",
        "Valor (R$ )",
        "Valor Profissional",
        "Comissão",
        "Qtde",
      ],
      rows: [
        ["5001", "Shampoo Sintetico 300ml", "Marca Alpha", "120,00", "90,00", "10,00", "5"],
        ["5002", "Mascara Fracionada Sintetica", "Marca Beta", "240,50", "180,00", "15,00", "2.5 d"],
      ],
    });
    await writeFile(prodStockXlsxPath, stockBuf);

    // JSON de comandas com 1 serviço já conhecido (8001), 1 serviço removido (8002),
    // 1 produto do catálogo oficial (5001) e 1 produto removido do catálogo (5099)
    await writeFile(
      path.join(comandasRoot, "comandas 10-2025.json"),
      JSON.stringify({
        esperadas: 1,
        comandas: [
          {
            Codigo: "91000001",
            TipoComanda: "1",
            Status: "Fechada",
            DataCadastro: "10/10/2025 10:00",
            Valor: "250,00",
            Itens: [
              {
                CodItem: "1001",
                TipoItem: "1",
                CodSerPro: "8001",
                Item: "Servico Conhecido R1",
                ValorOriginal: "100,00",
                Valor: "100,00",
              },
              {
                CodItem: "1002",
                TipoItem: "1",
                CodSerPro: "8002",
                Item: "Servico Descontinuado Legado",
                ValorOriginal: "85,00",
                Valor: "85,00",
              },
              {
                CodItem: "1003",
                TipoItem: "0",
                CodSerPro: "5001",
                Item: "Shampoo Sintetico 300ml",
                ValorOriginal: "120,00",
                Valor: "120,00",
              },
              {
                CodItem: "1004",
                TipoItem: "0",
                CodSerPro: "5099",
                Item: "Produto Descontinuado Legado",
                ValorOriginal: "65,00",
                Valor: "65,00",
                TipoUnidade: "fr",
              },
            ],
          },
        ],
      }),
      "utf8",
    );

    const plan = await analyzeRound2FromDisk({
      customersRemovedJsonPath: custRemovedPath,
      professionalsRemovedJsonPath: profRemovedPath,
      productsCatalogJsonPath: prodCatalogPath,
      productsStockXlsxPath: prodStockXlsxPath,
      comandasRootDir: path.join(root, "Comandas"),
      existingServiceLegacyIds: new Set(["8001"]),
    });

    expect(plan.batchKind).toBe("base_05a_r2");
    expect(plan.customersRemoved).toHaveLength(2);
    expect(plan.summary.customersRemovedPendingPhoneCount).toBe(1);
    expect(plan.professionalsRemoved).toHaveLength(1);
    expect(plan.professionalsRemoved[0]?.displayName).toBe("PROF REM");
    expect(plan.servicesRemoved).toHaveLength(1);
    expect(plan.servicesRemoved[0]?.legacyId).toBe("8002");
    expect(plan.servicesRemoved[0]?.priceCents).toBe(8500);
    expect(plan.servicesRemoved[0]?.durationMinutes).toBe(30);
    expect(plan.summary.productsOfficialCount).toBe(2);
    expect(plan.summary.productsRemovedFromHistoryCount).toBe(1);
    expect(plan.summary.productsWithFractionalLegacyStockCount).toBe(1);
    expect(plan.products.find((p) => p.legacyId === "5099")?.status).toBe(
      "inactive",
    );
    expect(plan.products.find((p) => p.legacyId === "5099")?.stockUnit).toBe(
      "fr",
    );
    expect(plan.products.find((p) => p.legacyId === "5002")?.stockUnit).toBe(
      "un",
    );
    expect(plan.paymentMethods).toHaveLength(6);
  });

  it("valida 100% das regras contábeis, pagamentos cross-month, comissões Pago=0 e isolamento fiscal do parser 05B", async () => {
    const root = await makeTempDir("kibeleza-05b-hist-");
    const m10Dir = path.join(root, "2025", "10-2025");
    const m11Dir = path.join(root, "2025", "11-2025");
    await mkdir(m10Dir, { recursive: true });
    await mkdir(m11Dir, { recursive: true });

    // Mês 10-2025:
    // - 92000001: Fechada, 2 itens (ValorTotal repetido em ambos!), item 1 com Desconto já embutido em Valor,
    //             item 2 produto sem CodigoProfissionalComissao, header < sum(itens) (globalDiscount=500).
    // - 92000002: Fechada walk-in sem CodigoCliente, header > sum(itens) (globalSurcharge=1000), paga em 11-2025 (cross-month!).
    // - 92000003: Cancelada com Itens:null e ValorPago preenchido (deve zerar netTotal e NÃO gerar pagamento).
    // - 92000004: Aberta (deve ser excluída por padrão e incluída se includeOpen=true).
    // - 92000005: Fechada com Itens:null e Valor=75,00 (deve preservar via globalSurchargeCents sem quebrar CHECK).
    await writeFile(
      path.join(m10Dir, "comandas 10-2025.json"),
      JSON.stringify({
        esperadas: 5,
        comandas: [
          {
            Codigo: "92000001",
            TipoComanda: "1",
            Status: "Fechada",
            CodigoCliente: "700001",
            DataCadastro: "15/10/2025 14:00",
            DataFinaliza: "15/10/2025 15:00",
            FCaData: "15/10/2025",
            Valor: "175,00",
            ValorPago: "175,00",
            CNFCodigo: "99999",
            Itens: [
              {
                CodItem: "2001",
                TipoItem: "1",
                CodSerPro: "8001",
                Item: "Escova Sintetica",
                Profissional_Codigo: "600001",
                Profissional: "PROF UM",
                Quantidade: "1",
                ValorOriginal: "100,00",
                ValorUn: "100,00",
                Desconto: "20,00",
                Valor: "80,00",
                ValorTotal: "175,00",
              },
              {
                CodItem: "2002",
                TipoItem: "0",
                CodSerPro: "5001",
                Item: "Shampoo Sintetico",
                Profissional_Codigo: "999",
                CodigoProfissionalComissao: "",
                Quantidade: "1",
                ValorOriginal: "100,00",
                ValorUn: "100,00",
                Desconto: "0,00",
                Valor: "100,00",
                ValorTotal: "175,00",
              },
            ],
          },
          {
            Codigo: "92000002",
            TipoComanda: "1",
            Status: "Fechada",
            CodigoCliente: "",
            DataCadastro: "31/10/2025 17:30",
            DataFinaliza: "02/11/2025 09:00",
            FCaData: "02/11/2025",
            Valor: "110,00",
            ValorPago: "110,00",
            Itens: [
              {
                CodItem: "2003",
                TipoItem: "1",
                CodSerPro: "8001",
                Item: "Escova Sintetica",
                Profissional_Codigo: "600001",
                Profissional: "PROF UM",
                Quantidade: "1",
                ValorUn: "100,00",
                Valor: "100,00",
                ValorTotal: "110,00",
              },
            ],
          },
          {
            Codigo: "92000003",
            TipoComanda: "1",
            Status: "Cancelada",
            CodigoCliente: "700001",
            DataCadastro: "16/10/2025 11:00",
            Valor: "50,00",
            ValorPago: "50,00",
            Itens: null,
          },
          {
            Codigo: "92000004",
            TipoComanda: "1",
            Status: "Aberta",
            CodigoCliente: "700001",
            DataCadastro: "29/10/2025 16:00",
            Valor: "90,00",
            Itens: [
              {
                CodItem: "2004",
                TipoItem: "1",
                CodSerPro: "8001",
                Item: "Escova Sintetica",
                Profissional_Codigo: "600001",
                Profissional: "PROF UM",
                Quantidade: "1",
                ValorUn: "90,00",
                Valor: "90,00",
              },
            ],
          },
          {
            Codigo: "92000005",
            TipoComanda: "1",
            Status: "Fechada",
            CodigoCliente: "700001",
            DataCadastro: "20/10/2025 12:00",
            DataFinaliza: "20/10/2025 12:30",
            Valor: "75,00",
            ValorPago: "75,00",
            TipoPagamento: "PIX",
            Itens: null,
          },
        ],
      }),
      "utf8",
    );

    // Consumo de profissional em 10-2025 (TipoComanda="3")
    await writeFile(
      path.join(m10Dir, "comandas profissionais 10-2025.json"),
      JSON.stringify({
        esperadas: 1,
        comandas: [
          {
            Codigo: "92000010",
            TipoComanda: "3",
            Status: "Fechada",
            CodigoCliente: "600001",
            DataCadastro: "18/10/2025 10:00",
            DataFinaliza: "18/10/2025 10:20",
            FCaData: "",
            Valor: "45,00",
            ValorPago: "45,00",
            TipoPagamento: "Desconto Comissão",
            Itens: [
              {
                CodItem: "2010",
                TipoItem: "0",
                CodSerPro: "5001",
                Item: "Shampoo Sintetico",
                Profissional_Codigo: "600001",
                CodigoProfissionalComissao: "",
                Quantidade: "1",
                ValorUn: "45,00",
                Valor: "45,00",
              },
            ],
          },
        ],
      }),
      "utf8",
    );

    // Analitico Pagamentos 10-2025: split payment (2 linhas) para 92000001
    await writeFile(
      path.join(m10Dir, "Analitico Pagamentos 10-2025.xlsx"),
      buildSyntheticXlsxBuffer({
        headers: [
          "Data da Movimentação",
          "Comanda",
          "Tipo Pagamento / Bandeira",
          "Valor Bruto",
          "Taxa",
          "Valor Líquido",
        ],
        rows: [
          ["15/10/2025", "92000001", "PIX", "100,00", "0,00", "100,00"],
          [
            "15/10/2025",
            "92000001",
            "Cartão de Crédito / Visa",
            "75,00",
            "2,25",
            "72,75",
          ],
        ],
      }),
    );

    // Analitico Pagamentos 11-2025: pagamento cross-month da comanda 92000002 (aberta em 10-2025!)
    await writeFile(
      path.join(m11Dir, "Analitico Pagamentos 11-2025.xlsx"),
      buildSyntheticXlsxBuffer({
        headers: [
          "Data da Movimentação",
          "Comanda",
          "Tipo Pagamento / Bandeira",
          "Valor Bruto",
          "Taxa",
          "Valor Líquido",
        ],
        rows: [
          [
            "02/11/2025",
            "92000002",
            "Cartão de Débito / MasterCard",
            "110,00",
            "1.00 %",
            "108,90",
          ],
        ],
      }),
    );

    // Comissões 10-2025: 1 com Pago=1 (settled), 1 com Pago=0 (legacy_pending_reconciliation),
    // e 1 referente à comanda fechada com Itens:null (unmatched_no_item)
    await writeFile(
      path.join(m10Dir, "Comissões 10-2025.xlsx"),
      buildSyntheticXlsxBuffer({
        headers: [
          "Data",
          "Data de Finalização",
          "Comanda",
          "Profissional",
          "Serviço/Produto/Pacote",
          "Valor Item",
          "%",
          "Valor",
          "Pago",
          "Pagamento",
        ],
        rows: [
          [
            "15/10/2025",
            "15/10/2025 15:00",
            "92000001",
            "PROF UM",
            "Escova Sintetica",
            "80,00",
            "40,00",
            "32,00",
            "1",
            "PIX",
          ],
          [
            "31/10/2025",
            "02/11/2025 09:00",
            "92000002",
            "PROF UM",
            "Escova Sintetica",
            "100,00",
            "40,00",
            "40,00",
            "0",
            "Cartão de Débito",
          ],
          [
            "20/10/2025",
            "20/10/2025 12:30",
            "92000005",
            "PROF UM",
            "Servico Sem Item JSON",
            "75,00",
            "40,00",
            "30,00",
            "0",
            "PIX",
          ],
        ],
      }),
    );

    // Emissões 10-2025: 1 Autorizada, 1 Negada (excluída por padrão), 1 Pacote - Serviço sem comanda
    await writeFile(
      path.join(m10Dir, "Emissões 10-2025.xlsx"),
      buildSyntheticXlsxBuffer({
        headers: ["Tipo", "Número", "Item", "Status", "Valor", "Criado", "Cancelamento", "Motivo"],
        rows: [
          ["Serviço", "1001", "Comanda 92000001", "Autorizada", "175,00", "15/10/2025 15:05", "", ""],
          ["Serviço", "", "Comanda 92000001", "Negada", "175,00", "15/10/2025 15:01", "", "Erro prefeitura"],
          ["Pacote - Serviço", "1002", "Pacote Trimestral", "Autorizada", "300,00", "19/10/2025 10:00", "", ""],
        ],
      }),
    );

    // Mês 11-2025 precisa ao menos de um JSON vazio para completar a pasta
    await writeFile(
      path.join(m11Dir, "comandas 11-2025.json"),
      JSON.stringify({ esperadas: 0, comandas: [] }),
      "utf8",
    );

    const plan = await analyzeHistory05BFromDisk({
      comandasRootDir: root,
    });

    expect(plan.batchKind).toBe("history_05b");
    expect(plan.summary.totals.commandsTotalInFiles).toBe(6);
    expect(plan.summary.totals.commandsExcludedOpen).toBe(1);
    expect(plan.summary.totals.commandsIncluded).toBe(5);
    expect(plan.summary.totals.customerCommandsIncluded).toBe(4);
    expect(plan.summary.totals.professionalCommandsIncluded).toBe(1);
    expect(plan.summary.totals.customerWalkInWithoutClientCount).toBe(1);

    const cmd1 = plan.commands.find((c) => c.legacyCommandCode === "92000001")!;
    expect(cmd1.grossSubtotalCents).toBe(20000); // 10000 + 10000
    expect(cmd1.itemDiscountsCents).toBe(2000); // 20,00 (não subtraído 2x!)
    expect(cmd1.globalDiscountCents).toBe(500); // 18000 - 17500
    expect(cmd1.globalSurchargeCents).toBe(0);
    expect(cmd1.netTotalCents).toBe(17500);
    expect(cmd1.items[1]?.legacyProfessionalId).toBeNull(); // produto sem CodigoProfissionalComissao

    const cmd2 = plan.commands.find((c) => c.legacyCommandCode === "92000002")!;
    expect(cmd2.legacyCustomerId).toBeNull(); // walk-in
    expect(cmd2.globalSurchargeCents).toBe(1000); // 11000 - 10000
    expect(cmd2.netTotalCents).toBe(11000);

    const cmd3 = plan.commands.find((c) => c.legacyCommandCode === "92000003")!;
    expect(cmd3.status).toBe("cancelled");
    expect(cmd3.netTotalCents).toBe(0);

    const cmd5 = plan.commands.find((c) => c.legacyCommandCode === "92000005")!;
    expect(cmd5.status).toBe("closed");
    expect(cmd5.hadNullItemsPayload).toBe(true);
    expect(cmd5.globalSurchargeCents).toBe(7500);
    expect(cmd5.netTotalCents).toBe(7500);

    const cmdPro = plan.commands.find((c) => c.legacyCommandCode === "92000010")!;
    expect(cmdPro.commandKind).toBe("professional_consumption");
    expect(cmdPro.legacyConsumerProfessionalId).toBe("600001");
    expect(cmdPro.legacyCustomerId).toBeNull();

    // Pagamentos: 2 split (92000001) + 1 cross-month (92000002) + 2 fallback header (92000005 e 92000010)
    expect(plan.summary.totals.paymentsIncluded).toBe(5);
    expect(plan.summary.totals.paymentsSplitCommandCount).toBe(1);
    expect(plan.summary.totals.paymentsCrossMonthMatchedCount).toBe(1);
    expect(plan.summary.totals.paymentsOrphanCount).toBe(0);
    expect(plan.payments.some((p) => p.legacyCommandCode === "92000003")).toBe(
      false,
    );

    // Comissões: 1 settled (Pago=1), 2 legacy_pending_reconciliation (Pago=0), 1 unmatched_no_item
    expect(plan.summary.totals.commissionsIncluded).toBe(3);
    expect(plan.summary.totals.commissionsSettledLegacyPaidCount).toBe(1);
    expect(plan.summary.totals.commissionsPendingReconciliationCount).toBe(2);
    expect(plan.summary.totals.commissionsMatchedToItemCount).toBe(2);

    // Fiscal: 2 incluídas (1 comanda + 1 pacote), 1 Negada ignorada
    expect(plan.summary.totals.fiscalDocumentsIncluded).toBe(2);
    expect(plan.summary.totals.fiscalDeniedSkippedCount).toBe(1);
    expect(plan.summary.totals.fiscalLinkedToCommandCount).toBe(1);
    expect(plan.summary.totals.fiscalPackageWithoutCommandCount).toBe(1);

    // Com includeOpen=true vira delta_05c e inclui a comanda 92000004
    const deltaPlan = await analyzeHistory05BFromDisk({
      comandasRootDir: root,
      includeOpen: true,
      includeDeniedFiscal: true,
    });
    expect(deltaPlan.batchKind).toBe("delta_05c");
    expect(deltaPlan.summary.totals.commandsIncluded).toBe(6);
    expect(deltaPlan.summary.totals.customerOpenIncluded).toBe(1);
    expect(deltaPlan.summary.totals.fiscalDocumentsIncluded).toBe(3);
  });

  it("impõe travas de segurança na CLI 05B (exige --confirm-local-write e recusa modos inválidos)", () => {
    expect(() =>
      parseCli05BArgs([
        "--mode",
        "apply-05b",
        "--org",
        "salao-teste",
        "--location",
        "matriz",
        "--comandas-dir",
        "/tmp/x",
      ]),
    ).toThrow(/--confirm-local-write/);

    expect(() =>
      parseCli05BArgs([
        "--mode",
        "apply-r2",
        "--offline",
        "--confirm-local-write",
        "--org",
        "salao-teste",
        "--location",
        "matriz",
      ]),
    ).toThrow(/--offline/);

    expect(() =>
      parseCli05BArgs([
        "--mode",
        "promote-commissions",
        "--confirm-local-write",
        "--org",
        "salao-teste",
        "--location",
        "matriz",
      ]),
    ).toThrow(/--cutoff-date/);
  });
});
