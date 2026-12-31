"use client";

import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowLeftRight,
  ArrowUpCircle,
  CheckCircle2,
  ClipboardCheck,
  FlaskConical,
  History,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Tag,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import {
  createInventoryCountAction,
  createProduct04FAction,
  createProductCategoryAction,
  recordInternalConsumptionAction,
  recordManualStockMovementAction,
  resolveInventoryCountAction,
  transferStockAction,
  updateProduct04FAction,
} from "@/app/actions/inventory";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import type { ProductPurpose, StockMovementType } from "@/db/schema/inventory";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import { formatBpsPercentPtBr, formatCurrencyCentsPtBr } from "@/lib/money";
import {
  INVENTORY_COUNT_STATUS_LABELS,
  PRODUCT_PURPOSE_LABELS,
  STOCK_MOVEMENT_TYPE_LABELS,
  type InventoryCountDTO,
  type InventoryDashboardDTO,
  type ProductCatalogItemDTO,
  type StockMovementDTO,
} from "@/modules/inventory/schemas";
import {
  PRODUCT_UNITS,
  UNIT_META,
  formatQuantityMilliPtBr,
  type ProductUnit,
} from "@/modules/inventory/units";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function centsToInput(cents: number | null): string {
  if (cents === null) return "0,00";
  return (cents / 100).toFixed(2).replace(".", ",");
}

function makeKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type ActiveTab = "catalog" | "movements" | "counts";

export function ProductsInventoryManager({
  organizationSlug,
  locationSlug,
  locationName,
  locationTimezone,
  dashboard,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  dashboard: InventoryDashboardDTO;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;
  const [pending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<ActiveTab>("catalog");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Filtros do catálogo
  const [searchQuery, setSearchQuery] = useState("");
  const [purposeFilter, setPurposeFilter] = useState<ProductPurpose | "all">(
    "all",
  );
  const [showInactive, setShowInactive] = useState(false);
  const [lowStockOnly, setLowStockOnly] = useState(false);

  // Filtros de movimentações
  const [movProductFilter, setMovProductFilter] = useState("");
  const [movTypeFilter, setMovTypeFilter] = useState<StockMovementType | "all">(
    "all",
  );

  // Sheet: Criar/Editar produto
  const [productSheetOpen, setProductSheetOpen] = useState(false);
  const [editingProduct, setEditingProduct] =
    useState<ProductCatalogItemDTO | null>(null);
  const [productError, setProductError] = useState<string | null>(null);
  const [prodName, setProdName] = useState("");
  const [prodSku, setProdSku] = useState("");
  const [prodBarcode, setProdBarcode] = useState("");
  const [prodBrand, setProdBrand] = useState("");
  const [prodCategoryId, setProdCategoryId] = useState("");
  const [prodDesc, setProdDesc] = useState("");
  const [prodPurpose, setProdPurpose] = useState<ProductPurpose>("resale");
  const [prodStockUnit, setProdStockUnit] = useState<ProductUnit>("un");
  const [prodConsUnit, setProdConsUnit] = useState<ProductUnit>("un");
  const [prodConvFactor, setProdConvFactor] = useState("1");
  const [prodRefCost, setProdRefCost] = useState("0,00");
  const [prodPrice, setProdPrice] = useState("0,00");
  const [prodMinQty, setProdMinQty] = useState("0");
  const [prodInitQty, setProdInitQty] = useState("0");
  const [prodTracksExp, setProdTracksExp] = useState(false);
  const [prodExpNotes, setProdExpNotes] = useState("");

  // Sheet: Categoria
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);
  const [catName, setCatName] = useState("");
  const [catError, setCatError] = useState<string | null>(null);

  // Sheet: Movimentação manual (entrada compra / saldo inicial / perda / compensação)
  const [movSheetOpen, setMovSheetOpen] = useState(false);
  const [movType, setMovType] = useState<
    "opening_balance" | "purchase_entry" | "loss_discard" | "reversal_compensation"
  >("purchase_entry");
  const [movProductId, setMovProductId] = useState("");
  const [movQty, setMovQty] = useState("1");
  const [movUnitCost, setMovUnitCost] = useState("0,00");
  const [movPayableId, setMovPayableId] = useState("");
  const [movDocRef, setMovDocRef] = useState("");
  const [movReason, setMovReason] = useState("");
  const [movRefId, setMovRefId] = useState<string | null>(null);
  const [movError, setMovError] = useState<string | null>(null);
  const [movIdemKey, setMovIdemKey] = useState(() => makeKey("mov"));

  // Sheet: Transferência entre unidades
  const [transferSheetOpen, setTransferSheetOpen] = useState(false);
  const [trProductId, setTrProductId] = useState("");
  const [trDestLocId, setTrDestLocId] = useState("");
  const [trQty, setTrQty] = useState("1");
  const [trDocRef, setTrDocRef] = useState("");
  const [trReason, setTrReason] = useState("");
  const [trError, setTrError] = useState<string | null>(null);

  // Sheet: Consumo interno avulso
  const [consumeSheetOpen, setConsumeSheetOpen] = useState(false);
  const [consProductId, setConsProductId] = useState("");
  const [consQty, setConsQty] = useState("1");
  const [consReason, setConsReason] = useState("");
  const [consError, setConsError] = useState<string | null>(null);

  // Sheet: Recontagem de inventário
  const [countSheetOpen, setCountSheetOpen] = useState(false);
  const [countProductId, setCountProductId] = useState("");
  const [countObservedQty, setCountObservedQty] = useState("0");
  const [countReason, setCountReason] = useState("");
  const [countError, setCountError] = useState<string | null>(null);

  // Sheet: Resolver recontagem
  const [resolvingCount, setResolvingCount] =
    useState<InventoryCountDTO | null>(null);
  const [resolveNotes, setResolveNotes] = useState("");
  const [resolveError, setResolveError] = useState<string | null>(null);

  const searchId = useId();
  const prodNameId = useId();
  const prodSkuId = useId();
  const prodBarcodeId = useId();
  const prodBrandId = useId();
  const prodCatId = useId();
  const prodPurposeId = useId();
  const prodStockUnitId = useId();
  const prodConsUnitId = useId();
  const prodConvId = useId();
  const prodCostId = useId();
  const prodPriceId = useId();
  const prodMinId = useId();
  const prodInitId = useId();
  const prodDescId = useId();
  const prodExpNotesId = useId();
  const catNameId = useId();
  const movTypeId = useId();
  const movProdIdField = useId();
  const movQtyId = useId();
  const movCostId = useId();
  const movPayableIdField = useId();
  const movDocRefId = useId();
  const movReasonId = useId();
  const trProdIdField = useId();
  const trDestIdField = useId();
  const trQtyId = useId();
  const trReasonId = useId();
  const consProdIdField = useId();
  const consQtyId = useId();
  const consReasonId = useId();
  const countProdIdField = useId();
  const countObsId = useId();
  const countReasonId = useId();
  const resolveNotesId = useId();

  const { permissions } = dashboard;

  const activeProducts = useMemo(
    () => dashboard.products.filter((p) => p.status === "active"),
    [dashboard.products],
  );

  const consumableProducts = useMemo(
    () =>
      activeProducts.filter(
        (p) => p.purpose === "internal_consumption" || p.purpose === "both",
      ),
    [activeProducts],
  );

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dashboard.products.filter((p) => {
      if (!showInactive && p.status !== "active") return false;
      if (purposeFilter !== "all" && p.purpose !== purposeFilter) return false;
      if (lowStockOnly && !p.belowMinimum) return false;
      if (q) {
        const hit =
          p.name.toLowerCase().includes(q) ||
          (p.sku?.toLowerCase().includes(q) ?? false) ||
          (p.barcode?.toLowerCase().includes(q) ?? false) ||
          (p.brand?.toLowerCase().includes(q) ?? false);
        if (!hit) return false;
      }
      return true;
    });
  }, [dashboard.products, searchQuery, purposeFilter, showInactive, lowStockOnly]);

  const filteredMovements = useMemo(() => {
    return dashboard.movements.filter((m) => {
      if (movProductFilter && m.productId !== movProductFilter) return false;
      if (movTypeFilter !== "all" && m.movementType !== movTypeFilter)
        return false;
      return true;
    });
  }, [dashboard.movements, movProductFilter, movTypeFilter]);

  function openNewProductSheet() {
    setEditingProduct(null);
    setProductError(null);
    setProdName("");
    setProdSku("");
    setProdBarcode("");
    setProdBrand("");
    setProdCategoryId("");
    setProdDesc("");
    setProdPurpose("resale");
    setProdStockUnit("un");
    setProdConsUnit("un");
    setProdConvFactor("1");
    setProdRefCost("0,00");
    setProdPrice("0,00");
    setProdMinQty("2");
    setProdInitQty("0");
    setProdTracksExp(false);
    setProdExpNotes("");
    setProductSheetOpen(true);
  }

  function openEditProductSheet(prod: ProductCatalogItemDTO) {
    setEditingProduct(prod);
    setProductError(null);
    setProdName(prod.name);
    setProdSku(prod.sku ?? "");
    setProdBarcode(prod.barcode ?? "");
    setProdBrand(prod.brand ?? "");
    setProdCategoryId(prod.categoryId ?? "");
    setProdDesc(prod.description ?? "");
    setProdPurpose(prod.purpose);
    setProdStockUnit(prod.stockUnit);
    setProdConsUnit(prod.consumptionUnit);
    setProdConvFactor(formatQuantityMilliPtBr(prod.conversionFactorMilli));
    setProdRefCost(centsToInput(prod.referenceCostCents));
    setProdPrice(centsToInput(prod.priceCents));
    setProdMinQty(formatQuantityMilliPtBr(prod.minimumQtyMilli));
    setProdInitQty("0");
    setProdTracksExp(prod.tracksExpiration);
    setProdExpNotes(prod.expirationNotes ?? "");
    setProductSheetOpen(true);
  }

  function handleSaveProduct() {
    setProductError(null);
    startTransition(async () => {
      if (!editingProduct) {
        const res = await createProduct04FAction({
          organizationSlug,
          locationSlug,
          input: {
            name: prodName.trim(),
            sku: prodSku.trim() || null,
            barcode: prodBarcode.trim() || null,
            brand: prodBrand.trim() || null,
            categoryId: prodCategoryId || null,
            description: prodDesc.trim() || null,
            purpose: prodPurpose,
            stockUnit: prodStockUnit,
            consumptionUnit: prodConsUnit,
            conversionFactor:
              prodStockUnit === prodConsUnit ? "1" : prodConvFactor.trim(),
            referenceCostCents: prodRefCost.trim() || "0",
            priceCents: prodPrice.trim() || "0",
            minimumQty: prodMinQty.trim() || "0",
            initialStockQty: permissions.canManageInventory
              ? prodInitQty.trim() || "0"
              : "0",
            tracksExpiration: prodTracksExp,
            expirationNotes: prodTracksExp ? prodExpNotes.trim() || null : null,
          },
        });
        if (!res.ok) {
          setProductError(res.error ?? "Não foi possível cadastrar o produto.");
          return;
        }
        setProductSheetOpen(false);
        setFeedback({
          type: "success",
          message: `Produto "${prodName.trim()}" cadastrado no catálogo.`,
        });
        router.refresh();
      } else {
        const res = await updateProduct04FAction({
          organizationSlug,
          locationSlug,
          productId: editingProduct.id,
          input: {
            expectedVersion: editingProduct.version,
            name: prodName.trim(),
            sku: prodSku.trim() || null,
            barcode: prodBarcode.trim() || null,
            brand: prodBrand.trim() || null,
            categoryId: prodCategoryId || null,
            description: prodDesc.trim() || null,
            purpose: prodPurpose,
            stockUnit: prodStockUnit,
            consumptionUnit: prodConsUnit,
            conversionFactor:
              prodStockUnit === prodConsUnit ? "1" : prodConvFactor.trim(),
            ...(permissions.canViewCost
              ? { referenceCostCents: prodRefCost.trim() || "0" }
              : {}),
            priceCents: prodPrice.trim() || "0",
            ...(permissions.canManageInventory
              ? { minimumQty: prodMinQty.trim() || "0" }
              : {}),
            tracksExpiration: prodTracksExp,
            expirationNotes: prodTracksExp ? prodExpNotes.trim() || null : null,
          },
        });
        if (!res.ok) {
          setProductError(res.error ?? "Não foi possível atualizar o produto.");
          return;
        }
        setProductSheetOpen(false);
        setFeedback({
          type: "success",
          message: `Produto "${prodName.trim()}" atualizado.`,
        });
        router.refresh();
      }
    });
  }

  function handleToggleProductStatus(prod: ProductCatalogItemDTO) {
    setFeedback(null);
    const nextStatus = prod.status === "active" ? "inactive" : "active";
    startTransition(async () => {
      const res = await updateProduct04FAction({
        organizationSlug,
        locationSlug,
        productId: prod.id,
        input: {
          expectedVersion: prod.version,
          name: prod.name,
          sku: prod.sku,
          description: prod.description,
          priceCents: prod.priceCents,
          status: nextStatus,
        },
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar a situação do produto.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message:
          nextStatus === "inactive"
            ? `Produto "${prod.name}" inativado. Histórico de vendas e estoque preservado.`
            : `Produto "${prod.name}" reativado.`,
      });
      router.refresh();
    });
  }

  function handleSaveCategory() {
    setCatError(null);
    startTransition(async () => {
      const res = await createProductCategoryAction({
        organizationSlug,
        locationSlug,
        input: { name: catName.trim() },
      });
      if (!res.ok) {
        setCatError(res.error ?? "Não foi possível criar a categoria.");
        return;
      }
      setCategorySheetOpen(false);
      setCatName("");
      setFeedback({
        type: "success",
        message: "Categoria de produto criada.",
      });
      router.refresh();
    });
  }

  function openMovementSheet(
    kind:
      | "opening_balance"
      | "purchase_entry"
      | "loss_discard"
      | "reversal_compensation",
    preselectProductId?: string,
    referenceMovement?: StockMovementDTO,
  ) {
    setMovType(kind);
    const firstProd = preselectProductId
      ? dashboard.products.find((p) => p.id === preselectProductId)
      : activeProducts[0];
    setMovProductId(firstProd?.id ?? "");
    setMovQty(
      referenceMovement
        ? formatQuantityMilliPtBr(referenceMovement.quantityMilli)
        : "1",
    );
    setMovUnitCost(centsToInput(firstProd?.referenceCostCents ?? 0));
    setMovPayableId("");
    setMovDocRef("");
    setMovReason(
      referenceMovement
        ? `Compensação do lançamento ${STOCK_MOVEMENT_TYPE_LABELS[referenceMovement.movementType]}`
        : "",
    );
    setMovRefId(referenceMovement?.id ?? null);
    setMovError(null);
    setMovIdemKey(makeKey("mov"));
    setMovSheetOpen(true);
  }

  function handleSubmitMovement() {
    setMovError(null);
    startTransition(async () => {
      const res = await recordManualStockMovementAction({
        organizationSlug,
        locationSlug,
        input: {
          productId: movProductId,
          movementType: movType,
          quantity: movQty.trim(),
          unitCostCents: movUnitCost.trim() || "0",
          payableId: movType === "purchase_entry" ? movPayableId || null : null,
          referenceMovementId:
            movType === "reversal_compensation" ? movRefId : null,
          documentReference: movDocRef.trim() || null,
          reason: movReason.trim(),
          idempotencyKey: movIdemKey,
        },
      });
      if (!res.ok) {
        setMovError(res.error ?? "Não foi possível registrar o movimento.");
        return;
      }
      setMovSheetOpen(false);
      setFeedback({
        type: "success",
        message: "Movimentação de estoque registrada na trilha imutável.",
      });
      router.refresh();
    });
  }

  function openTransferSheet(preselectProductId?: string) {
    setTrProductId(preselectProductId ?? activeProducts[0]?.id ?? "");
    setTrDestLocId(dashboard.authorizedTransferLocations[0]?.id ?? "");
    setTrQty("1");
    setTrDocRef("");
    setTrReason("");
    setTrError(null);
    setTransferSheetOpen(true);
  }

  function handleSubmitTransfer() {
    setTrError(null);
    startTransition(async () => {
      const res = await transferStockAction({
        organizationSlug,
        locationSlug,
        input: {
          productId: trProductId,
          destinationLocationId: trDestLocId,
          quantity: trQty.trim(),
          documentReference: trDocRef.trim() || null,
          reason: trReason.trim(),
          idempotencyKey: makeKey("trf"),
        },
      });
      if (!res.ok) {
        setTrError(res.error ?? "Não foi possível transferir o estoque.");
        return;
      }
      setTransferSheetOpen(false);
      setFeedback({
        type: "success",
        message:
          "Transferência registrada atomicamente entre origem e destino autorizados.",
      });
      router.refresh();
    });
  }

  function openConsumeSheet() {
    setConsProductId(consumableProducts[0]?.id ?? "");
    setConsQty("1");
    setConsReason("");
    setConsError(null);
    setConsumeSheetOpen(true);
  }

  function handleSubmitConsume() {
    setConsError(null);
    startTransition(async () => {
      const res = await recordInternalConsumptionAction({
        organizationSlug,
        locationSlug,
        input: {
          productId: consProductId,
          quantity: consQty.trim(),
          reason: consReason.trim(),
          idempotencyKey: makeKey("cons"),
        },
      });
      if (!res.ok) {
        setConsError(res.error ?? "Não foi possível registrar o consumo.");
        return;
      }
      setConsumeSheetOpen(false);
      setFeedback({
        type: "success",
        message:
          "Consumo interno registrado (sem faturamento, receita ou comissão).",
      });
      router.refresh();
    });
  }

  function openCountSheet(preselectProductId?: string) {
    const prod = preselectProductId
      ? dashboard.products.find((p) => p.id === preselectProductId)
      : activeProducts[0];
    setCountProductId(prod?.id ?? "");
    setCountObservedQty(
      prod ? formatQuantityMilliPtBr(prod.availableQtyMilli) : "0",
    );
    setCountReason("");
    setCountError(null);
    setCountSheetOpen(true);
  }

  function handleSubmitCount() {
    setCountError(null);
    startTransition(async () => {
      const res = await createInventoryCountAction({
        organizationSlug,
        locationSlug,
        input: {
          productId: countProductId,
          countedQty: countObservedQty.trim(),
          reason: countReason.trim(),
        },
      });
      if (!res.ok) {
        setCountError(res.error ?? "Não foi possível registrar a recontagem.");
        return;
      }
      setCountSheetOpen(false);
      setActiveTab("counts");
      setFeedback({
        type: "success",
        message:
          "Recontagem registrada como pendente de aprovação. Revise e aprove para gerar o ajuste auditado.",
      });
      router.refresh();
    });
  }

  function handleResolveCount(decision: "approve" | "reject") {
    if (!resolvingCount) return;
    setResolveError(null);
    startTransition(async () => {
      const res = await resolveInventoryCountAction({
        organizationSlug,
        locationSlug,
        countId: resolvingCount.id,
        input: {
          decision,
          approvalNotes: resolveNotes.trim() || null,
        },
      });
      if (!res.ok) {
        setResolveError(res.error ?? "Não foi possível concluir a aprovação.");
        return;
      }
      setResolvingCount(null);
      setResolveNotes("");
      setFeedback({
        type: "success",
        message:
          decision === "approve"
            ? "Recontagem aprovada e ajuste compensatório registrado."
            : "Recontagem rejeitada; saldo preservado.",
      });
      router.refresh();
    });
  }

  const selectedConsProd = consumableProducts.find(
    (p) => p.id === consProductId,
  );
  const selectedCountProd = dashboard.products.find(
    (p) => p.id === countProductId,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Produtos e estoque
          </h1>
          <p className="text-sm text-muted-foreground">
            Unidade ativa: <strong>{locationName}</strong>. Saldo independente
            por unidade, trilha imutável de movimentos e baixa atômica no
            fechamento da comanda.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {permissions.canManageProducts ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => {
                  setCatError(null);
                  setCatName("");
                  setCategorySheetOpen(true);
                }}
              >
                <Tag className="h-4 w-4" aria-hidden="true" />
                Nova categoria
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={pending}
                onClick={openNewProductSheet}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Novo produto
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* Indicadores simples */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="p-4 space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              Produtos ativos
            </p>
            <p className="text-2xl font-bold text-foreground">
              {dashboard.kpis.activeProductsCount}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {dashboard.kpis.resaleProductsCount} revenda ·{" "}
              {dashboard.kpis.consumableProductsCount} consumo
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              Abaixo do mínimo ({locationName})
            </p>
            <p
              className={cn(
                "text-2xl font-bold",
                dashboard.kpis.lowStockCount > 0
                  ? "text-warning"
                  : "text-success",
              )}
            >
              {dashboard.kpis.lowStockCount}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {dashboard.kpis.pendingCountsCount} recontagem(ns) pendente(s)
            </p>
          </CardContent>
        </Card>

        {permissions.canViewCost ? (
          <>
            <Card>
              <CardContent className="p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  Estoque estimado (custo médio)
                </p>
                <p className="text-2xl font-bold text-foreground">
                  {formatCurrencyCentsPtBr(
                    dashboard.kpis.totalStockValueCents ?? 0,
                  )}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Visível apenas a perfis com acesso a custo
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  Consumo interno (mês atual)
                </p>
                <p className="text-2xl font-bold text-foreground">
                  {formatCurrencyCentsPtBr(
                    dashboard.kpis.monthlyConsumptionCostCents ?? 0,
                  )}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Custo estimado não faturável
                </p>
              </CardContent>
            </Card>
          </>
        ) : (
          <Card className="sm:col-span-2">
            <CardContent className="p-4 space-y-1">
              <p className="text-xs font-medium text-muted-foreground">
                Visão operacional da recepção
              </p>
              <p className="text-sm text-foreground">
                Exibindo preços de venda e disponibilidade atual nesta unidade.
                Custos e margens são restritos a perfis autorizados.
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Ações operacionais de estoque */}
      {permissions.canManageInventory || permissions.canConsume ? (
        <div className="flex flex-wrap gap-2">
          {permissions.canManageInventory ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={pending || activeProducts.length === 0}
                onClick={() => openMovementSheet("purchase_entry")}
              >
                <ArrowDownCircle className="h-4 w-4" aria-hidden="true" />
                Entrada por compra
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending || activeProducts.length === 0}
                onClick={() => openMovementSheet("opening_balance")}
              >
                <Package className="h-4 w-4" aria-hidden="true" />
                Saldo inicial
              </Button>
              {dashboard.authorizedTransferLocations.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending || activeProducts.length === 0}
                  onClick={() => openTransferSheet()}
                >
                  <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
                  Transferir unidade
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending || activeProducts.length === 0}
                onClick={() => openMovementSheet("loss_discard")}
              >
                <ArrowUpCircle className="h-4 w-4" aria-hidden="true" />
                Perda / descarte
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending || activeProducts.length === 0}
                onClick={() => openCountSheet()}
              >
                <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                Nova recontagem
              </Button>
            </>
          ) : null}

          {permissions.canConsume && consumableProducts.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={openConsumeSheet}
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
              Consumo interno avulso
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Abas */}
      <div
        role="tablist"
        aria-label="Seções de produtos e estoque"
        className="flex flex-wrap gap-2 border-b border-border pb-2"
      >
        <Button
          type="button"
          role="tab"
          aria-selected={activeTab === "catalog"}
          variant={activeTab === "catalog" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("catalog")}
        >
          <Package className="h-4 w-4" aria-hidden="true" />
          Catálogo e saldos ({filteredProducts.length})
        </Button>

        {permissions.canViewInventory ? (
          <>
            <Button
              type="button"
              role="tab"
              aria-selected={activeTab === "movements"}
              variant={activeTab === "movements" ? "primary" : "ghost"}
              size="sm"
              onClick={() => setActiveTab("movements")}
            >
              <History className="h-4 w-4" aria-hidden="true" />
              Movimentações ({dashboard.movements.length})
            </Button>

            <Button
              type="button"
              role="tab"
              aria-selected={activeTab === "counts"}
              variant={activeTab === "counts" ? "primary" : "ghost"}
              size="sm"
              onClick={() => setActiveTab("counts")}
            >
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              Inventário ({dashboard.counts.length})
            </Button>
          </>
        ) : null}
      </div>

      {/* ABA 1: CATÁLOGO E SALDOS */}
      {activeTab === "catalog" ? (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-4">
            <div className="md:col-span-2 relative">
              <label htmlFor={searchId} className="sr-only">
                Buscar por nome, SKU, código de barras ou marca
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id={searchId}
                type="search"
                className="pl-9"
                placeholder="Buscar por nome, SKU, código de barras ou marca..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <select
              aria-label="Filtrar por finalidade"
              value={purposeFilter}
              onChange={(e) =>
                setPurposeFilter(e.target.value as ProductPurpose | "all")
              }
              className={selectClassName}
            >
              <option value="all">Todas as finalidades</option>
              <option value="resale">Somente revenda</option>
              <option value="internal_consumption">Somente consumo interno</option>
              <option value="both">Revenda e consumo interno</option>
            </select>

            <div className="flex flex-wrap items-center gap-3 px-1 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lowStockOnly}
                  onChange={(e) => setLowStockOnly(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                Baixo estoque
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showInactive}
                  onChange={(e) => setShowInactive(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                Inativos
              </label>
            </div>
          </div>

          {filteredProducts.length === 0 ? (
            <EmptyState
              icon={<Package className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum produto encontrado"
              description="Ajuste os filtros ou cadastre um novo produto de revenda ou consumo interno."
            />
          ) : (
            <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
              {filteredProducts.map((prod) => {
                const stockUnitShort = UNIT_META[prod.stockUnit].shortLabel;
                const consUnitShort = UNIT_META[prod.consumptionUnit].shortLabel;
                return (
                  <div
                    key={prod.id}
                    className={cn(
                      "p-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between",
                      prod.status === "inactive" && "opacity-70 bg-muted/30",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">
                          {prod.name}
                        </span>
                        <Badge
                          variant={
                            prod.purpose === "resale"
                              ? "accent"
                              : prod.purpose === "internal_consumption"
                                ? "info"
                                : "secondary"
                          }
                        >
                          {PRODUCT_PURPOSE_LABELS[prod.purpose]}
                        </Badge>
                        {prod.belowMinimum ? (
                          <Badge variant="warning">
                            <AlertTriangle
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Abaixo do mínimo
                          </Badge>
                        ) : null}
                        {prod.status === "inactive" ? (
                          <Badge variant="outline">Inativo</Badge>
                        ) : null}
                      </div>

                      <p className="text-xs text-muted-foreground">
                        {prod.categoryName ? `${prod.categoryName} · ` : ""}
                        {prod.brand ? `${prod.brand} · ` : ""}
                        {prod.sku ? `SKU ${prod.sku}` : "Sem SKU"}
                        {prod.barcode ? ` · Cód. barras ${prod.barcode}` : ""}
                      </p>

                      <p className="text-xs text-foreground/85">
                        Saldo em {locationName}:{" "}
                        <strong>
                          {formatQuantityMilliPtBr(prod.availableQtyMilli)}{" "}
                          {stockUnitShort}
                        </strong>
                        {prod.minimumQtyMilli > 0
                          ? ` (mín. ${formatQuantityMilliPtBr(prod.minimumQtyMilli)} ${stockUnitShort})`
                          : ""}
                        {prod.stockUnit !== prod.consumptionUnit
                          ? ` · 1 ${stockUnitShort} = ${formatQuantityMilliPtBr(prod.conversionFactorMilli)} ${consUnitShort}`
                          : ""}
                      </p>

                      {permissions.canViewCost ? (
                        <p className="text-xs text-muted-foreground">
                          Custo ref.:{" "}
                          {formatCurrencyCentsPtBr(prod.referenceCostCents ?? 0)}{" "}
                          · Custo médio:{" "}
                          <strong>
                            {formatCurrencyCentsPtBr(
                              prod.weightedAvgCostCents ?? 0,
                            )}
                          </strong>
                          {prod.grossMarginBps !== null
                            ? ` · Margem est.: ${formatBpsPercentPtBr(prod.grossMarginBps)}`
                            : ""}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      {prod.purpose !== "internal_consumption" ? (
                        <div className="text-right">
                          <p className="text-[11px] text-muted-foreground">
                            Preço de venda
                          </p>
                          <p className="text-base font-semibold text-foreground">
                            {formatCurrencyCentsPtBr(prod.priceCents)}
                          </p>
                        </div>
                      ) : (
                        <Badge variant="outline">Uso interno</Badge>
                      )}

                      <div className="flex flex-wrap justify-end gap-1.5">
                        {permissions.canManageInventory &&
                        prod.status === "active" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 px-2.5 text-xs"
                            disabled={pending}
                            onClick={() =>
                              openMovementSheet("purchase_entry", prod.id)
                            }
                          >
                            + Entrada
                          </Button>
                        ) : null}
                        {permissions.canManageProducts ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 px-2.5 text-xs"
                              disabled={pending}
                              onClick={() => openEditProductSheet(prod)}
                            >
                              <Pencil
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Editar
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-8 px-2 text-xs"
                              disabled={pending}
                              onClick={() => handleToggleProductStatus(prod)}
                            >
                              {prod.status === "active"
                                ? "Inativar"
                                : "Reativar"}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* ABA 2: MOVIMENTAÇÕES IMUTÁVEIS */}
      {activeTab === "movements" && permissions.canViewInventory ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <select
              aria-label="Filtrar movimentações por produto"
              value={movProductFilter}
              onChange={(e) => setMovProductFilter(e.target.value)}
              className={selectClassName}
            >
              <option value="">Todos os produtos</option>
              {dashboard.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar movimentações por tipo"
              value={movTypeFilter}
              onChange={(e) =>
                setMovTypeFilter(e.target.value as StockMovementType | "all")
              }
              className={selectClassName}
            >
              <option value="all">Todos os tipos de movimento</option>
              {(
                Object.keys(STOCK_MOVEMENT_TYPE_LABELS) as StockMovementType[]
              ).map((k) => (
                <option key={k} value={k}>
                  {STOCK_MOVEMENT_TYPE_LABELS[k]}
                </option>
              ))}
            </select>
          </div>

          {filteredMovements.length === 0 ? (
            <EmptyState
              icon={<History className="h-5 w-5" aria-hidden="true" />}
              title="Nenhuma movimentação registrada"
              description="Entradas, vendas, consumos internos, transferências e ajustes aparecem nesta trilha imutável."
            />
          ) : (
            <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
              {filteredMovements.map((mov) => (
                <div
                  key={mov.id}
                  className="p-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={mov.direction === "in" ? "success" : "warning"}
                      >
                        {STOCK_MOVEMENT_TYPE_LABELS[mov.movementType]}
                      </Badge>
                      <span className="text-sm font-semibold text-foreground">
                        {mov.productName}
                      </span>
                      {mov.commandId && mov.commandNumber ? (
                        <Link
                          href={`${unitBase}/comandas/${mov.commandId}`}
                          className="text-primary hover:underline font-medium"
                        >
                          Comanda #{mov.commandNumber}
                        </Link>
                      ) : null}
                      {mov.counterpartLocationName ? (
                        <Badge variant="outline">
                          {mov.direction === "out" ? "Para" : "De"}{" "}
                          {mov.counterpartLocationName}
                        </Badge>
                      ) : null}
                    </div>

                    <p className="text-foreground/90">{mov.reason}</p>

                    <p className="text-muted-foreground">
                      {formatDateTimePtBr(mov.occurredAt, locationTimezone)}
                      {mov.recordedByName ? ` · Por ${mov.recordedByName}` : ""}
                      {mov.serviceName ? ` · Serviço: ${mov.serviceName}` : ""}
                      {mov.professionalName
                        ? ` · Prof.: ${mov.professionalName}`
                        : ""}
                      {mov.documentReference
                        ? ` · Doc.: ${mov.documentReference}`
                        : ""}
                    </p>

                    {permissions.canViewCost && mov.totalCostCents !== null ? (
                      <p className="text-muted-foreground">
                        Custo unit. snapshot:{" "}
                        {formatCurrencyCentsPtBr(mov.unitCostCents ?? 0)} ·
                        Custo total:{" "}
                        <strong>
                          {formatCurrencyCentsPtBr(mov.totalCostCents)}
                        </strong>
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <p
                      className={cn(
                        "text-sm font-bold",
                        mov.direction === "in"
                          ? "text-success"
                          : "text-destructive",
                      )}
                    >
                      {mov.direction === "in" ? "+" : "−"}
                      {formatQuantityMilliPtBr(mov.quantityMilli)}{" "}
                      {UNIT_META[mov.stockUnit].shortLabel}
                    </p>
                    {mov.enteredUnit !== mov.stockUnit ? (
                      <p className="text-[11px] text-muted-foreground">
                        Informado: {formatQuantityMilliPtBr(mov.enteredQtyMilli)}{" "}
                        {mov.enteredUnit}
                      </p>
                    ) : null}
                    <p className="text-[11px] text-muted-foreground">
                      Saldo após:{" "}
                      <strong>
                        {formatQuantityMilliPtBr(mov.balanceAfterMilli)}{" "}
                        {UNIT_META[mov.stockUnit].shortLabel}
                      </strong>
                    </p>

                    {permissions.canManageInventory &&
                    mov.movementType !== "reversal_compensation" &&
                    mov.movementType !== "sale_out" ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={pending}
                        onClick={() =>
                          openMovementSheet(
                            "reversal_compensation",
                            mov.productId,
                            mov,
                          )
                        }
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Compensar
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* ABA 3: INVENTÁRIO / RECONTAGENS */}
      {activeTab === "counts" && permissions.canViewInventory ? (
        <div className="space-y-4">
          {dashboard.counts.length === 0 ? (
            <EmptyState
              icon={<ClipboardCheck className="h-5 w-5" aria-hidden="true" />}
              title="Nenhuma recontagem registrada"
              description="Use 'Nova recontagem' para conferir saldo físico observado, revisar diferença e aprovar o ajuste auditado."
            />
          ) : (
            <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
              {dashboard.counts.map((c) => {
                const unitShort = UNIT_META[c.stockUnit].shortLabel;
                return (
                  <div
                    key={c.id}
                    className="p-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">
                          {c.productName}
                        </span>
                        <Badge
                          variant={
                            c.status === "approved"
                              ? "success"
                              : c.status === "rejected"
                                ? "destructive"
                                : "warning"
                          }
                        >
                          {INVENTORY_COUNT_STATUS_LABELS[c.status]}
                        </Badge>
                      </div>
                      <p className="text-foreground/90">
                        Sistema:{" "}
                        <strong>
                          {formatQuantityMilliPtBr(c.systemQtyMilli)} {unitShort}
                        </strong>{" "}
                        → Observado:{" "}
                        <strong>
                          {formatQuantityMilliPtBr(c.countedQtyMilli)}{" "}
                          {unitShort}
                        </strong>{" "}
                        · Diferença:{" "}
                        <strong
                          className={
                            c.differenceQtyMilli === 0
                              ? "text-success"
                              : "text-warning"
                          }
                        >
                          {c.differenceQtyMilli > 0 ? "+" : ""}
                          {formatQuantityMilliPtBr(c.differenceQtyMilli)}{" "}
                          {unitShort}
                        </strong>
                      </p>
                      <p className="text-muted-foreground">
                        Motivo: {c.reason} ·{" "}
                        {formatDateTimePtBr(c.countedAt, locationTimezone)}
                        {c.countedByName ? ` · Por ${c.countedByName}` : ""}
                      </p>
                      {c.approvalNotes ? (
                        <p className="text-muted-foreground">
                          Obs. aprovação: {c.approvalNotes}
                        </p>
                      ) : null}
                    </div>

                    {c.status === "pending_approval" &&
                    permissions.canManageInventory ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={pending}
                        onClick={() => {
                          setResolvingCount(c);
                          setResolveNotes("");
                          setResolveError(null);
                        }}
                      >
                        Revisar e aprovar
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* SHEET: CADASTRO / EDIÇÃO DE PRODUTO */}
      <Sheet
        open={productSheetOpen}
        onOpenChange={setProductSheetOpen}
        size="md"
        title={editingProduct ? "Editar produto" : "Cadastrar produto"}
        description="Cadastro único para revenda na comanda e/ou consumo interno no salão. Unidades incompatíveis são bloqueadas pelo servidor."
      >
        <div className="space-y-4">
          {productError ? (
            <Alert variant="destructive">{productError}</Alert>
          ) : null}

          <Field label="Nome do produto" htmlFor={prodNameId} required>
            <Input
              id={prodNameId}
              value={prodName}
              onChange={(e) => setProdName(e.target.value)}
              placeholder="Ex.: Shampoo Hidratante 300ml ou Coloração 60g"
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Finalidade" htmlFor={prodPurposeId} required>
              <select
                id={prodPurposeId}
                value={prodPurpose}
                onChange={(e) =>
                  setProdPurpose(e.target.value as ProductPurpose)
                }
                className={selectClassName}
              >
                <option value="resale">Revenda ao cliente</option>
                <option value="internal_consumption">
                  Consumo interno (não faturável)
                </option>
                <option value="both">Revenda e consumo interno</option>
              </select>
            </Field>

            <Field label="Categoria" htmlFor={prodCatId}>
              <select
                id={prodCatId}
                value={prodCategoryId}
                onChange={(e) => setProdCategoryId(e.target.value)}
                className={selectClassName}
              >
                <option value="">Sem categoria</option>
                {dashboard.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="SKU / código interno" htmlFor={prodSkuId}>
              <Input
                id={prodSkuId}
                value={prodSku}
                onChange={(e) => setProdSku(e.target.value)}
                placeholder="Ex.: SHAMP-300"
              />
            </Field>
            <Field label="Código de barras (EAN)" htmlFor={prodBarcodeId}>
              <Input
                id={prodBarcodeId}
                value={prodBarcode}
                onChange={(e) => setProdBarcode(e.target.value)}
                placeholder="Opcional"
              />
            </Field>
            <Field label="Marca" htmlFor={prodBrandId}>
              <Input
                id={prodBrandId}
                value={prodBrand}
                onChange={(e) => setProdBrand(e.target.value)}
                placeholder="Opcional"
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Unidade de estoque" htmlFor={prodStockUnitId} required>
              <select
                id={prodStockUnitId}
                value={prodStockUnit}
                onChange={(e) => {
                  const u = e.target.value as ProductUnit;
                  setProdStockUnit(u);
                  if (u === prodConsUnit) setProdConvFactor("1");
                }}
                className={selectClassName}
              >
                {PRODUCT_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {UNIT_META[u].label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Unidade de consumo" htmlFor={prodConsUnitId} required>
              <select
                id={prodConsUnitId}
                value={prodConsUnit}
                onChange={(e) => {
                  const u = e.target.value as ProductUnit;
                  setProdConsUnit(u);
                  if (u === prodStockUnit) setProdConvFactor("1");
                  else if (prodStockUnit === "l" && u === "ml")
                    setProdConvFactor("1000");
                  else if (prodStockUnit === "kg" && u === "g")
                    setProdConvFactor("1000");
                }}
                className={selectClassName}
              >
                {PRODUCT_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {UNIT_META[u].label}
                  </option>
                ))}
              </select>
            </Field>

            <Field
              label={`Qtd. ${UNIT_META[prodConsUnit].shortLabel} por 1 ${UNIT_META[prodStockUnit].shortLabel}`}
              htmlFor={prodConvId}
            >
              <Input
                id={prodConvId}
                value={prodStockUnit === prodConsUnit ? "1" : prodConvFactor}
                disabled={prodStockUnit === prodConsUnit}
                onChange={(e) => setProdConvFactor(e.target.value)}
                placeholder="Ex.: 60 ou 500"
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Preço de venda (R$)" htmlFor={prodPriceId}>
              <Input
                id={prodPriceId}
                inputMode="decimal"
                value={prodPrice}
                onChange={(e) => setProdPrice(e.target.value)}
              />
            </Field>

            {permissions.canViewCost ? (
              <Field label="Custo de referência (R$)" htmlFor={prodCostId}>
                <Input
                  id={prodCostId}
                  inputMode="decimal"
                  value={prodRefCost}
                  onChange={(e) => setProdRefCost(e.target.value)}
                />
              </Field>
            ) : null}

            <Field
              label={`Estoque mínimo (${UNIT_META[prodStockUnit].shortLabel})`}
              htmlFor={prodMinId}
            >
              <Input
                id={prodMinId}
                inputMode="decimal"
                value={prodMinQty}
                onChange={(e) => setProdMinQty(e.target.value)}
              />
            </Field>
          </div>

          {!editingProduct && permissions.canManageInventory ? (
            <Field
              label={`Saldo inicial autorizado em ${locationName} (${UNIT_META[prodStockUnit].shortLabel})`}
              htmlFor={prodInitId}
              hint="Opcional. Se maior que zero, cria um lançamento auditado de saldo inicial nesta unidade."
            >
              <Input
                id={prodInitId}
                inputMode="decimal"
                value={prodInitQty}
                onChange={(e) => setProdInitQty(e.target.value)}
              />
            </Field>
          ) : null}

          <Field label="Descrição" htmlFor={prodDescId}>
            <Input
              id={prodDescId}
              value={prodDesc}
              onChange={(e) => setProdDesc(e.target.value)}
            />
          </Field>

          <div className="rounded-[10px] border border-border bg-muted/35 p-3 space-y-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-foreground">
              <input
                type="checkbox"
                checked={prodTracksExp}
                onChange={(e) => setProdTracksExp(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              Produto sujeito a validade (controle manual inicial, sem lote)
            </label>
            {prodTracksExp ? (
              <Field
                label="Observação manual de validade"
                htmlFor={prodExpNotesId}
              >
                <Input
                  id={prodExpNotesId}
                  value={prodExpNotes}
                  onChange={(e) => setProdExpNotes(e.target.value)}
                  placeholder="Ex.: Conferir vencimento mensalmente no almoxarifado"
                />
              </Field>
            ) : null}
          </div>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSaveProduct}
          >
            {pending
              ? "Salvando..."
              : editingProduct
                ? "Salvar alterações"
                : "Cadastrar produto"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: NOVA CATEGORIA */}
      <Sheet
        open={categorySheetOpen}
        onOpenChange={setCategorySheetOpen}
        size="sm"
        title="Nova categoria de produto"
        description="Organiza produtos de revenda e consumo interno no catálogo."
      >
        <div className="space-y-4">
          {catError ? <Alert variant="destructive">{catError}</Alert> : null}
          <Field label="Nome da categoria" htmlFor={catNameId} required>
            <Input
              id={catNameId}
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              placeholder="Ex.: Finalizadores, Coloração, Lavatório"
            />
          </Field>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSaveCategory}
          >
            {pending ? "Salvando..." : "Criar categoria"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: MOVIMENTAÇÃO MANUAL */}
      <Sheet
        open={movSheetOpen}
        onOpenChange={setMovSheetOpen}
        size="md"
        title={STOCK_MOVEMENT_TYPE_LABELS[movType]}
        description="Todo movimento é imutável e auditado. Entradas de compra não criam despesa financeira duplicada automaticamente."
      >
        <div className="space-y-4">
          {movError ? <Alert variant="destructive">{movError}</Alert> : null}

          {movType !== "reversal_compensation" ? (
            <Field label="Tipo de movimentação" htmlFor={movTypeId} required>
              <select
                id={movTypeId}
                value={movType}
                onChange={(e) =>
                  setMovType(
                    e.target.value as
                      | "opening_balance"
                      | "purchase_entry"
                      | "loss_discard",
                  )
                }
                className={selectClassName}
              >
                <option value="purchase_entry">Entrada por compra / recebimento</option>
                <option value="opening_balance">Saldo inicial autorizado</option>
                <option value="loss_discard">Perda / descarte</option>
              </select>
            </Field>
          ) : (
            <Alert variant="info">
              Lançamento compensatório vinculado ao movimento original. O
              registro original permanece preservado na trilha de auditoria.
            </Alert>
          )}

          <Field label="Produto" htmlFor={movProdIdField} required>
            <select
              id={movProdIdField}
              value={movProductId}
              disabled={movType === "reversal_compensation"}
              onChange={(e) => {
                setMovProductId(e.target.value);
                const p = dashboard.products.find(
                  (x) => x.id === e.target.value,
                );
                if (p && p.referenceCostCents !== null) {
                  setMovUnitCost(centsToInput(p.referenceCostCents));
                }
              }}
              className={selectClassName}
            >
              {dashboard.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (disp.: {formatQuantityMilliPtBr(p.availableQtyMilli)}{" "}
                  {UNIT_META[p.stockUnit].shortLabel})
                </option>
              ))}
            </select>
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Quantidade (unidade de estoque)" htmlFor={movQtyId} required>
              <Input
                id={movQtyId}
                inputMode="decimal"
                value={movQty}
                onChange={(e) => setMovQty(e.target.value)}
              />
            </Field>

            {movType === "opening_balance" || movType === "purchase_entry" ? (
              <Field label="Custo unitário (R$)" htmlFor={movCostId}>
                <Input
                  id={movCostId}
                  inputMode="decimal"
                  value={movUnitCost}
                  onChange={(e) => setMovUnitCost(e.target.value)}
                />
              </Field>
            ) : null}
          </div>

          {movType === "purchase_entry" &&
          dashboard.openPayablesForLinking.length > 0 ? (
            <Field
              label="Vincular a conta a pagar existente (opcional)"
              htmlFor={movPayableIdField}
              hint="Apenas vínculo documental; não gera segunda despesa no financeiro."
            >
              <select
                id={movPayableIdField}
                value={movPayableId}
                onChange={(e) => setMovPayableId(e.target.value)}
                className={selectClassName}
              >
                <option value="">Sem vínculo financeiro</option>
                {dashboard.openPayablesForLinking.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.payeeName} — {p.description} (
                    {formatCurrencyCentsPtBr(p.amountCents)})
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <Field
            label="Documento de referência (opcional)"
            htmlFor={movDocRefId}
          >
            <Input
              id={movDocRefId}
              value={movDocRef}
              onChange={(e) => setMovDocRef(e.target.value)}
              placeholder="Ex.: NF 4412, Pedido 2026-08"
            />
          </Field>

          <Field label="Motivo obrigatório" htmlFor={movReasonId} required>
            <Input
              id={movReasonId}
              value={movReason}
              onChange={(e) => setMovReason(e.target.value)}
              placeholder="Descreva a origem ou motivo do lançamento"
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSubmitMovement}
          >
            {pending ? "Registrando..." : "Confirmar movimentação"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: TRANSFERÊNCIA ENTRE UNIDADES */}
      <Sheet
        open={transferSheetOpen}
        onOpenChange={setTransferSheetOpen}
        size="md"
        title="Transferir estoque entre unidades"
        description={`Origem: ${locationName}. Gera saída e entrada espelhadas atomicamente entre unidades onde você tem permissão.`}
      >
        <div className="space-y-4">
          {trError ? <Alert variant="destructive">{trError}</Alert> : null}

          <Field label="Produto" htmlFor={trProdIdField} required>
            <select
              id={trProdIdField}
              value={trProductId}
              onChange={(e) => setTrProductId(e.target.value)}
              className={selectClassName}
            >
              {activeProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (disp.: {formatQuantityMilliPtBr(p.availableQtyMilli)}{" "}
                  {UNIT_META[p.stockUnit].shortLabel})
                </option>
              ))}
            </select>
          </Field>

          <Field label="Unidade de destino autorizada" htmlFor={trDestIdField} required>
            <select
              id={trDestIdField}
              value={trDestLocId}
              onChange={(e) => setTrDestLocId(e.target.value)}
              className={selectClassName}
            >
              {dashboard.authorizedTransferLocations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Quantidade a transferir" htmlFor={trQtyId} required>
            <Input
              id={trQtyId}
              inputMode="decimal"
              value={trQty}
              onChange={(e) => setTrQty(e.target.value)}
            />
          </Field>

          <Field label="Motivo da transferência" htmlFor={trReasonId} required>
            <Input
              id={trReasonId}
              value={trReason}
              onChange={(e) => setTrReason(e.target.value)}
              placeholder="Ex.: Reposição de prateleira da filial"
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSubmitTransfer}
          >
            {pending ? "Transferindo..." : "Confirmar transferência"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: CONSUMO INTERNO AVULSO */}
      <Sheet
        open={consumeSheetOpen}
        onOpenChange={setConsumeSheetOpen}
        size="md"
        title="Registrar consumo interno de material"
        description="Baixa imediata em precisão fixa sem gerar faturamento, desconto ou comissão."
      >
        <div className="space-y-4">
          {consError ? <Alert variant="destructive">{consError}</Alert> : null}

          <Field label="Material (consumo interno / ambos)" htmlFor={consProdIdField} required>
            <select
              id={consProdIdField}
              value={consProductId}
              onChange={(e) => setConsProductId(e.target.value)}
              className={selectClassName}
            >
              {consumableProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (disp.: {formatQuantityMilliPtBr(p.availableQtyMilli)}{" "}
                  {UNIT_META[p.stockUnit].shortLabel})
                </option>
              ))}
            </select>
          </Field>

          <Field
            label={`Quantidade consumida (${selectedConsProd ? UNIT_META[selectedConsProd.consumptionUnit].label : "un"})`}
            htmlFor={consQtyId}
            required
            hint="Aceita frações com até 3 casas decimais (ex.: 30 ou 25,5)."
          >
            <Input
              id={consQtyId}
              inputMode="decimal"
              value={consQty}
              onChange={(e) => setConsQty(e.target.value)}
            />
          </Field>

          <Field label="Motivo / uso" htmlFor={consReasonId} required>
            <Input
              id={consReasonId}
              value={consReason}
              onChange={(e) => setConsReason(e.target.value)}
              placeholder="Ex.: Reposição de lavatório da manhã"
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSubmitConsume}
          >
            {pending ? "Registrando..." : "Confirmar consumo interno"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: NOVA RECONTAGEM */}
      <Sheet
        open={countSheetOpen}
        onOpenChange={setCountSheetOpen}
        size="md"
        title="Nova recontagem de inventário"
        description="Registra quantidade física observada e diferença para aprovação formal antes de ajustar o saldo."
      >
        <div className="space-y-4">
          {countError ? <Alert variant="destructive">{countError}</Alert> : null}

          <Field label="Produto" htmlFor={countProdIdField} required>
            <select
              id={countProdIdField}
              value={countProductId}
              onChange={(e) => {
                setCountProductId(e.target.value);
                const p = dashboard.products.find(
                  (x) => x.id === e.target.value,
                );
                if (p) setCountObservedQty(formatQuantityMilliPtBr(p.availableQtyMilli));
              }}
              className={selectClassName}
            >
              {activeProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (sistema:{" "}
                  {formatQuantityMilliPtBr(p.availableQtyMilli)}{" "}
                  {UNIT_META[p.stockUnit].shortLabel})
                </option>
              ))}
            </select>
          </Field>

          {selectedCountProd ? (
            <Alert variant="info">
              Saldo atual no sistema:{" "}
              <strong>
                {formatQuantityMilliPtBr(selectedCountProd.availableQtyMilli)}{" "}
                {UNIT_META[selectedCountProd.stockUnit].shortLabel}
              </strong>
              .
            </Alert>
          ) : null}

          <Field
            label={`Quantidade física observada (${selectedCountProd ? UNIT_META[selectedCountProd.stockUnit].shortLabel : "un"})`}
            htmlFor={countObsId}
            required
          >
            <Input
              id={countObsId}
              inputMode="decimal"
              value={countObservedQty}
              onChange={(e) => setCountObservedQty(e.target.value)}
            />
          </Field>

          <Field label="Motivo da recontagem" htmlFor={countReasonId} required>
            <Input
              id={countReasonId}
              value={countReason}
              onChange={(e) => setCountReason(e.target.value)}
              placeholder="Ex.: Inventário mensal da prateleira"
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSubmitCount}
          >
            {pending ? "Registrando..." : "Registrar recontagem"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: APROVAR / REJEITAR RECONTAGEM */}
      <Sheet
        open={resolvingCount !== null}
        onOpenChange={(open) => {
          if (!open) setResolvingCount(null);
        }}
        size="sm"
        title="Aprovar ou rejeitar recontagem"
        description={
          resolvingCount
            ? `${resolvingCount.productName}: sistema ${formatQuantityMilliPtBr(resolvingCount.systemQtyMilli)} → observado ${formatQuantityMilliPtBr(resolvingCount.countedQtyMilli)} ${UNIT_META[resolvingCount.stockUnit].shortLabel}`
            : ""
        }
      >
        <div className="space-y-4">
          {resolveError ? (
            <Alert variant="destructive">{resolveError}</Alert>
          ) : null}

          <Field label="Observações da decisão (opcional)" htmlFor={resolveNotesId}>
            <Input
              id={resolveNotesId}
              value={resolveNotes}
              onChange={(e) => setResolveNotes(e.target.value)}
              placeholder="Ex.: Conferido fisicamente pelo gestor"
            />
          </Field>

          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="primary"
              disabled={pending}
              onClick={() => handleResolveCount("approve")}
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Aprovar ajuste
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={() => handleResolveCount("reject")}
            >
              <XCircle className="h-4 w-4" aria-hidden="true" />
              Rejeitar
            </Button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}
