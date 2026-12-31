/**
 * Catálogos fiscais de referência versionados e pesquisáveis para apoio ao cadastro.
 * Aviso obrigatório: os códigos abaixo servem como seletor oficial estruturado e
 * precisam ser validados pelo contador do estabelecimento antes da ativação em produção.
 */

export const FISCAL_CATALOG_METADATA = {
  serviceCatalogVersion: "LC116-2026 / NBS-2.0 / NT009-2026",
  serviceCatalogSource: "Portal Nacional NFS-e (gov.br/nfse) — vigência 2026",
  merchandiseCatalogVersion: "TIPI-NCM-2026 / MOC-NF-e-4.00",
  merchandiseCatalogSource: "Receita Federal / Portal NF-e / SEFAZ-MT — vigência 2026",
  effectiveFrom: "2026-01-01",
} as const;

export type FiscalCatalogEntry = {
  code: string;
  label: string;
  notes?: string;
};

export const SALON_CNAE_CATALOG: readonly FiscalCatalogEntry[] = [
  {
    code: "9602501",
    label: "9602-5/01 — Cabeleireiros, manicure e pedicure",
    notes: "Atividade principal usual de salões de beleza e barbearias.",
  },
  {
    code: "9602502",
    label: "9602-5/02 — Atividades de estética e outros serviços de cuidados com a beleza",
    notes: "Depilação, design de sobrancelhas, limpeza de pele e estética.",
  },
  {
    code: "4772500",
    label: "4772-5/00 — Comércio varejista de cosméticos, produtos de perfumaria e de higiene pessoal",
    notes: "Comércio varejista de produtos home care/revenda (IE obrigatória para mercadorias).",
  },
];

export const SALON_CTRIBNAC_CATALOG: readonly FiscalCatalogEntry[] = [
  {
    code: "060101",
    label: "06.01.01 — Barbearia, cabeleireiros, manicuros, pedicuros e congêneres",
    notes: "LC 116 item 06.01 — validar enquadramento e ISS municipal com contador.",
  },
  {
    code: "060201",
    label: "06.02.01 — Esteticistas, tratamento de pele, depilação e congêneres",
    notes: "LC 116 item 06.02 — validar enquadramento e ISS municipal com contador.",
  },
  {
    code: "060301",
    label: "06.03.01 — Banhos, duchas, sauna, massagens e congêneres",
    notes: "LC 116 item 06.03 — validar enquadramento e ISS municipal com contador.",
  },
];

export const SALON_NBS_CATALOG: readonly FiscalCatalogEntry[] = [
  {
    code: "122021000",
    label: "1.2202.10.00 — Serviços de cabeleireiros e barbeiros",
  },
  {
    code: "122022000",
    label: "1.2202.20.00 — Serviços de manicure, pedicure e cuidados estéticos",
  },
];

export const SALON_NCM_CATALOG: readonly FiscalCatalogEntry[] = [
  { code: "33051000", label: "3305.10.00 — Xampus (shampoos)" },
  {
    code: "33059000",
    label: "3305.90.00 — Outras preparações capilares (máscaras, óleos, leave-in, protetor térmico)",
  },
  {
    code: "33052000",
    label: "3305.20.00 — Preparações para ondulação ou alisamento permanentes dos cabelos",
  },
  {
    code: "33049990",
    label: "3304.99.90 — Outros produtos de beleza ou de maquiagem e preparações para pele",
  },
  { code: "33043000", label: "3304.30.00 — Preparações para manicuros e pedicuros" },
];

export const MERCHANDISE_CFOP_CATALOG: readonly FiscalCatalogEntry[] = [
  { code: "5102", label: "5102 — Venda de mercadoria adquirida ou recebida de terceiros (interna)" },
  {
    code: "5405",
    label: "5405 — Venda de mercadoria sujeita a ST na condição de substituído (interna)",
  },
  { code: "6102", label: "6102 — Venda de mercadoria adquirida ou recebida de terceiros (interestadual)" },
];

export const MERCHANDISE_CSOSN_CATALOG: readonly FiscalCatalogEntry[] = [
  { code: "102", label: "102 — Tributada pelo Simples Nacional sem permissão de crédito" },
  {
    code: "500",
    label: "500 — ICMS cobrado anteriormente por substituição tributária (substituído)",
  },
  { code: "400", label: "400 — Não tributada pelo Simples Nacional" },
  { code: "101", label: "101 — Tributada pelo Simples Nacional com permissão de crédito" },
];

export type UfFiscalMeta = {
  uf: string;
  cUF: string;
  tzOffset: string;
  nfceConsultationUrlHomolog: string;
  nfceConsultationUrlProd: string;
  nfceQrBaseUrlHomolog: string;
  nfceQrBaseUrlProd: string;
};

export const UF_FISCAL_META: Record<string, UfFiscalMeta> = {
  MT: {
    uf: "MT",
    cUF: "51",
    tzOffset: "-04:00",
    nfceConsultationUrlHomolog: "https://homologacao.sefaz.mt.gov.br/nfce/consultanfce",
    nfceConsultationUrlProd: "https://www.sefaz.mt.gov.br/nfce/consultanfce",
    nfceQrBaseUrlHomolog: "https://homologacao.sefaz.mt.gov.br/nfce/consultanfce",
    nfceQrBaseUrlProd: "https://www.sefaz.mt.gov.br/nfce/consultanfce",
  },
  SP: {
    uf: "SP",
    cUF: "35",
    tzOffset: "-03:00",
    nfceConsultationUrlHomolog: "https://www.homologacao.nfce.fazenda.sp.gov.br/consulta",
    nfceConsultationUrlProd: "https://www.nfce.fazenda.sp.gov.br/consulta",
    nfceQrBaseUrlHomolog: "https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode",
    nfceQrBaseUrlProd: "https://www.nfce.fazenda.sp.gov.br/qrcode",
  },
  GO: {
    uf: "GO",
    cUF: "52",
    tzOffset: "-03:00",
    nfceConsultationUrlHomolog: "https://www.sefaz.go.gov.br/nfce/consulta",
    nfceConsultationUrlProd: "https://www.sefaz.go.gov.br/nfce/consulta",
    nfceQrBaseUrlHomolog: "https://nfewebhomolog.sefaz.go.gov.br/nfeweb/sites/nfce/danfeNFCe",
    nfceQrBaseUrlProd: "https://nfeweb.sefaz.go.gov.br/nfeweb/sites/nfce/danfeNFCe",
  },
  MS: {
    uf: "MS",
    cUF: "50",
    tzOffset: "-04:00",
    nfceConsultationUrlHomolog: "http://www.dfe.ms.gov.br/nfce/consulta",
    nfceConsultationUrlProd: "http://www.dfe.ms.gov.br/nfce/consulta",
    nfceQrBaseUrlHomolog: "http://www.dfe.ms.gov.br/nfce/qrcode",
    nfceQrBaseUrlProd: "http://www.dfe.ms.gov.br/nfce/qrcode",
  },
  PR: {
    uf: "PR",
    cUF: "41",
    tzOffset: "-03:00",
    nfceConsultationUrlHomolog: "http://www.fazenda.pr.gov.br/nfce/consulta",
    nfceConsultationUrlProd: "http://www.fazenda.pr.gov.br/nfce/consulta",
    nfceQrBaseUrlHomolog: "http://www.fazenda.pr.gov.br/nfce/qrcode",
    nfceQrBaseUrlProd: "http://www.fazenda.pr.gov.br/nfce/qrcode",
  },
  MG: {
    uf: "MG",
    cUF: "31",
    tzOffset: "-03:00",
    nfceConsultationUrlHomolog: "https://portalsped.fazenda.mg.gov.br/portalnfce",
    nfceConsultationUrlProd: "https://portalsped.fazenda.mg.gov.br/portalnfce",
    nfceQrBaseUrlHomolog: "https://portalsped.fazenda.mg.gov.br/portalnfce/sistema/qrcode.xhtml",
    nfceQrBaseUrlProd: "https://portalsped.fazenda.mg.gov.br/portalnfce/sistema/qrcode.xhtml",
  },
  RJ: {
    uf: "RJ",
    cUF: "33",
    tzOffset: "-03:00",
    nfceConsultationUrlHomolog: "https://consultadfe.fazenda.rj.gov.br/consultaNFCe",
    nfceConsultationUrlProd: "https://consultadfe.fazenda.rj.gov.br/consultaNFCe",
    nfceQrBaseUrlHomolog: "https://consultadfe.fazenda.rj.gov.br/consultaNFCe/QRCode",
    nfceQrBaseUrlProd: "https://consultadfe.fazenda.rj.gov.br/consultaNFCe/QRCode",
  },
  DF: {
    uf: "DF",
    cUF: "53",
    tzOffset: "-03:00",
    nfceConsultationUrlHomolog: "http://dec.fazenda.df.gov.br/ConsultarNFCe.aspx",
    nfceConsultationUrlProd: "http://dec.fazenda.df.gov.br/ConsultarNFCe.aspx",
    nfceQrBaseUrlHomolog: "http://dec.fazenda.df.gov.br/ConsultarNFCe.aspx",
    nfceQrBaseUrlProd: "http://dec.fazenda.df.gov.br/ConsultarNFCe.aspx",
  },
};

export function getUfFiscalMeta(uf: string): UfFiscalMeta {
  const clean = uf.trim().toUpperCase();
  return (
    UF_FISCAL_META[clean] ?? {
      uf: clean || "MT",
      cUF: "51",
      tzOffset: "-03:00",
      nfceConsultationUrlHomolog: "https://homologacao.sefaz.mt.gov.br/nfce/consultanfce",
      nfceConsultationUrlProd: "https://www.sefaz.mt.gov.br/nfce/consultanfce",
      nfceQrBaseUrlHomolog: "https://homologacao.sefaz.mt.gov.br/nfce/consultanfce",
      nfceQrBaseUrlProd: "https://www.sefaz.mt.gov.br/nfce/consultanfce",
    }
  );
}
