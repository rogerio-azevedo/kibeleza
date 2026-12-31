"use client";

import {
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  Clock,
  Download,
  FileCheck2,
  FileCode2,
  FileText,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Upload,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import {
  cancelFiscalDocumentAction,
  createFiscalIssuerAction,
  drainFiscalQueueAction,
  reconcileFiscalDocumentAction,
  regenerateFiscalPdfAction,
  reprocessFiscalDocumentAction,
  testIssuerCertificateAction,
  updateFiscalIssuerAction,
  uploadIssuerCertificateAction,
  upsertFiscalProductProfileAction,
  upsertFiscalServiceProfileAction,
} from "@/app/actions/fiscal";
import { triggerFiscalNotificationsPoll } from "@/components/fiscal/fiscal-toast-center";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import type {
  FiscalArtifactKind,
  FiscalDocumentType,
  FiscalMerchandiseModel,
  FiscalNfseLayout,
  FiscalOfficialStatus,
  FiscalTaxRegime,
} from "@/db/schema/fiscal";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import {
  FISCAL_CATALOG_METADATA,
  MERCHANDISE_CFOP_CATALOG,
  MERCHANDISE_CSOSN_CATALOG,
  SALON_CNAE_CATALOG,
  SALON_CTRIBNAC_CATALOG,
  SALON_NBS_CATALOG,
  SALON_NCM_CATALOG,
} from "@/modules/fiscal/catalogs";
import type { FiscalWorkerHealthDTO } from "@/modules/fiscal/operations-service";
import {
  FISCAL_DOCUMENT_TYPE_LABELS,
  FISCAL_ENVIRONMENT_LABELS,
  FISCAL_MERCHANDISE_MODEL_LABELS,
  FISCAL_OFFICIAL_STATUS_LABELS,
  FISCAL_PROCESSING_STATUS_LABELS,
  FISCAL_TAX_REGIME_LABELS,
  type FiscalDocumentSummaryDTO,
  type FiscalIssuerDTO,
  type FiscalProductProfileDTO,
  type FiscalServiceProfileDTO,
} from "@/modules/fiscal/schemas";

const selectClass =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function officialVariant(
  status: FiscalOfficialStatus,
): "success" | "destructive" | "warning" | "info" | "outline" {
  switch (status) {
    case "authorized":
      return "success";
    case "rejected_fixable":
    case "rejected_final":
      return "destructive";
    case "cancellation_requested":
    case "cancelled":
      return "warning";
    case "pending":
      return "info";
    default:
      return "outline";
  }
}

function pdfKindForDoc(doc: FiscalDocumentSummaryDTO): FiscalArtifactKind {
  if (doc.documentType === "nfse") return "danfse_pdf";
  if (doc.documentType === "nfce_65") return "danfe_nfce_65_pdf";
  return "danfe_55_pdf";
}

export function FiscalCenterManager({
  organizationSlug,
  locationSlug,
  locationName,
  initialDocuments,
  initialHealth,
  initialIssuers,
  initialServiceProfiles,
  initialProductProfiles,
  servicesOptions,
  productsOptions,
  permissions,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  initialDocuments: FiscalDocumentSummaryDTO[];
  initialHealth: FiscalWorkerHealthDTO;
  initialIssuers: FiscalIssuerDTO[];
  initialServiceProfiles: FiscalServiceProfileDTO[];
  initialProductProfiles: FiscalProductProfileDTO[];
  servicesOptions: Array<{ id: string; name: string }>;
  productsOptions: Array<{ id: string; name: string; sku: string | null }>;
  permissions: {
    canManageIssuers: boolean;
    canManageTaxConfig: boolean;
    canReprocess: boolean;
    canCancel: boolean;
  };
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;
  const apiBase = `/api/organizations/${organizationSlug}/locations/${locationSlug}/fiscal`;

  const [activeTab, setActiveTab] = useState<"documents" | "issuers" | "profiles">(
    "documents",
  );
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Filtros de documentos
  const [search, setSearch] = useState("");
  const [docTypeFilter, setDocTypeFilter] = useState<FiscalDocumentType | "all">(
    "all",
  );
  const [statusFilter, setStatusFilter] = useState<FiscalOfficialStatus | "all">(
    "all",
  );
  const [pendingOnly, setPendingOnly] = useState(false);

  // Dialog cancelar nota
  const [cancellingDoc, setCancellingDoc] =
    useState<FiscalDocumentSummaryDTO | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancelReasonId = useId();

  // Sheet novo emissor
  const [newIssuerOpen, setNewIssuerOpen] = useState(false);
  const [niCnpj, setNiCnpj] = useState("");
  const [niLegalName, setNiLegalName] = useState("");
  const [niTradeName, setNiTradeName] = useState("");
  const [niPostalCode, setNiPostalCode] = useState("78005100");
  const [niStreet, setNiStreet] = useState("");
  const [niNumber, setNiNumber] = useState("");
  const [niNeighborhood, setNiNeighborhood] = useState("");
  const [niCity, setNiCity] = useState("Cuiabá");
  const [niUf, setNiUf] = useState("MT");
  const [niIbge, setNiIbge] = useState("5103403");
  const [niIm, setNiIm] = useState("");
  const [niIe, setNiIe] = useState("");
  const [niCnae, setNiCnae] = useState("9602501");
  const [niRegime, setNiRegime] = useState<FiscalTaxRegime>("simples_nacional");

  // Sheet configurar emissão do emissor
  const [editingIssuer, setEditingIssuer] = useState<FiscalIssuerDTO | null>(
    null,
  );
  const [eiEmissionEnabled, setEiEmissionEnabled] = useState(false);
  const [eiNfseEnabled, setEiNfseEnabled] = useState(false);
  const [eiNfseLayout, setEiNfseLayout] = useState<FiscalNfseLayout>("nt009");
  const [eiMerchModel, setEiMerchModel] =
    useState<FiscalMerchandiseModel>("none");
  const [eiCscId, setEiCscId] = useState("");
  const [eiCscToken, setEiCscToken] = useState("");
  const [eiIe, setEiIe] = useState("");

  // Sheet certificado A1
  const [certIssuer, setCertIssuer] = useState<FiscalIssuerDTO | null>(null);
  const [certBase64, setCertBase64] = useState("");
  const [certFileName, setCertFileName] = useState("");
  const [certPassword, setCertPassword] = useState("");
  const [certError, setCertError] = useState<string | null>(null);

  // Sheet perfil de serviço
  const [svcProfOpen, setSvcProfOpen] = useState(false);
  const [spIssuerId, setSpIssuerId] = useState(initialIssuers[0]?.id ?? "");
  const [spServiceId, setSpServiceId] = useState("");
  const [spName, setSpName] = useState("Serviços de Beleza Padrão");
  const [spCnae, setSpCnae] = useState("9602501");
  const [spCTribNac, setSpCTribNac] = useState("060101");
  const [spNbs, setSpNbs] = useState("122021000");
  const [spIssRate, setSpIssRate] = useState("2");
  const [spIssRetained, setSpIssRetained] = useState(false);

  // Sheet perfil fiscal de produto
  const [prodProfOpen, setProdProfOpen] = useState(false);
  const [ppProductId, setPpProductId] = useState(productsOptions[0]?.id ?? "");
  const [ppNcm, setPpNcm] = useState("33051000");
  const [ppCfopInt, setPpCfopInt] = useState("5102");
  const [ppCfopExt, setPpCfopExt] = useState("6102");
  const [ppCsosn, setPpCsosn] = useState("102");
  const [ppCest, setPpCest] = useState("");

  const filteredDocuments = useMemo(() => {
    return initialDocuments.filter((doc) => {
      if (docTypeFilter !== "all" && doc.documentType !== docTypeFilter) {
        return false;
      }
      if (statusFilter !== "all" && doc.officialStatus !== statusFilter) {
        return false;
      }
      if (pendingOnly) {
        const isPend =
          doc.officialStatus === "rejected_fixable" ||
          doc.officialStatus === "pending" ||
          doc.processingStatus === "reconciliation_required" ||
          doc.processingStatus === "manual_review" ||
          doc.processingStatus === "retry_scheduled" ||
          doc.pdfStatus === "failed";
        if (!isPend) return false;
      }
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = [
          String(doc.commandNumber),
          String(doc.documentNumber ?? ""),
          doc.accessKey ?? "",
          doc.issuerLegalName,
          doc.rejectionCode ?? "",
          doc.rejectionMessage ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [docTypeFilter, initialDocuments, pendingOnly, search, statusFilter]);

  function openIssuerSettings(issuer: FiscalIssuerDTO) {
    setEditingIssuer(issuer);
    setEiEmissionEnabled(issuer.emissionEnabled);
    setEiNfseEnabled(issuer.nfseEnabled);
    setEiNfseLayout(issuer.nfseLayoutVersion);
    setEiMerchModel(issuer.merchandiseModel);
    setEiCscId(issuer.nfceCscId ?? "");
    setEiCscToken("");
    setEiIe(issuer.stateRegistration ?? "");
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCertFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const idx = result.indexOf(",");
      setCertBase64(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.readAsDataURL(file);
  }

  function handleDrainQueue() {
    setFeedback(null);
    startTransition(async () => {
      const res = await drainFiscalQueueAction({
        organizationSlug,
        locationSlug,
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setFeedback({
        type: "success",
        text: `Varredura da fila concluída: ${res.data.processed} tarefa(s) processada(s).`,
      });
      triggerFiscalNotificationsPoll();
      router.refresh();
    });
  }

  function handleReprocess(docId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await reprocessFiscalDocumentAction({
        organizationSlug,
        locationSlug,
        documentId: docId,
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setFeedback({
        type: "success",
        text: "Documento reenfileirado com snapshots atualizados (sem duplicar venda, estoque ou comissões).",
      });
      triggerFiscalNotificationsPoll();
      router.refresh();
    });
  }

  function handleReconcile(docId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await reconcileFiscalDocumentAction({
        organizationSlug,
        locationSlug,
        documentId: docId,
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setFeedback({
        type: "success",
        text: `Consulta de conciliação executada (${res.data.processed} etapa).`,
      });
      triggerFiscalNotificationsPoll();
      router.refresh();
    });
  }

  function handleRegeneratePdf(docId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await regenerateFiscalPdfAction({
        organizationSlug,
        locationSlug,
        documentId: docId,
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setFeedback({
        type: "success",
        text: "PDF auxiliar regenerado sem reenviar a nota à autoridade.",
      });
      router.refresh();
    });
  }

  function handleConfirmCancel() {
    if (!cancellingDoc) return;
    setCancelError(null);
    if (cancelReason.trim().length < 15) {
      setCancelError(
        "Informe justificativa formal com pelo menos 15 caracteres.",
      );
      return;
    }
    startTransition(async () => {
      const res = await cancelFiscalDocumentAction({
        organizationSlug,
        locationSlug,
        documentId: cancellingDoc.id,
        reason: cancelReason.trim(),
      });
      if (!res.ok) {
        setCancelError(res.error);
        return;
      }
      setCancellingDoc(null);
      setCancelReason("");
      setFeedback({
        type: "success",
        text: "Solicitação de cancelamento formal enviada à fila fiscal.",
      });
      triggerFiscalNotificationsPoll();
      router.refresh();
    });
  }

  function handleCreateIssuer() {
    setFeedback(null);
    startTransition(async () => {
      const res = await createFiscalIssuerAction({
        organizationSlug,
        locationSlug,
        input: {
          cnpj: niCnpj,
          legalName: niLegalName,
          tradeName: niTradeName || null,
          postalCode: niPostalCode,
          street: niStreet,
          number: niNumber,
          neighborhood: niNeighborhood,
          city: niCity,
          uf: niUf,
          ibgeMunicipalityCode: niIbge,
          municipalRegistration: niIm || null,
          stateRegistration: niIe || null,
          cnae: niCnae,
          taxRegime: niRegime,
        },
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setNewIssuerOpen(false);
      setFeedback({
        type: "success",
        text: "Estabelecimento emissor cadastrado (emissão desativada por padrão até envio de certificado A1 e revisão).",
      });
      router.refresh();
    });
  }

  function handleSaveIssuerConfig() {
    if (!editingIssuer) return;
    setFeedback(null);
    startTransition(async () => {
      const payload: Record<string, unknown> = {
        expectedVersion: editingIssuer.version,
        emissionEnabled: eiEmissionEnabled,
        nfseEnabled: eiNfseEnabled,
        nfseLayoutVersion: eiNfseLayout,
        merchandiseModel: eiMerchModel,
        nfce65Enabled: eiMerchModel === "65",
        nfe55Enabled: eiMerchModel === "55",
        stateRegistration: eiIe.trim() ? eiIe.trim() : null,
        nfceCscId: eiCscId.trim() ? eiCscId.trim() : null,
      };
      if (eiCscToken.trim().length > 0) {
        payload.nfceCscToken = eiCscToken.trim();
      }
      const res = await updateFiscalIssuerAction({
        organizationSlug,
        locationSlug,
        issuerId: editingIssuer.id,
        input: payload,
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setEditingIssuer(null);
      setFeedback({
        type: "success",
        text: "Parâmetros fiscais do estabelecimento atualizados.",
      });
      router.refresh();
    });
  }

  function handleUploadCertificate() {
    if (!certIssuer) return;
    setCertError(null);
    if (!certBase64 || !certPassword) {
      setCertError("Selecione o arquivo .pfx/.p12 e informe a senha do certificado.");
      return;
    }
    startTransition(async () => {
      const res = await uploadIssuerCertificateAction({
        organizationSlug,
        locationSlug,
        issuerId: certIssuer.id,
        pfxBase64: certBase64,
        password: certPassword,
      });
      if (!res.ok) {
        setCertError(res.error);
        return;
      }
      setCertIssuer(null);
      setCertBase64("");
      setCertPassword("");
      setCertFileName("");
      setFeedback({
        type: "success",
        text: "Certificado digital A1 validado e armazenado com criptografia AES-256-GCM.",
      });
      router.refresh();
    });
  }

  function handleTestCertificate(issuerId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await testIssuerCertificateAction({
        organizationSlug,
        locationSlug,
        issuerId,
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setFeedback({ type: "success", text: res.data.message });
      router.refresh();
    });
  }

  function handleSaveServiceProfile() {
    setFeedback(null);
    startTransition(async () => {
      const res = await upsertFiscalServiceProfileAction({
        organizationSlug,
        locationSlug,
        input: {
          issuerId: spIssuerId,
          serviceId: spServiceId || null,
          name: spName,
          catalogVersion: FISCAL_CATALOG_METADATA.serviceCatalogVersion,
          catalogSource: FISCAL_CATALOG_METADATA.serviceCatalogSource,
          effectiveFrom: FISCAL_CATALOG_METADATA.effectiveFrom,
          cnae: spCnae,
          cTribNac: spCTribNac,
          nbsCode: spNbs || null,
          issRateBps: spIssRate,
          issRetained: spIssRetained,
        },
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setSvcProfOpen(false);
      setFeedback({
        type: "success",
        text: "Perfil tributário de serviço salvo com sucesso.",
      });
      router.refresh();
    });
  }

  function handleSaveProductProfile() {
    setFeedback(null);
    startTransition(async () => {
      const res = await upsertFiscalProductProfileAction({
        organizationSlug,
        locationSlug,
        input: {
          productId: ppProductId,
          ncm: ppNcm,
          cest: ppCest || null,
          cfopInternal: ppCfopInt,
          cfopInterstate: ppCfopExt,
          csosn: ppCsosn,
          catalogVersion: FISCAL_CATALOG_METADATA.merchandiseCatalogVersion,
          effectiveFrom: FISCAL_CATALOG_METADATA.effectiveFrom,
        },
      });
      if (!res.ok) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setProdProfOpen(false);
      setFeedback({
        type: "success",
        text: "Classificação fiscal do produto salva com sucesso.",
      });
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            Central fiscal · {locationName}
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Faturamento fiscal, fila e emissores
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Acompanhe NFS-e Nacional, NFC-e (modelo 65) e NF-e (modelo 55),
            trate pendências sem duplicar vendas e baixe XML/PDF com auditoria.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {permissions.canReprocess ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={handleDrainQueue}
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Processar fila agora
            </Button>
          ) : null}
          {permissions.canManageIssuers ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setNewIssuerOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Novo emissor
            </Button>
          ) : null}
        </div>
      </div>

      {/* Aviso explícito de homologação / simulação e gate NFC-e 65 */}
      <Alert variant="warning">
        <strong>Ambiente de homologação e simulação ativa:</strong> nenhuma nota
        é transmitida à SEFAZ ou SEFIN Nacional real neste ambiente. Certificados
        de demonstração são sintéticos e a ativação de produção (incluindo NFC-e
        modelo 65 em MT) exige credenciamento estadual, CSC real e aprovação do
        contador.
      </Alert>

      {feedback ? (
        <Alert variant={feedback.type === "error" ? "destructive" : "success"}>
          {feedback.text}
        </Alert>
      ) : null}

      {/* KPIs de saúde da fila e do worker */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">
              Autorizadas
            </p>
            <p className="mt-1 text-2xl font-semibold text-emerald-700">
              {initialHealth.authorizedCount}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">
              Rejeitadas / pendentes
            </p>
            <p className="mt-1 text-2xl font-semibold text-red-700">
              {initialHealth.rejectedCount}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">
              Fila / processando
            </p>
            <p className="mt-1 text-2xl font-semibold text-foreground">
              {initialHealth.queuedCount + initialHealth.processingCount}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">
              Conciliação / revisão
            </p>
            <p className="mt-1 text-2xl font-semibold text-amber-700">
              {initialHealth.reconciliationCount +
                initialHealth.manualReviewCount}
            </p>
          </CardContent>
        </Card>
        <Card className="col-span-2 lg:col-span-1">
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">
              Latência média worker
            </p>
            <p className="mt-1 text-2xl font-semibold text-foreground">
              {initialHealth.avgLatencyMs !== null
                ? `${initialHealth.avgLatencyMs} ms`
                : "—"}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Abas */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-2">
        <Button
          type="button"
          variant={activeTab === "documents" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("documents")}
        >
          <FileCheck2 className="h-4 w-4" aria-hidden="true" />
          Documentos e fila ({initialDocuments.length})
        </Button>
        <Button
          type="button"
          variant={activeTab === "issuers" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("issuers")}
        >
          <Building2 className="h-4 w-4" aria-hidden="true" />
          Emissores e Certificado A1 ({initialIssuers.length})
        </Button>
        <Button
          type="button"
          variant={activeTab === "profiles" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("profiles")}
        >
          <Tag className="h-4 w-4" aria-hidden="true" />
          Perfis tributários ({initialServiceProfiles.length + initialProductProfiles.length})
        </Button>
      </div>

      {/* =====================================================================
          ABA 1: DOCUMENTOS E FILA FISCAL
      ===================================================================== */}
      {activeTab === "documents" ? (
        <div className="space-y-4">
          <Card>
            <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  placeholder="Comanda, número, chave ou motivo..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                  aria-label="Buscar documentos fiscais"
                />
              </div>

              <select
                value={docTypeFilter}
                onChange={(e) =>
                  setDocTypeFilter(e.target.value as FiscalDocumentType | "all")
                }
                className={selectClass}
                aria-label="Filtrar por tipo de documento"
              >
                <option value="all">Todos os modelos</option>
                <option value="nfse">NFS-e (Serviços)</option>
                <option value="nfce_65">NFC-e (Modelo 65)</option>
                <option value="nfe_55">NF-e (Modelo 55)</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as FiscalOfficialStatus | "all")
                }
                className={selectClass}
                aria-label="Filtrar por situação fiscal"
              >
                <option value="all">Todas as situações</option>
                <option value="authorized">Autorizadas</option>
                <option value="pending">Pendentes</option>
                <option value="rejected_fixable">Rejeitadas (corrigíveis)</option>
                <option value="rejected_final">Rejeitadas (finais)</option>
                <option value="cancelled">Canceladas</option>
              </select>

              <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[10px] border border-input bg-card px-3.5 text-sm">
                <input
                  type="checkbox"
                  checked={pendingOnly}
                  onChange={(e) => setPendingOnly(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                <span>Somente pendências</span>
              </label>
            </CardContent>
          </Card>

          {filteredDocuments.length === 0 ? (
            <EmptyState
              icon={<FileText className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum documento fiscal encontrado"
              description="Ajuste os filtros ou feche uma comanda com serviços/produtos para acompanhar o faturamento fiscal aqui."
            />
          ) : (
            <div className="space-y-3">
              {filteredDocuments.map((doc) => {
                const pdfKind = pdfKindForDoc(doc);
                const hasPdf = doc.artifacts.some(
                  (a) => a.artifactKind === pdfKind,
                );
                const hasXml = doc.artifacts.some(
                  (a) => a.artifactKind === "authorized_xml",
                );
                const hasCancelXml = doc.artifacts.some(
                  (a) => a.artifactKind === "cancel_xml",
                );

                return (
                  <Card key={doc.id}>
                    <CardContent className="p-4 space-y-3">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              {FISCAL_DOCUMENT_TYPE_LABELS[doc.documentType]}
                            </span>
                            {doc.documentNumber ? (
                              <Badge variant="outline">
                                nº {doc.documentNumber} · Série {doc.series ?? "1"}
                              </Badge>
                            ) : (
                              <Badge variant="outline">Sem numeração reservada</Badge>
                            )}
                            <Link
                              href={`${unitBase}/comandas/${doc.commandId}`}
                              className="text-xs font-medium text-primary underline underline-offset-2"
                            >
                              Comanda #{doc.commandNumber}
                            </Link>
                            {doc.isSimulation || doc.environment !== "producao" ? (
                              <Badge variant="warning">
                                Homologação / Simulação
                              </Badge>
                            ) : null}
                          </div>

                          <p className="text-xs text-muted-foreground">
                            Emissor: {doc.issuerLegalName} ({doc.issuerCnpjMasked}) ·{" "}
                            Criado em {formatDateTimePtBr(doc.createdAt)} · Leiaute{" "}
                            {doc.layoutVersion}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                          <Badge variant={officialVariant(doc.officialStatus)}>
                            {doc.officialStatus === "authorized" ? (
                              <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />
                            ) : doc.officialStatus === "rejected_fixable" ||
                              doc.officialStatus === "rejected_final" ? (
                              <XCircle className="mr-1 h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Clock className="mr-1 h-3 w-3" aria-hidden="true" />
                            )}
                            {FISCAL_OFFICIAL_STATUS_LABELS[doc.officialStatus]}
                          </Badge>
                          <Badge variant="outline">
                            Fila: {FISCAL_PROCESSING_STATUS_LABELS[doc.processingStatus]}
                          </Badge>
                          <span className="text-sm font-semibold text-foreground">
                            {formatCurrencyCentsPtBr(doc.netCents)}
                          </span>
                        </div>
                      </div>

                      {doc.accessKey ? (
                        <p className="text-xs text-muted-foreground break-all">
                          Chave: <span className="font-mono">{doc.accessKey}</span>
                          {doc.protocolNumber ? (
                            <>
                              {" "}
                              · Protocolo:{" "}
                              <span className="font-mono">{doc.protocolNumber}</span>
                            </>
                          ) : null}
                        </p>
                      ) : null}

                      {doc.rejectionMessage &&
                      doc.officialStatus !== "authorized" ? (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/75 p-2.5 text-xs text-red-900">
                          <AlertTriangle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-700"
                            aria-hidden="true"
                          />
                          <span>
                            {doc.rejectionCode ? `[${doc.rejectionCode}] ` : ""}
                            {doc.rejectionMessage}
                          </span>
                        </div>
                      ) : null}

                      {doc.cancellationReason ? (
                        <p className="text-xs text-amber-900 bg-amber-50/75 border border-amber-200 rounded-lg px-2.5 py-2">
                          Cancelamento: {doc.cancellationReason}
                          {doc.cancellationProtocol
                            ? ` (Protocolo ${doc.cancellationProtocol})`
                            : ""}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {hasPdf ? (
                          <a
                            href={`${apiBase}/documents/${doc.id}/artifacts/${pdfKind}`}
                            className={buttonVariants({
                              variant: "secondary",
                              size: "sm",
                            })}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Baixar PDF
                          </a>
                        ) : null}
                        {hasXml ? (
                          <a
                            href={`${apiBase}/documents/${doc.id}/artifacts/authorized_xml`}
                            className={buttonVariants({
                              variant: "outline",
                              size: "sm",
                            })}
                          >
                            <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Baixar XML
                          </a>
                        ) : null}
                        {hasCancelXml ? (
                          <a
                            href={`${apiBase}/documents/${doc.id}/artifacts/cancel_xml`}
                            className={buttonVariants({
                              variant: "outline",
                              size: "sm",
                            })}
                          >
                            <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                            XML Cancelamento
                          </a>
                        ) : null}

                        {doc.officialStatus === "authorized" &&
                        doc.pdfStatus !== "ready" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleRegeneratePdf(doc.id)}
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            Gerar PDF
                          </Button>
                        ) : null}

                        {permissions.canReprocess &&
                        (doc.officialStatus === "rejected_fixable" ||
                          doc.processingStatus === "manual_review" ||
                          doc.processingStatus === "failed") ? (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleReprocess(doc.id)}
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            Reprocessar
                          </Button>
                        ) : null}

                        {permissions.canReprocess &&
                        doc.accessKey &&
                        doc.officialStatus === "pending" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleReconcile(doc.id)}
                          >
                            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            Conciliar agora
                          </Button>
                        ) : null}

                        {permissions.canCancel &&
                        doc.officialStatus === "authorized" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-red-700 hover:bg-red-50 hover:text-red-800"
                            disabled={pending}
                            onClick={() => {
                              setCancellingDoc(doc);
                              setCancelReason("");
                              setCancelError(null);
                            }}
                          >
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                            Cancelar nota
                          </Button>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* =====================================================================
          ABA 2: EMISSORES E CERTIFICADO A1
      ===================================================================== */}
      {activeTab === "issuers" ? (
        <div className="space-y-4">
          {initialIssuers.length === 0 ? (
            <EmptyState
              icon={<Building2 className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum estabelecimento emissor cadastrado"
              description="Cadastre o CNPJ emissor desta unidade, envie o certificado digital A1 e revise os perfis tributários antes de habilitar emissões."
            />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {initialIssuers.map((issuer) => (
                <Card key={issuer.id}>
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <CardTitle className="text-base">
                          {issuer.legalName}
                        </CardTitle>
                        <CardDescription>
                          CNPJ {issuer.cnpj} ·{" "}
                          {FISCAL_TAX_REGIME_LABELS[issuer.taxRegime]} ·{" "}
                          {issuer.city}/{issuer.uf} (IBGE {issuer.ibgeMunicipalityCode})
                        </CardDescription>
                      </div>
                      <Badge
                        variant={issuer.emissionEnabled ? "success" : "outline"}
                      >
                        {issuer.emissionEnabled
                          ? "Emissão ativa"
                          : "Emissão OFF"}
                      </Badge>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2 rounded-[10px] border border-border bg-muted/30 p-3">
                      <div>
                        <span className="text-muted-foreground block">
                          NFS-e Serviços
                        </span>
                        <span className="font-semibold text-foreground">
                          {issuer.nfseEnabled
                            ? `Ativa · ${issuer.nfseLayoutVersion.toUpperCase()} · ${FISCAL_ENVIRONMENT_LABELS[issuer.nfseEnvironment]}`
                            : "Desativada"}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block">
                          Mercadorias
                        </span>
                        <span className="font-semibold text-foreground">
                          {FISCAL_MERCHANDISE_MODEL_LABELS[issuer.merchandiseModel]}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block">
                          IM / IE
                        </span>
                        <span className="font-medium text-foreground">
                          IM: {issuer.municipalRegistration ?? "—"} · IE:{" "}
                          {issuer.stateRegistration ?? "—"}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block">
                          CSC NFC-e 65
                        </span>
                        <span className="font-medium text-foreground">
                          {issuer.hasNfceCscConfigured
                            ? `Configurado (ID ${issuer.nfceCscId ?? "-"} · token protegido)`
                            : "Não configurado"}
                        </span>
                      </div>
                    </div>

                    {/* Metadados do Certificado A1 (jamais exibe senha/PFX) */}
                    <div className="rounded-[10px] border border-border p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-semibold text-foreground">
                          <KeyRound
                            className="h-3.5 w-3.5 text-primary"
                            aria-hidden="true"
                          />
                          Certificado Digital A1
                        </span>
                        {issuer.activeCertificate ? (
                          <Badge
                            variant={
                              issuer.activeCertificate.expiryStatus === "valid"
                                ? "success"
                                : issuer.activeCertificate.expiryStatus ===
                                    "expiring_soon"
                                  ? "warning"
                                  : "destructive"
                            }
                          >
                            {issuer.activeCertificate.isSynthetic
                              ? "Sintético (Homologação)"
                              : issuer.activeCertificate.expiryStatus === "valid"
                                ? "Vigente"
                                : issuer.activeCertificate.expiryStatus ===
                                    "expiring_soon"
                                  ? "Vencendo"
                                  : "Expirado"}
                          </Badge>
                        ) : (
                          <Badge variant="outline">Não instalado</Badge>
                        )}
                      </div>

                      {issuer.activeCertificate ? (
                        <div className="space-y-0.5 text-muted-foreground">
                          <p>
                            Titular: {issuer.activeCertificate.subjectCnMasked}
                            {!issuer.activeCertificate.subjectCnMasked.includes(
                              issuer.activeCertificate.holderCnpjMasked,
                            )
                              ? ` (${issuer.activeCertificate.holderCnpjMasked})`
                              : ""}
                          </p>
                          <p>
                            Validade:{" "}
                            {formatDateTimePtBr(
                              issuer.activeCertificate.validUntil,
                            )}{" "}
                            · Criptografia AES-256-GCM (
                            {issuer.activeCertificate.encryptionKeyVersion})
                          </p>
                          {issuer.activeCertificate.lastTestMessage ? (
                            <p className="text-foreground/85">
                              Último teste:{" "}
                              {issuer.activeCertificate.lastTestMessage}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-muted-foreground">
                          Envie um certificado A1 (.pfx/.p12) para habilitar
                          assinatura digital XMLDSig.
                        </p>
                      )}
                    </div>

                    {permissions.canManageIssuers ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openIssuerSettings(issuer)}
                        >
                          <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Configurar emissão
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setCertIssuer(issuer);
                            setCertBase64("");
                            setCertPassword("");
                            setCertFileName("");
                            setCertError(null);
                          }}
                        >
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          {issuer.activeCertificate
                            ? "Renovar A1"
                            : "Enviar A1 (.pfx)"}
                        </Button>
                        {issuer.activeCertificate ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleTestCertificate(issuer.id)}
                          >
                            <ShieldCheck
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Testar em homologação
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* =====================================================================
          ABA 3: PERFIS TRIBUTÁRIOS (SERVIÇOS E PRODUTOS)
      ===================================================================== */}
      {activeTab === "profiles" ? (
        <div className="space-y-6">
          <Alert variant="info">
            Catálogos de referência versionados (
            {FISCAL_CATALOG_METADATA.serviceCatalogVersion} ·{" "}
            {FISCAL_CATALOG_METADATA.merchandiseCatalogVersion}). Revise todos os
            enquadramentos (cTribNac, ISS, IBS/CBS, NCM, CFOP, CSOSN) com o
            contador antes de habilitar produção.
          </Alert>

          {/* Perfis de serviços */}
          <Card>
            <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-base">
                  Perfis fiscais de serviços (NFS-e Nacional)
                </CardTitle>
                <CardDescription>
                  Serviços com perfis fiscais distintos são separados
                  automaticamente em NFS-e independentes.
                </CardDescription>
              </div>
              {permissions.canManageTaxConfig && initialIssuers.length > 0 ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setSpIssuerId(initialIssuers[0]!.id);
                    setSvcProfOpen(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Configurar perfil de serviço
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-2.5">
              {initialServiceProfiles.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhum perfil fiscal de serviço cadastrado ainda.
                </p>
              ) : (
                initialServiceProfiles.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-muted/25 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-semibold text-foreground">
                        {p.name} ·{" "}
                        {p.serviceName ?? "Padrão geral do estabelecimento"}
                      </p>
                      <p className="text-muted-foreground">
                        Emissor: {p.issuerName} · CNAE {p.cnae} · cTribNac{" "}
                        {p.cTribNac} · NBS {p.nbsCode ?? "—"} · IBS/CBS CST{" "}
                        {p.ibsCbsCst}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">
                        ISS {(p.issRateBps / 100).toFixed(2).replace(".", ",")}%
                        {p.issRetained ? " (Retido)" : ""}
                      </Badge>
                      <Badge variant="info">{p.catalogVersion}</Badge>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {/* Perfis fiscais de produtos */}
          <Card>
            <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-base">
                  Classificação fiscal de mercadorias (NFC-e 65 / NF-e 55)
                </CardTitle>
                <CardDescription>
                  Vinculada diretamente ao catálogo unificado de produtos sem
                  duplicar cadastros.
                </CardDescription>
              </div>
              {permissions.canManageTaxConfig && productsOptions.length > 0 ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setPpProductId(productsOptions[0]!.id);
                    setProdProfOpen(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Classificar produto
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-2.5">
              {initialProductProfiles.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhuma classificação fiscal de produto cadastrada ainda.
                </p>
              ) : (
                initialProductProfiles.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-muted/25 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-semibold text-foreground">
                        {p.productName}{" "}
                        {p.productSku ? `(${p.productSku})` : ""}
                      </p>
                      <p className="text-muted-foreground">
                        NCM {p.ncm} · CFOP {p.cfopInternal}/{p.cfopInterstate} ·
                        CSOSN {p.csosn} · PIS/COFINS {p.pisCst}/{p.cofinsCst}
                      </p>
                    </div>
                    <Badge variant="info">{p.catalogVersion}</Badge>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* =====================================================================
          SHEETS E DIALOGS
      ===================================================================== */}

      {/* Dialog Cancelar Nota */}
      <ConfirmDialog
        open={cancellingDoc !== null}
        onOpenChange={(open) => {
          if (!open) setCancellingDoc(null);
        }}
        title="Solicitar cancelamento formal da nota?"
        description={
          cancellingDoc
            ? `${FISCAL_DOCUMENT_TYPE_LABELS[cancellingDoc.documentType]} nº ${cancellingDoc.documentNumber ?? ""}. O cancelamento é enviado à autoridade fiscal e não altera nem estorna automaticamente o caixa ou estoque.`
            : ""
        }
        confirmLabel="Enviar pedido de cancelamento"
        destructive
        pending={pending}
        onConfirm={handleConfirmCancel}
      >
        <div className="space-y-3">
          {cancelError ? <Alert variant="destructive">{cancelError}</Alert> : null}
          <Field
            label="Justificativa formal (mínimo 15 caracteres)"
            htmlFor={cancelReasonId}
            required
          >
            <Input
              id={cancelReasonId}
              type="text"
              placeholder="Ex.: Erro de preenchimento identificado após fechamento"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </Field>
        </div>
      </ConfirmDialog>

      {/* Sheet Novo Emissor */}
      <Sheet
        open={newIssuerOpen}
        onOpenChange={setNewIssuerOpen}
        size="md"
        title="Novo estabelecimento emissor"
        description="Cadastrado com emissão fiscal desativada (OFF) por padrão."
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="CNPJ" htmlFor="ni-cnpj" required>
              <Input
                id="ni-cnpj"
                value={niCnpj}
                onChange={(e) => setNiCnpj(e.target.value)}
                placeholder="00.000.000/0001-00"
              />
            </Field>
            <Field label="Regime tributário" htmlFor="ni-regime" required>
              <select
                id="ni-regime"
                value={niRegime}
                onChange={(e) => setNiRegime(e.target.value as FiscalTaxRegime)}
                className={selectClass}
              >
                {Object.entries(FISCAL_TAX_REGIME_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Razão social" htmlFor="ni-legal" required>
            <Input
              id="ni-legal"
              value={niLegalName}
              onChange={(e) => setNiLegalName(e.target.value)}
            />
          </Field>
          <Field label="Nome fantasia" htmlFor="ni-trade">
            <Input
              id="ni-trade"
              value={niTradeName}
              onChange={(e) => setNiTradeName(e.target.value)}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="CEP" htmlFor="ni-cep" required>
              <Input
                id="ni-cep"
                value={niPostalCode}
                onChange={(e) => setNiPostalCode(e.target.value)}
              />
            </Field>
            <Field label="UF" htmlFor="ni-uf" required>
              <Input
                id="ni-uf"
                value={niUf}
                onChange={(e) => setNiUf(e.target.value)}
                maxLength={2}
              />
            </Field>
            <Field label="Cód. IBGE" htmlFor="ni-ibge" required>
              <Input
                id="ni-ibge"
                value={niIbge}
                onChange={(e) => setNiIbge(e.target.value)}
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Field label="Logradouro" htmlFor="ni-street" required>
                <Input
                  id="ni-street"
                  value={niStreet}
                  onChange={(e) => setNiStreet(e.target.value)}
                />
              </Field>
            </div>
            <Field label="Número" htmlFor="ni-num" required>
              <Input
                id="ni-num"
                value={niNumber}
                onChange={(e) => setNiNumber(e.target.value)}
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bairro" htmlFor="ni-neigh" required>
              <Input
                id="ni-neigh"
                value={niNeighborhood}
                onChange={(e) => setNiNeighborhood(e.target.value)}
              />
            </Field>
            <Field label="Cidade" htmlFor="ni-city" required>
              <Input
                id="ni-city"
                value={niCity}
                onChange={(e) => setNiCity(e.target.value)}
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="CNAE principal" htmlFor="ni-cnae" required>
              <select
                id="ni-cnae"
                value={niCnae}
                onChange={(e) => setNiCnae(e.target.value)}
                className={selectClass}
              >
                {SALON_CNAE_CATALOG.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Inscrição Municipal" htmlFor="ni-im">
              <Input
                id="ni-im"
                value={niIm}
                onChange={(e) => setNiIm(e.target.value)}
              />
            </Field>
            <Field label="Inscrição Estadual" htmlFor="ni-ie">
              <Input
                id="ni-ie"
                value={niIe}
                onChange={(e) => setNiIe(e.target.value)}
              />
            </Field>
          </div>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleCreateIssuer}
          >
            {pending ? "Salvando..." : "Cadastrar emissor (OFF)"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet Configurar Emissão */}
      <Sheet
        open={editingIssuer !== null}
        onOpenChange={(open) => {
          if (!open) setEditingIssuer(null);
        }}
        size="md"
        title="Configurar emissão fiscal"
        description={
          editingIssuer
            ? `${editingIssuer.legalName} — todas as emissões demo operam em homologação simulada.`
            : ""
        }
      >
        <div className="space-y-4">
          <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={eiEmissionEnabled}
              onChange={(e) => setEiEmissionEnabled(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <span>Habilitar emissão fiscal deste estabelecimento</span>
          </label>

          <label className="flex items-center gap-2.5 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={eiNfseEnabled}
              onChange={(e) => setEiNfseEnabled(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <span>Emitir NFS-e Nacional para serviços</span>
          </label>

          <Field label="Leiaute NFS-e Nacional" htmlFor="ei-layout">
            <select
              id="ei-layout"
              value={eiNfseLayout}
              onChange={(e) =>
                setEiNfseLayout(e.target.value as FiscalNfseLayout)
              }
              className={selectClass}
            >
              <option value="nt009">NT 009 (1.01 — inclui grupo IBS/CBS)</option>
              <option value="nt004">NT 004 (1.00 — padrão nacional anterior)</option>
            </select>
          </Field>

          <Field label="Política de mercadorias (revenda)" htmlFor="ei-merch">
            <select
              id="ei-merch"
              value={eiMerchModel}
              onChange={(e) =>
                setEiMerchModel(e.target.value as FiscalMerchandiseModel)
              }
              className={selectClass}
            >
              {Object.entries(FISCAL_MERCHANDISE_MODEL_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Inscrição Estadual (IE)" htmlFor="ei-ie">
            <Input
              id="ei-ie"
              value={eiIe}
              onChange={(e) => setEiIe(e.target.value)}
              placeholder="Obrigatória para NFC-e 65 / NF-e 55"
            />
          </Field>

          {eiMerchModel === "65" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="ID do CSC (NFC-e 65)" htmlFor="ei-csc-id">
                <Input
                  id="ei-csc-id"
                  value={eiCscId}
                  onChange={(e) => setEiCscId(e.target.value)}
                  placeholder="000001"
                />
              </Field>
              <Field
                label="Novo Token CSC (opcional)"
                htmlFor="ei-csc-token"
              >
                <Input
                  id="ei-csc-token"
                  type="password"
                  value={eiCscToken}
                  onChange={(e) => setEiCscToken(e.target.value)}
                  placeholder="Deixe vazio para manter atual"
                />
              </Field>
            </div>
          ) : null}

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSaveIssuerConfig}
          >
            {pending ? "Salvando..." : "Salvar parâmetros fiscais"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet Certificado A1 */}
      <Sheet
        open={certIssuer !== null}
        onOpenChange={(open) => {
          if (!open) setCertIssuer(null);
        }}
        size="sm"
        title="Enviar ou renovar certificado A1 (.pfx / .p12)"
        description="O arquivo e a senha são validados no servidor, criptografados com AES-256-GCM e nunca retornados à interface."
      >
        <div className="space-y-4">
          {certError ? <Alert variant="destructive">{certError}</Alert> : null}
          <Field label="Arquivo PKCS#12 (.pfx ou .p12)" htmlFor="cert-file" required>
            <input
              id="cert-file"
              type="file"
              accept=".pfx,.p12"
              onChange={handleFileChange}
              className={cn(selectClass, "py-2")}
            />
            {certFileName ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Selecionado: {certFileName}
              </p>
            ) : null}
          </Field>
          <Field label="Senha do certificado A1" htmlFor="cert-pwd" required>
            <Input
              id="cert-pwd"
              type="password"
              autoComplete="off"
              value={certPassword}
              onChange={(e) => setCertPassword(e.target.value)}
            />
          </Field>
          <div className="flex items-start gap-2 rounded-lg bg-muted/40 p-2.5 text-xs text-muted-foreground">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>
              A renovação preserva os artefatos XML/PDF já emitidos e mantém o
              certificado anterior no histórico como substituído.
            </span>
          </div>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleUploadCertificate}
          >
            {pending ? "Validando e salvando..." : "Salvar certificado A1"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet Perfil Fiscal de Serviço */}
      <Sheet
        open={svcProfOpen}
        onOpenChange={setSvcProfOpen}
        size="md"
        title="Perfil fiscal de serviço (NFS-e)"
        description="Use os catálogos oficiais versionados abaixo e valide com o contador."
      >
        <div className="space-y-3">
          <Field label="Emissor" htmlFor="sp-issuer" required>
            <select
              id="sp-issuer"
              value={spIssuerId}
              onChange={(e) => setSpIssuerId(e.target.value)}
              className={selectClass}
            >
              {initialIssuers.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.legalName} ({i.cnpj})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Serviço vinculado (opcional — vazio = padrão)" htmlFor="sp-svc">
            <select
              id="sp-svc"
              value={spServiceId}
              onChange={(e) => setSpServiceId(e.target.value)}
              className={selectClass}
            >
              <option value="">Padrão geral do estabelecimento</option>
              {servicesOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Nome do perfil" htmlFor="sp-name" required>
            <Input
              id="sp-name"
              value={spName}
              onChange={(e) => setSpName(e.target.value)}
            />
          </Field>
          <Field label="CNAE" htmlFor="sp-cnae" required>
            <select
              id="sp-cnae"
              value={spCnae}
              onChange={(e) => setSpCnae(e.target.value)}
              className={selectClass}
            >
              {SALON_CNAE_CATALOG.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Código Tributário Nacional (cTribNac)" htmlFor="sp-ctrib" required>
            <select
              id="sp-ctrib"
              value={spCTribNac}
              onChange={(e) => setSpCTribNac(e.target.value)}
              className={selectClass}
            >
              {SALON_CTRIBNAC_CATALOG.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="NBS" htmlFor="sp-nbs">
              <select
                id="sp-nbs"
                value={spNbs}
                onChange={(e) => setSpNbs(e.target.value)}
                className={selectClass}
              >
                {SALON_NBS_CATALOG.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Alíquota ISS (%)" htmlFor="sp-iss" required>
              <Input
                id="sp-iss"
                value={spIssRate}
                onChange={(e) => setSpIssRate(e.target.value)}
                placeholder="Ex.: 2 ou 5"
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={spIssRetained}
              onChange={(e) => setSpIssRetained(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <span>ISS retido pelo tomador</span>
          </label>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSaveServiceProfile}
          >
            {pending ? "Salvando..." : "Salvar perfil de serviço"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet Perfil Fiscal de Produto */}
      <Sheet
        open={prodProfOpen}
        onOpenChange={setProdProfOpen}
        size="md"
        title="Classificação fiscal de mercadoria"
        description="Aplica-se a vendas de revenda (NFC-e 65 / NF-e 55). Produtos de consumo interno nunca entram em nota de venda."
      >
        <div className="space-y-3">
          <Field label="Produto do catálogo" htmlFor="pp-prod" required>
            <select
              id="pp-prod"
              value={ppProductId}
              onChange={(e) => setPpProductId(e.target.value)}
              className={selectClass}
            >
              {productsOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.sku ? `(${p.sku})` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="NCM (8 dígitos)" htmlFor="pp-ncm" required>
            <select
              id="pp-ncm"
              value={ppNcm}
              onChange={(e) => setPpNcm(e.target.value)}
              className={selectClass}
            >
              {SALON_NCM_CATALOG.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="CFOP interno" htmlFor="pp-cfop-in" required>
              <select
                id="pp-cfop-in"
                value={ppCfopInt}
                onChange={(e) => setPpCfopInt(e.target.value)}
                className={selectClass}
              >
                {MERCHANDISE_CFOP_CATALOG.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="CFOP interestadual" htmlFor="pp-cfop-ex" required>
              <Input
                id="pp-cfop-ex"
                value={ppCfopExt}
                onChange={(e) => setPpCfopExt(e.target.value)}
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="CSOSN (Simples Nacional)" htmlFor="pp-csosn" required>
              <select
                id="pp-csosn"
                value={ppCsosn}
                onChange={(e) => setPpCsosn(e.target.value)}
                className={selectClass}
              >
                {MERCHANDISE_CSOSN_CATALOG.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="CEST (opcional, 7 dígitos)" htmlFor="pp-cest">
              <Input
                id="pp-cest"
                value={ppCest}
                onChange={(e) => setPpCest(e.target.value)}
                placeholder="Ex.: 2001700"
              />
            </Field>
          </div>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSaveProductProfile}
          >
            {pending ? "Salvando..." : "Salvar classificação fiscal"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
