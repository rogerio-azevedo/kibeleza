"use client";

import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  HeartHandshake,
  History,
  Package,
  Pencil,
  Percent,
  Printer,
  RotateCcw,
  Scissors,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {PackageCommandContext,PackageSelection} from "@/modules/package-balances/operational-contract";
import { useEffect, useId, useMemo, useState, useTransition } from "react";
import {
  previewCommandCommercialItemAction,
  revalidateCommandCommercialConditionsAction,
} from "@/app/actions/commercial-conditions";
import {
  addCommandItemAction,
  linkAppointmentsToCommandAction,
  removeCommandItemAction,
  transitionCommandStatusAction,
  updateCommandGlobalDiscountAction,
  updateCommandItemAction,
} from "@/app/actions/commands";
import {
  closeCommandCheckoutAction,
  refundClosedCommandAction,
} from "@/app/actions/finance";
import { CommandFiscalPanel } from "@/components/commands/command-fiscal-panel";
import { CommandInventoryPanel } from "@/components/commands/command-inventory-panel";
import { CommandPaymentsPanel } from "@/components/commands/command-payments-panel";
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
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";
import type { CommandStatus } from "@/db/schema/commands";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import { formatCurrencyCentsPtBr, formatBpsPercentPtBr } from "@/lib/money";
import type { CommercialItemPreviewDTO } from "@/modules/commercial-conditions/schemas";
import { formatMinutesToHHMM } from "@/lib/time-slots";
import {
  COMMAND_FINANCIAL_STATUS_LABELS,
  COMMAND_ITEM_TYPE_LABELS,
  COMMAND_ORIGIN_LABELS,
  COMMAND_STATUS_LABELS,
  type CommandDetailDTO,
  type CommandItemDTO,
  type ProductDTO,
} from "@/modules/commands/schemas";
import type { CommandFiscalStatusDTO } from "@/modules/fiscal/operations-service";
import type { CommandInventoryContextDTO } from "@/modules/inventory/schemas";
import {
  QUANTITY_SCALE,
  UNIT_META,
  formatQuantityMilliPtBr,
} from "@/modules/inventory/units";
import type {
  CommandPaymentsSummaryDTO,
  PaymentMethodDTO,
} from "@/modules/payments/schemas";
import type { LocationServicesCatalogDTO } from "@/modules/services/schemas";
import type { EligibleProfessionalDTO } from "@/modules/team/schemas";

function statusVariant(
  status: CommandStatus,
): "info" | "warning" | "success" | "destructive" | "outline" {
  switch (status) {
    case "open":
      return "info";
    case "ready_for_payment":
      return "warning";
    case "closed":
      return "success";
    case "cancelled":
      return "destructive";
  }
}

function centsToInputReais(cents: number | null): string {
  if (cents === null) return "";
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function CommandDetailManager({
  organizationSlug,
  locationSlug,
  embedded = false,
  initialAddMode = null,
  initialCommand,
  initialPaymentsSummary,
  paymentMethods,
  servicesCatalog,
  products,
  professionals,
  inventoryContext,
  fiscalStatus,
  initialPackageContext,
}: {
  organizationSlug: string;
  locationSlug: string;
  embedded?: boolean;
  initialAddMode?: "service" | "product" | null;
  initialCommand: CommandDetailDTO;
  initialPaymentsSummary: CommandPaymentsSummaryDTO;
  paymentMethods: PaymentMethodDTO[];
  servicesCatalog: LocationServicesCatalogDTO;
  products: ProductDTO[];
  professionals: EligibleProfessionalDTO[];
  inventoryContext?: CommandInventoryContextDTO;
  fiscalStatus?: CommandFiscalStatusDTO;
  initialPackageContext?:PackageCommandContext;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const [overrideCommand, setOverrideCommand] = useState<{
    baseProp: CommandDetailDTO;
    value: CommandDetailDTO;
  } | null>(null);
  const command =
    overrideCommand && overrideCommand.baseProp === initialCommand
      ? overrideCommand.value
      : initialCommand;
  function setCommand(
    next: CommandDetailDTO | ((prev: CommandDetailDTO) => CommandDetailDTO),
  ) {
    setOverrideCommand((prev) => {
      const current =
        prev && prev.baseProp === initialCommand ? prev.value : initialCommand;
      const value = typeof next === "function" ? next(current) : next;
      return { baseProp: initialCommand, value };
    });
  }

  const [overridePaymentsSummary, setOverridePaymentsSummary] = useState<{
    baseProp: CommandPaymentsSummaryDTO;
    value: CommandPaymentsSummaryDTO;
  } | null>(null);
  const paymentsSummary =
    overridePaymentsSummary &&
    overridePaymentsSummary.baseProp === initialPaymentsSummary
      ? overridePaymentsSummary.value
      : initialPaymentsSummary;
  function setPaymentsSummary(next: CommandPaymentsSummaryDTO) {
    setOverridePaymentsSummary({
      baseProp: initialPaymentsSummary,
      value: next,
    });
  }
  const [packageChoices,setPackageChoices]=useState<Record<string,string>>({});
  const [refundConfirmed,setRefundConfirmed]=useState(false);
  const mutable=command.status==="open"||command.status==="ready_for_payment";
  const packageSelections=useMemo<PackageSelection[]>(()=>{
    if(!mutable||!initialPackageContext?.enabled)return [];
    return command.items.flatMap(item=>{
      const choice=initialPackageContext.options[item.id]?.find(o=>o.eligibilityId===packageChoices[item.id]&&o.serviceId===item.serviceId);
      if(!choice||item.status!=="active"||item.discountCents!==0||item.quantity%choice.serviceUnits!==0||item.quantity/choice.serviceUnits*choice.sessionsPerRedemption>Math.min(choice.availableSessions,choice.availableServiceSessions))return [];
      const required=initialPackageContext.required[item.id];
      if(required&&required.eligibilityId!==choice.eligibilityId)return [];
      return [{commandItemId:item.id,eligibilityId:choice.eligibilityId,expectedItemQuantity:item.quantity,expectedLegacyPackageRef:required?.marker??null,reason:"Sessão escolhida pela recepção no fechamento"}];
    });
  },[command.items,initialPackageContext,mutable,packageChoices]);
  const selectedItems=new Set(packageSelections.map(x=>x.commandItemId));
  const coveredAmount=command.items.filter(i=>selectedItems.has(i.id)).reduce((sum,i)=>sum+i.netAmountCents,0);
  const payableCents=command.netTotalCents-coveredAmount;
  const requiredUnselected=Object.keys(initialPackageContext?.required??{}).some(id=>command.items.some(i=>i.id===id)&&!selectedItems.has(id));
  const packageBlocked=mutable&&(!!initialPackageContext?.blockedItems.length||requiredUnselected||
    (packageSelections.length>0&&(command.globalDiscountCents>0||(command.globalSurchargeCents??0)>0||payableCents<0||paymentsSummary.totalAppliedCents>payableCents)));
  const receiptRows=initialPackageContext?.receipts??[];
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [mobileSummaryOpen, setMobileSummaryOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  // Add item sheet
  const [addMode, setAddMode] = useState<"service" | "product" | "tip" | null>(
    initialAddMode && initialCommand.permissions.canManage &&
      (initialCommand.status === "open" || initialCommand.status === "ready_for_payment") ? initialAddMode : null,
  );
  const [addError, setAddError] = useState<string | null>(null);
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [selectedProductId, setSelectedProductId] = useState("");
  const [selectedProfId, setSelectedProfId] = useState("");
  const [addQty, setAddQty] = useState("1");
  const [addUnitPrice, setAddUnitPrice] = useState("");
  const [addPriceReason, setAddPriceReason] = useState("");
  const [addDiscount, setAddDiscount] = useState("");
  const [addDiscountReason, setAddDiscountReason] = useState("");
  const [addPerformed, setAddPerformed] = useState(true);
  const [addTipDesc, setAddTipDesc] = useState("");
  const [addNotes, setAddNotes] = useState("");

  // Edit item sheet
  const [editingItem, setEditingItem] = useState<CommandItemDTO | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [editQty, setEditQty] = useState("1");
  const [editUnitPrice, setEditUnitPrice] = useState("");
  const [editPriceReason, setEditPriceReason] = useState("");
  const [editProfId, setEditProfId] = useState("");
  const [editProfReason, setEditProfReason] = useState("");
  const [editDiscount, setEditDiscount] = useState("");
  const [editDiscountReason, setEditDiscountReason] = useState("");
  const [editPerformed, setEditPerformed] = useState(true);
  const [editNotes, setEditNotes] = useState("");

  // Remove item dialog
  const [removingItem, setRemovingItem] = useState<CommandItemDTO | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);

  // Global discount sheet
  const [discountSheetOpen, setDiscountSheetOpen] = useState(false);
  const [globalDiscountInput, setGlobalDiscountInput] = useState("");
  const [globalDiscountReason, setGlobalDiscountReason] = useState("");
  const [discountError, setDiscountError] = useState<string | null>(null);

  // Group appointments sheet
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [selectedGroupApptIds, setSelectedGroupApptIds] = useState<string[]>(
    [],
  );
  const [groupError, setGroupError] = useState<string | null>(null);

  // Cancel command dialog
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Refund closed command dialog (04C)
  const [refundDialogOpen, setRefundDialogOpen] = useState(false);
  const [refundReason, setRefundReason] = useState("");
  const [refundError, setRefundError] = useState<string | null>(null);
  const [checkoutKey] = useState(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `chk-${crypto.randomUUID()}`
      : `chk-${Date.now()}`,
  );

  // Form field IDs
  const addSvcId = useId();
  const addProdId = useId();
  const addProfId = useId();
  const addQtyId = useId();
  const addPriceId = useId();
  const addPriceReasonId = useId();
  const addDiscId = useId();
  const addDiscReasonId = useId();
  const addTipDescId = useId();
  const addNotesId = useId();
  const editQtyId = useId();
  const editPriceId = useId();
  const editPriceReasonId = useId();
  const editProfIdField = useId();
  const editProfReasonId = useId();
  const editDiscId = useId();
  const editDiscReasonId = useId();
  const editNotesId = useId();
  const removeReasonId = useId();
  const globalDiscId = useId();
  const globalDiscReasonId = useId();
  const cancelReasonId = useId();
  const refundReasonId = useId();

  const hasActiveCommercialCondition = Boolean(
    command.consumerCommercialCondition?.active,
  );
  const addPreviewKey =
    addMode === "service" &&
    hasActiveCommercialCondition &&
    selectedServiceId &&
    selectedProfId
      ? `${command.id}:${selectedServiceId}:${selectedProfId}:${Math.max(1, Number(addQty) || 1)}`
      : null;
  const [addPreviewState, setAddPreviewState] = useState<{
    key: string;
    data: CommercialItemPreviewDTO | null;
  } | null>(null);
  const addPreview =
    addPreviewKey && addPreviewState?.key === addPreviewKey
      ? addPreviewState.data
      : null;
  const addPreviewLoading =
    Boolean(addPreviewKey) && addPreviewState?.key !== addPreviewKey;

  useEffect(() => {
    if (!addPreviewKey || !selectedServiceId || !selectedProfId) {
      return;
    }
    let cancelled = false;
    previewCommandCommercialItemAction({
      organizationSlug,
      locationSlug,
      commandId: command.id,
      serviceId: selectedServiceId,
      professionalProfileId: selectedProfId,
      quantity: Math.max(1, Number(addQty) || 1),
    }).then((res) => {
      if (cancelled) return;
      setAddPreviewState({
        key: addPreviewKey,
        data: res.ok && res.data ? res.data : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    addPreviewKey,
    selectedServiceId,
    selectedProfId,
    addQty,
    organizationSlug,
    locationSlug,
    command.id,
  ]);

  function handleRevalidateCommercialConditions() {
    if (pending) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await revalidateCommandCommercialConditionsAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        expectedVersion: command.version,
      });
      if (!res.ok || !res.data) {
        setFeedback({
          type: "error",
          message:
            res.error ??
            "Não foi possível revalidar as condições comerciais da comanda.",
        });
        return;
      }
      setCommand(res.data);
      setFeedback({
        type: "success",
        message: "Condições comerciais revalidadas com as regras vigentes.",
      });
      router.refresh();
    });
  }

  const isMutable =
    command.status === "open" || command.status === "ready_for_payment";
  const canEdit = isMutable && command.permissions.canManage;
  const canDiscount =
    isMutable &&
    command.permissions.canDiscount &&
    !hasActiveCommercialCondition;
  const canCancel = isMutable && command.permissions.canCancel;

  const activeServices = useMemo(
    () =>
      servicesCatalog.services.filter(
        (s) => s.status === "active" && servicesCatalog.professionalLinks.some(link => link.serviceId === s.id && link.status === "active"),
      ),
    [servicesCatalog.services, servicesCatalog.professionalLinks],
  );

  const activeProducts = useMemo(
    () =>
      products.filter(
        (p) => p.status === "active" && p.purpose !== "internal_consumption",
      ),
    [products],
  );

  const selectedAddProduct = useMemo(
    () => activeProducts.find((p) => p.id === selectedProductId) ?? null,
    [activeProducts, selectedProductId],
  );

  const isProfConsumption = command.commandKind === "professional_consumption";

  const enabledProfsForSelectedService = useMemo(() => {
    if (!selectedServiceId) return [];
    return servicesCatalog.professionalLinks.filter(
      (l) =>
        l.serviceId === selectedServiceId &&
        l.status === "active" &&
        (!isProfConsumption ||
          l.professionalProfileId !== command.consumerProfessionalProfileId),
    );
  }, [
    selectedServiceId,
    servicesCatalog.professionalLinks,
    isProfConsumption,
    command.consumerProfessionalProfileId,
  ]);

  const enabledProfsForEditingService = useMemo(() => {
    if (!editingItem || editingItem.itemType !== "service" || !editingItem.serviceId) {
      return [];
    }
    return servicesCatalog.professionalLinks.filter(
      (l) =>
        l.serviceId === editingItem.serviceId &&
        l.status === "active" &&
        (!isProfConsumption ||
          l.professionalProfileId !== command.consumerProfessionalProfileId),
    );
  }, [
    editingItem,
    servicesCatalog.professionalLinks,
    isProfConsumption,
    command.consumerProfessionalProfileId,
  ]);

  function openAddSheet(mode: "service" | "product" | "tip") {
    setAddMode(mode);
    setAddError(null);
    setAddQty("1");
    setAddPriceReason("");
    setAddDiscount("");
    setAddDiscountReason("");
    setAddPerformed(true);
    setAddTipDesc("");
    setAddNotes("");

    if (mode === "service") {
      setSelectedServiceId("");
      setSelectedProfId("");
      setAddUnitPrice("");
    } else if (mode === "product") {
      setSelectedProductId("");
      setSelectedProfId("");
      setAddUnitPrice("");
    } else {
      setSelectedProfId("");
      setAddUnitPrice("");
    }
  }

  function handleSelectAddService(serviceId: string) {
    setSelectedServiceId(serviceId);
    const svc = activeServices.find((s) => s.id === serviceId);
    const links = servicesCatalog.professionalLinks.filter(
      (l) => l.serviceId === serviceId && l.status === "active",
    );
    const onlyLink = links.length === 1 ? links[0] : undefined;
    setSelectedProfId(onlyLink?.professionalProfileId ?? "");
    setAddUnitPrice(centsToInputReais(onlyLink?.effectivePriceCents ?? svc?.priceCents ?? null));
  }

  function handleSelectAddServiceProf(profId: string) {
    setSelectedProfId(profId);
    const link = enabledProfsForSelectedService.find(
      (l) => l.professionalProfileId === profId,
    );
    setAddUnitPrice(centsToInputReais(link?.effectivePriceCents ?? null));
  }

  function handleSelectAddProduct(productId: string) {
    setSelectedProductId(productId);
    const prod = activeProducts.find((p) => p.id === productId);
    setAddUnitPrice(prod ? centsToInputReais(prod.priceCents) : "");
  }

  function handleSubmitAddItem() {
    if (!addMode || pending) return;
    setAddError(null);
    if ((addMode === "service" && (!selectedServiceId || !enabledProfsForSelectedService.some(l=>l.professionalProfileId===selectedProfId))) ||
        (addMode === "product" && !selectedProductId) ||
        (addMode === "tip" && !selectedProfId)) {
      setAddError("Selecione o item e o profissional responsável.");
      return;
    }

    let input: Record<string, unknown>;
    if (addMode === "service") {
      const link = enabledProfsForSelectedService.find(
        (l) => l.professionalProfileId === selectedProfId,
      );
      const catalogDefaultStr = centsToInputReais(
        link?.effectivePriceCents ?? null,
      );
      const isCustomPrice =
        !hasActiveCommercialCondition && addUnitPrice.trim() !== catalogDefaultStr;
      input = {
        expectedVersion: command.version,
        itemType: "service",
        serviceId: selectedServiceId,
        professionalProfileId: selectedProfId,
        quantity: Number(addQty) || 1,
        ...(isCustomPrice ? { unitPriceCents: addUnitPrice.trim() } : {}),
        priceOverrideReason: hasActiveCommercialCondition
          ? null
          : addPriceReason.trim() || null,
        discountCents: hasActiveCommercialCondition
          ? 0
          : addDiscount.trim() || 0,
        discountReason: hasActiveCommercialCondition
          ? null
          : addDiscountReason.trim() || null,
        servicePerformed: addPerformed,
        notes: addNotes.trim() || null,
      };
    } else if (addMode === "product") {
      const prod = activeProducts.find((p) => p.id === selectedProductId);
      const catalogDefaultStr = prod ? centsToInputReais(prod.priceCents) : "";
      const isCustomPrice = addUnitPrice.trim() !== catalogDefaultStr;
      input = {
        expectedVersion: command.version,
        itemType: "product",
        productId: selectedProductId,
        professionalProfileId: selectedProfId || null,
        quantity: Number(addQty) || 1,
        ...(isCustomPrice ? { unitPriceCents: addUnitPrice.trim() } : {}),
        priceOverrideReason: addPriceReason.trim() || null,
        discountCents: addDiscount.trim() || 0,
        discountReason: addDiscountReason.trim() || null,
        notes: addNotes.trim() || null,
      };
    } else {
      input = {
        expectedVersion: command.version,
        itemType: "tip",
        professionalProfileId: selectedProfId,
        unitPriceCents: addUnitPrice.trim(),
        description: addTipDesc.trim() || null,
        notes: addNotes.trim() || null,
      };
    }

    startTransition(async () => {
      const res = await addCommandItemAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        input,
      });
      if (!res.ok || !res.command) {
        setAddError(res.error ?? "Não foi possível incluir o item.");
        return;
      }
      setCommand(res.command);
      setAddMode(null);
      setFeedback({
        type: "success",
        message: "Item incluído na comanda com totais atualizados.",
      });
      router.refresh();
    });
  }

  function openEditItemSheet(item: CommandItemDTO) {
    setEditingItem(item);
    setEditError(null);
    setEditQty(String(item.quantity));
    setEditUnitPrice(centsToInputReais(item.unitPriceCents));
    setEditPriceReason(item.priceOverrideReason ?? "");
    setEditProfId(item.professionalProfileId ?? "");
    setEditProfReason("");
    setEditDiscount(
      item.discountCents > 0 ? centsToInputReais(item.discountCents) : "0,00",
    );
    setEditDiscountReason(item.discountReason ?? "");
    setEditPerformed(item.servicePerformed);
    setEditNotes(item.notes ?? "");
  }

  function handleSubmitEditItem() {
    if (!editingItem) return;
    setEditError(null);
    startTransition(async () => {
      const isCommercialManagedService =
        editingItem.itemType === "service" &&
        (hasActiveCommercialCondition || Boolean(editingItem.specialPricingApplied));
      const input: Record<string, unknown> = {
        expectedVersion: command.version,
        quantity: editingItem.itemType === "tip" ? 1 : Number(editQty) || 1,
        ...(isCommercialManagedService
          ? {}
          : {
              unitPriceCents: editUnitPrice.trim(),
              priceOverrideReason: editPriceReason.trim() || null,
            }),
        professionalProfileId: editProfId || null,
        professionalChangeReason: editProfReason.trim() || null,
        ...(editingItem.itemType !== "tip" && !isCommercialManagedService
          ? {
              discountCents: editDiscount.trim() || "0",
              discountReason: editDiscountReason.trim() || null,
            }
          : {}),
        ...(editingItem.itemType === "service"
          ? { servicePerformed: editPerformed }
          : {}),
        notes: editNotes.trim() || null,
      };
      const res = await updateCommandItemAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        itemId: editingItem.id,
        input,
      });
      if (!res.ok || !res.command) {
        setEditError(res.error ?? "Não foi possível atualizar o item.");
        return;
      }
      setCommand(res.command);
      setEditingItem(null);
      setFeedback({
        type: "success",
        message: "Item atualizado e histórico registrado.",
      });
      router.refresh();
    });
  }

  function handleQuickTogglePerformed(item: CommandItemDTO) {
    setFeedback(null);
    startTransition(async () => {
      const res = await updateCommandItemAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        itemId: item.id,
        input: {
          expectedVersion: command.version,
          servicePerformed: !item.servicePerformed,
        },
      });
      if (!res.ok || !res.command) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível atualizar o item.",
        });
        return;
      }
      setCommand(res.command);
      setFeedback({
        type: "success",
        message: !item.servicePerformed
          ? `Serviço "${item.descriptionSnapshot}" marcado como realizado.`
          : `Serviço "${item.descriptionSnapshot}" marcado como pendente de realização.`,
      });
      router.refresh();
    });
  }

  function handleConfirmRemoveItem() {
    if (!removingItem) return;
    setRemoveError(null);
    if (removeReason.trim().length < 3) {
      setRemoveError("Informe o motivo da remoção (mínimo 3 caracteres).");
      return;
    }
    startTransition(async () => {
      const res = await removeCommandItemAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        itemId: removingItem.id,
        expectedVersion: command.version,
        reason: removeReason.trim(),
      });
      if (!res.ok || !res.command) {
        setRemoveError(res.error ?? "Não foi possível remover o item.");
        return;
      }
      setCommand(res.command);
      setRemovingItem(null);
      setRemoveReason("");
      setFeedback({
        type: "success",
        message: "Item removido com histórico preservado.",
      });
      router.refresh();
    });
  }

  function openGlobalDiscountSheet() {
    setGlobalDiscountInput(
      command.globalDiscountCents > 0
        ? centsToInputReais(command.globalDiscountCents)
        : "0,00",
    );
    setGlobalDiscountReason(command.globalDiscountReason ?? "");
    setDiscountError(null);
    setDiscountSheetOpen(true);
  }

  function handleSaveGlobalDiscount() {
    setDiscountError(null);
    startTransition(async () => {
      const res = await updateCommandGlobalDiscountAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        expectedVersion: command.version,
        globalDiscountCents: globalDiscountInput.trim() || "0",
        reason: globalDiscountReason.trim() || null,
      });
      if (!res.ok || !res.command) {
        setDiscountError(res.error ?? "Não foi possível atualizar o desconto.");
        return;
      }
      setCommand(res.command);
      setDiscountSheetOpen(false);
      setFeedback({
        type: "success",
        message: "Desconto global atualizado e registrado no histórico.",
      });
      router.refresh();
    });
  }

  function handleGroupAppointments() {
    if (selectedGroupApptIds.length === 0) {
      setGroupError("Selecione ao menos um agendamento.");
      return;
    }
    setGroupError(null);
    startTransition(async () => {
      const res = await linkAppointmentsToCommandAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        expectedVersion: command.version,
        appointmentIds: selectedGroupApptIds,
      });
      if (!res.ok || !res.command) {
        setGroupError(res.error ?? "Não foi possível agrupar os agendamentos.");
        return;
      }
      setCommand(res.command);
      setGroupSheetOpen(false);
      setSelectedGroupApptIds([]);
      setFeedback({
        type: "success",
        message: "Agendamento(s) agrupado(s) à comanda.",
      });
      router.refresh();
    });
  }

  function handleStatusTransition(nextStatus: "open" | "ready_for_payment") {
    setFeedback(null);
    startTransition(async () => {
      const res = await transitionCommandStatusAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        expectedVersion: command.version,
        status: nextStatus,
      });
      if (!res.ok || !res.command) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível atualizar a situação.",
        });
        return;
      }
      setCommand(res.command);
      setFeedback({
        type: "success",
        message:
          nextStatus === "ready_for_payment"
            ? "Comanda marcada como pronta para receber. Nenhum pagamento foi quitado ainda."
            : "Comanda reaberta para ajustes.",
      });
      router.refresh();
    });
  }

  function handleConfirmCancelCommand() {
    setCancelError(null);
    if (cancelReason.trim().length < 3) {
      setCancelError("Informe o motivo do cancelamento (mínimo 3 caracteres).");
      return;
    }
    startTransition(async () => {
      const res = await transitionCommandStatusAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        expectedVersion: command.version,
        status: "cancelled",
        reason: cancelReason.trim(),
      });
      if (!res.ok || !res.command) {
        setCancelError(res.error ?? "Não foi possível cancelar a comanda.");
        return;
      }
      setCommand(res.command);
      setCancelDialogOpen(false);
      setCancelReason("");
      setFeedback({
        type: "success",
        message:
          "Comanda cancelada. Agendamentos já realizados na agenda foram preservados.",
      });
      router.refresh();
    });
  }

  async function handleCloseCommandCheckout(
    nextSummary: CommandPaymentsSummaryDTO,
    nextVersion: number,
  ): Promise<string | null> {
    setFeedback(null);
    const res = await closeCommandCheckoutAction({
      organizationSlug,
      locationSlug,
      commandId: command.id,
      expectedCommandVersion: nextVersion,
      checkoutIdempotencyKey: checkoutKey,
      packageSelections,
      expectedPayableCents:packageSelections.length?payableCents:undefined,
    });
    if (!res.ok || !res.data) {
      setFeedback({
        type: "error",
        message: res.error ?? "Não foi possível concluir o fechamento da comanda.",
      });
      return res.error ?? "Não foi possível concluir o fechamento da comanda.";
    }
    setCommand(res.data);
    setPackageChoices({});
    setPaymentsSummary({
      ...nextSummary,
      commandNetTotalCents:res.data.netTotalCents,
      remainingCents:0,
      payments: nextSummary.payments.map((p) =>
        p.status === "staged" ? { ...p, status: "confirmed" as const } : p,
      ),
    });
    setFeedback({
      type: "success",
      message: res.data.fiscalCutoverHold
        ? `Comanda #${res.data.commandNumber} encerrada. Emissão fiscal suspensa até conciliar o legado.`
        : `Comanda #${res.data.commandNumber} encerrada. Caixa e estoque atualizados; acompanhe o retorno fiscal nos avisos.`,
    });
    triggerFiscalNotificationsPoll();
    router.refresh();
    return null;
  }

  async function handleCloseAsCommissionDeduction(
    nextVersion: number,
  ): Promise<string | null> {
    setFeedback(null);
    const res = await closeCommandCheckoutAction({
      organizationSlug,
      locationSlug,
      commandId: command.id,
      expectedCommandVersion: nextVersion,
      checkoutIdempotencyKey: checkoutKey,
      settlementMode: "commission_deduction",
    });
    if (!res.ok || !res.data) {
      setFeedback({
        type: "error",
        message:
          res.error ??
          "Não foi possível encerrar descontando da comissão.",
      });
      return (
        res.error ??
        "Não foi possível encerrar descontando da comissão."
      );
    }
    setCommand(res.data);
    setFeedback({
      type: "success",
      message: `Comanda #${res.data.commandNumber} encerrada para desconto em comissão (sem entrada fictícia no caixa e sem documento fiscal).`,
    });
    router.refresh();
    return null;
  }

  function handleConfirmRefundCommand() {
    setRefundError(null);
    if(receiptRows.some(r=>!r.reversed)&&!refundConfirmed){setRefundError("Confirme que todos os serviços cobertos não foram realizados.");return;}
    if (refundReason.trim().length < 3) {
      setRefundError("Informe o motivo do estorno (mínimo 3 caracteres).");
      return;
    }
    startTransition(async () => {
      const res = await refundClosedCommandAction({
        organizationSlug,
        locationSlug,
        commandId: command.id,
        expectedCommandVersion: command.version,
        reason: refundReason.trim(),
        packageReversals:receiptRows.filter(r=>!r.reversed).map(r=>({redemptionId:r.redemptionId,confirmServiceNotPerformed:true as const})),
      });
      if (!res.ok || !res.data) {
        setRefundError(res.error ?? "Não foi possível estornar a comanda.");
        return;
      }
      setCommand(res.data);
      setPaymentsSummary({
        ...paymentsSummary,
        payments: paymentsSummary.payments.map((p) =>
          p.status === "confirmed" || p.status === "staged"
            ? { ...p, status: "reversed" as const }
            : p,
        ),
      });
      setRefundDialogOpen(false);
      setRefundReason("");
      setRefundConfirmed(false);
      setFeedback({
        type: "success",
        message:
          "Estorno compensatório registrado. Os lançamentos originais foram preservados.",
      });
      router.refresh();
    });
  }

  // Sincroniza saldo restante quando o total líquido da comanda mudar (itens/descontos)
  const effectivePaymentsSummary = useMemo<CommandPaymentsSummaryDTO>(() => {
    const remaining = Math.max(
      0,
      payableCents - paymentsSummary.totalAppliedCents,
    );
    return {
      ...paymentsSummary,
      commandNetTotalCents: payableCents,
      remainingCents: remaining,
      isFullyAllocated:
        !packageBlocked&&(payableCents>0||packageSelections.length>0)&&
        paymentsSummary.totalAppliedCents===payableCents,
    };
  }, [payableCents, paymentsSummary,packageBlocked,packageSelections.length]);

  function renderSummaryBody() {
    return (
      <div className="space-y-4">
        <div className="space-y-2 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Serviços</span>
            <span className="font-medium text-foreground">
              {formatCurrencyCentsPtBr(command.subtotalServicesCents)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Produtos vendidos</span>
            <span className="font-medium text-foreground">
              {formatCurrencyCentsPtBr(command.subtotalProductsCents)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Gorjetas (separadas)</span>
            <span className="font-medium text-foreground">
              {formatCurrencyCentsPtBr(command.subtotalTipsCents)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2">
            <span className="text-muted-foreground">Subtotal bruto</span>
            <span className="font-medium text-foreground">
              {formatCurrencyCentsPtBr(command.grossSubtotalCents)}
            </span>
          </div>
          {command.itemDiscountsCents > 0 ? (
            <div className="flex items-center justify-between gap-2 text-success">
              <span>Descontos nos itens</span>
              <span>
                − {formatCurrencyCentsPtBr(command.itemDiscountsCents)}
              </span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Desconto global</span>
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "font-medium",
                  command.globalDiscountCents > 0
                    ? "text-success"
                    : "text-foreground",
                )}
              >
                {command.globalDiscountCents > 0
                  ? `− ${formatCurrencyCentsPtBr(command.globalDiscountCents)}`
                  : formatCurrencyCentsPtBr(0)}
              </span>
              {canDiscount ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={openGlobalDiscountSheet}
                >
                  <Percent className="h-3 w-3" aria-hidden="true" />
                  Ajustar
                </Button>
              ) : null}
            </div>
          </div>
          {coveredAmount>0?<div className="flex items-center justify-between gap-2 text-success"><span>Coberto por sessão de pacote</span><span>− {formatCurrencyCentsPtBr(coveredAmount)}</span></div>:null}
          {command.globalDiscountReason ? (
            <p className="text-[11px] text-muted-foreground bg-muted/60 rounded-[8px] px-2.5 py-1.5">
              Motivo desconto global: {command.globalDiscountReason}
            </p>
          ) : null}
        </div>

        <div className="rounded-[10px] border border-border bg-muted/50 px-3.5 py-3 flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {coveredAmount>0?"Total avulso a receber":"Total líquido"}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {command.status === "closed"
                ? "Comanda encerrada"
                : command.status === "cancelled"
                  ? "Comanda cancelada"
                  : "Recebimento pendente"}
            </p>
          </div>
          <p className="text-2xl font-bold text-foreground">
            {formatCurrencyCentsPtBr(payableCents)}
          </p>
        </div>

        {/* Resumo de pagamentos preparados (04B) */}
        <div className="space-y-1.5 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Pagamentos lançados</span>
            <span className="font-semibold text-foreground">
              {formatCurrencyCentsPtBr(effectivePaymentsSummary.totalAppliedCents)}
            </span>
          </div>
          {effectivePaymentsSummary.totalFeeCents > 0 ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Taxa prevista</span>
              <span className="text-muted-foreground">
                − {formatCurrencyCentsPtBr(effectivePaymentsSummary.totalFeeCents)}
              </span>
            </div>
          ) : null}
          {effectivePaymentsSummary.totalChangeCents > 0 ? (
            <div className="flex items-center justify-between gap-2 text-info">
              <span>Troco em dinheiro</span>
              <span className="font-semibold">
                {formatCurrencyCentsPtBr(effectivePaymentsSummary.totalChangeCents)}
              </span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-1.5">
            <span className="font-medium text-foreground">Restante a destinar</span>
            <span
              className={cn(
                "font-bold",
                effectivePaymentsSummary.remainingCents > 0
                  ? "text-warning"
                  : "text-success",
              )}
            >
              {formatCurrencyCentsPtBr(effectivePaymentsSummary.remainingCents)}
            </span>
          </div>
        </div>

        {command.unperformedServicesCount > 0 && isMutable ? (
          <Alert variant="warning">
            Ao fechar, {command.unperformedServicesCount} serviço(s) ativo(s)
            será(ão) marcado(s) como realizado(s). Remova os que não foram executados.
          </Alert>
        ) : null}

        {command.status === "ready_for_payment" ? (
          <Alert variant="info" title="Pronta para receber (não paga)">
            Esta comanda está conferida e pronta para o recebimento nas etapas
            de pagamento/caixa. Ainda não há pagamento quitado.
          </Alert>
        ) : null}

        <div className="space-y-2 pt-1">
          {canEdit ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">Outras ações de atendimento</summary>
              <div className="mt-2">
                {command.status === "open" ? (
                  <Button type="button" variant="outline" size="sm" className="w-full"
                    disabled={pending || command.items.length === 0}
                    onClick={() => handleStatusTransition("ready_for_payment")}>Marcar pronta para receber (opcional)</Button>
                ) : (
                  <Button type="button" variant="outline" size="sm" className="w-full"
                    disabled={pending} onClick={() => handleStatusTransition("open")}>Reabrir para ajustes</Button>
                )}
              </div>
            </details>
          ) : null}

          {command.status === "closed" &&
          command.financialStatus !== "refunded" &&
          command.permissions.canRefund ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="w-full"
              disabled={pending}
              onClick={() => {
                setRefundReason("");
                setRefundError(null);
                setRefundDialogOpen(true);
              }}
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Estornar comanda encerrada
            </Button>
          ) : null}

          <Link
            href={`${unitBase}/comandas/${command.id}/imprimir`}
            className={buttonVariants({
              variant: "outline",
              size: "md",
              className: "w-full",
            })}
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            Imprimir conferência interna
          </Link>

          {canCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-destructive"
              disabled={pending}
              onClick={() => {
                setCancelReason("");
                setCancelError(null);
                setCancelDialogOpen(true);
              }}
            >
              <Ban className="h-4 w-4" aria-hidden="true" />
              Cancelar comanda
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Navegação e cabeçalho */}
      <div className="space-y-1.5">
        {!embedded ? <Link
          href={`${unitBase}/comandas`}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para comandas
        </Link> : null}

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">
                Comanda #{command.commandNumber}
              </h1>
              <Badge variant={statusVariant(command.status)}>
                {COMMAND_STATUS_LABELS[command.status]}
              </Badge>
              {command.status === "closed" ? (
                <Badge
                  variant={
                    command.financialStatus === "refunded"
                      ? "destructive"
                      : command.financialStatus === "settled"
                        ? "success"
                        : "info"
                  }
                >
                  Financeiro:{" "}
                  {COMMAND_FINANCIAL_STATUS_LABELS[command.financialStatus]}
                </Badge>
              ) : null}
              <Badge variant="outline">
                {COMMAND_ORIGIN_LABELS[command.originType]}
              </Badge>
              {isProfConsumption ? (
                <Badge variant="secondary">Consumo profissional</Badge>
              ) : null}
              {command.consumptionSettlementMode === "commission_deduction" ? (
                <Badge variant="info">Descontado da comissão</Badge>
              ) : command.consumptionSettlementMode === "direct_payment" ? (
                <Badge variant="success">Pago no balcão</Badge>
              ) : null}
              {command.consumerCommercialCondition ? (
                <Badge variant="accent">
                  <Percent className="h-3 w-3" aria-hidden="true" />
                  {command.consumerCommercialCondition.label}
                </Badge>
              ) : null}
            </div>
            <p className="text-sm text-foreground font-medium flex flex-wrap items-center gap-2">
              <span>{command.customerName}</span>
              {command.customerPhoneDisplay ? (
                <span className="text-xs font-normal text-muted-foreground">
                  · {command.customerPhoneDisplay}
                </span>
              ) : null}
              {command.customerProfileId ? (
                <Link
                  href={`${unitBase}/clientes/${command.customerProfileId}`}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  Ficha do cliente
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </Link>
              ) : null}
            </p>
            <p className="text-xs text-muted-foreground">
              Aberta em{" "}
              {formatDateTimePtBr(command.openedAt, command.locationTimezone)}
              {command.attendantName
                ? ` · Atendente: ${command.attendantName}`
                : ""}{" "}
              · Versão {command.version}
            </p>
          </div>
        </div>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {command.fiscalCutoverHold ? <Alert variant="info">Comanda de virada {command.legacyCommandCode ? `vinculada ao código AppBeleza #${command.legacyCommandCode}` : "vinculada à agenda espelhada"}. Apenas espelhe o recebimento real, sem cobrar novamente. Emissão fiscal suspensa.</Alert> : null}

      {command.commercialRevalidationRequired ? (
        <Alert
          variant="warning"
          title="Revalidação comercial obrigatória"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {command.commercialRevalidationMessage ??
                "As condições comerciais ou regras de comissão mudaram. Revalide os valores antes de fechar."}
            </span>
            {canEdit ? (
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={pending}
                onClick={handleRevalidateCommercialConditions}
              >
                {pending ? "Revalidando..." : "Revalidar valores"}
              </Button>
            ) : null}
          </div>
        </Alert>
      ) : null}

      {command.status === "cancelled" && command.cancellationReason ? (
        <Alert variant="destructive" title="Comanda cancelada">
          Motivo registrado: {command.cancellationReason}. Agendamentos já
          realizados na agenda foram preservados sem exclusão.
        </Alert>
      ) : null}

      {command.financialStatus === "refunded" && command.refundReason ? (
        <Alert variant="destructive" title="Comanda estornada (compensação registrada)">
          Motivo do estorno: {command.refundReason}. Lançamentos originais foram
          preservados e compensados; nenhuma devolução bancária/cartão foi
          disparada externamente.
        </Alert>
      ) : null}

      {/* Resumo dobrável no celular */}
      <div className="lg:hidden">
        <Card>
          <button
            type="button"
            aria-expanded={mobileSummaryOpen}
            onClick={() => setMobileSummaryOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left cursor-pointer"
          >
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                Resumo da comanda ({command.items.length} item(ns))
              </p>
              <p className="text-lg font-bold text-foreground">
                {formatCurrencyCentsPtBr(payableCents)}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
              {mobileSummaryOpen ? "Recolher" : "Ver resumo"}
              <ChevronDown
                className={cn(
                  "h-4 w-4 transition-transform",
                  mobileSummaryOpen && "rotate-180",
                )}
                aria-hidden="true"
              />
            </span>
          </button>
          {mobileSummaryOpen ? (
            <CardContent className="border-t border-border pt-4">
              {renderSummaryBody()}
            </CardContent>
          ) : null}
        </Card>
      </div>

      {/* Layout responsivo amplo: itens à esquerda + resumo persistente à direita no desktop */}
      <div className="grid gap-3 lg:grid-cols-5 lg:items-start">
        <div className="space-y-3 lg:col-span-3">
          {/* Atalhos rápidos de inclusão */}
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={pending || activeServices.length === 0}
                onClick={() => openAddSheet("service")}
              >
                <Scissors className="h-4 w-4" aria-hidden="true" />+ Serviço
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={
                  pending ||
                  activeProducts.length === 0 ||
                  hasActiveCommercialCondition ||
                  isProfConsumption
                }
                title={
                  isProfConsumption
                    ? "Produtos de revenda não são permitidos em consumo profissional."
                    : hasActiveCommercialCondition
                      ? "Produtos não possuem regra automática para condição comercial especial."
                      : undefined
                }
                onClick={() => openAddSheet("product")}
              >
                <Package className="h-4 w-4" aria-hidden="true" />+ Produto
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  pending || professionals.length === 0 || isProfConsumption
                }
                title={
                  isProfConsumption
                    ? "Gorjetas não são permitidas em comandas de consumo profissional."
                    : undefined
                }
                onClick={() => openAddSheet("tip")}
              >
                <HeartHandshake className="h-4 w-4" aria-hidden="true" />+
                Gorjeta
              </Button>
              {canDiscount ? (
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={openGlobalDiscountSheet}>
                  <Percent className="h-4 w-4" aria-hidden="true" />
                  Desconto{command.globalDiscountCents > 0 ? ` (${formatCurrencyCentsPtBr(command.globalDiscountCents)})` : ""}
                </Button>
              ) : null}
              {command.groupableAppointments.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    setSelectedGroupApptIds(
                      command.groupableAppointments.map((a) => a.id),
                    );
                    setGroupError(null);
                    setGroupSheetOpen(true);
                  }}
                >
                  <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                  Agrupar agendamentos ({command.groupableAppointments.length})
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* Lista de itens ativos */}
          <Card>
            <CardHeader className="px-3 py-3 sm:px-4">
              <CardTitle className="text-base">
                Itens da comanda ({command.items.length})
              </CardTitle>

            </CardHeader>
            <CardContent className="divide-y divide-border p-0">
              {command.items.length === 0 ? (
                <div className="px-5 py-8 text-center text-sm text-muted-foreground">
                  Nenhum item lançado nesta comanda ainda. Use os botões acima
                  para incluir serviços, produtos vendidos ou gorjetas.
                </div>
              ) : (
                command.items.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      "px-3 py-2 space-y-1",
                      item.itemType === "service" &&
                        !item.servicePerformed &&
                        "bg-warning-surface/50",
                    )}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={
                              item.itemType === "service"
                                ? "accent"
                                : item.itemType === "product"
                                  ? "secondary"
                                  : "info"
                            }
                          >
                            {COMMAND_ITEM_TYPE_LABELS[item.itemType]}
                          </Badge>
                          {item.originType === "appointment" ? (
                            <Badge variant="outline">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              Agenda
                              {item.appointmentStartMinute !== null
                                ? ` · ${formatMinutesToHHMM(item.appointmentStartMinute)}`
                                : ""}
                            </Badge>
                          ) : null}
                          {item.itemType === "service" &&
                          !item.servicePerformed ? (
                            <Badge variant="warning">
                              <AlertTriangle
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              Ainda não realizado
                            </Badge>
                          ) : item.itemType === "service" ? (
                            <Badge variant="success">
                              <CheckCircle2
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              Realizado
                            </Badge>
                          ) : null}
                        </div>

                        <p className="text-sm font-semibold text-foreground">
                          {item.descriptionSnapshot}
                        </p>

                        <p className="text-xs text-muted-foreground">
                          {item.professionalNameSnapshot
                            ? item.itemType === "tip"
                              ? `Beneficiário: ${item.professionalNameSnapshot}`
                              : `Profissional: ${item.professionalNameSnapshot}`
                            : "Sem profissional vinculado"}{" "}
                          · {item.quantity}x{" "}
                          {formatCurrencyCentsPtBr(item.unitPriceCents)}
                          {item.catalogUnitPriceCents !== null &&
                          item.catalogUnitPriceCents !== item.unitPriceCents
                            ? ` (tabela: ${formatCurrencyCentsPtBr(item.catalogUnitPriceCents)})`
                            : ""}
                        </p>

                        {item.priceOverrideReason ? (
                          <p className="text-[11px] text-muted-foreground">
                            Ajuste de preço: {item.priceOverrideReason}
                          </p>
                        ) : null}
                        {item.discountCents > 0 ? (
                          <p className="text-[11px] text-success">
                            {item.specialPricingApplied
                              ? `Cálculo automático: tabela ${formatCurrencyCentsPtBr(item.grossAmountCents)} → cobrar ${formatCurrencyCentsPtBr(item.netAmountCents)}`
                              : `Desconto: ${formatCurrencyCentsPtBr(item.discountCents)}`}
                            {item.discountReason
                              ? ` (${item.discountReason})`
                              : ""}
                          </p>
                        ) : null}
                        {command.canViewCommercialSplit &&
                        item.commercialSplit &&
                        item.commercialSplit.executorCents !== null ? (
                          <p className="text-[11px] text-muted-foreground tabular-nums">
                            Repasse executor:{" "}
                            <strong className="text-foreground">
                              {formatCurrencyCentsPtBr(
                                item.commercialSplit.executorCents,
                              )}
                            </strong>
                            {item.commercialSplit.effectiveBps !== null
                              ? ` (${formatBpsPercentPtBr(item.commercialSplit.effectiveBps)} do cobrado)`
                              : ""}
                            {item.commercialSplit.salonShareCents !== null
                              ? ` · Salão (antes taxas/tributos): ${formatCurrencyCentsPtBr(item.commercialSplit.salonShareCents)}`
                              : ""}
                          </p>
                        ) : null}
                        {item.notes ? (
                          <p className="text-[11px] text-foreground/85">
                            Obs.: {item.notes}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <div className="text-right">
                          {item.discountCents > 0 ? (
                            <p className="text-xs text-muted-foreground line-through">
                              {formatCurrencyCentsPtBr(item.grossAmountCents)}
                            </p>
                          ) : null}
                          <p className="text-base font-semibold text-foreground">
                            {formatCurrencyCentsPtBr(item.netAmountCents)}
                          </p>
                        </div>

                        {canEdit ? (
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {item.itemType === "service" ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-xs"
                                disabled={pending}
                                onClick={() => handleQuickTogglePerformed(item)}
                              >
                                {item.servicePerformed
                                  ? "Marcar pendente"
                                  : "Marcar realizado"}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 px-2.5 text-xs"
                              disabled={pending}
                              onClick={() => openEditItemSheet(item)}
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
                              className="h-8 px-2 text-xs text-destructive"
                              disabled={pending}
                              onClick={() => {
                                setRemovingItem(item);
                                setRemoveReason("");
                                setRemoveError(null);
                              }}
                            >
                              <Trash2
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Remover
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

        </div>

        <aside className="space-y-3 lg:col-span-2">
          {(mutable&&initialPackageContext?.enabled&&Object.values(initialPackageContext.options).some(v=>v.length>0))||receiptRows.length>0||packageBlocked?<Card>
            <CardHeader className="px-3 py-2"><CardTitle className="text-sm">Sessões de pacote</CardTitle></CardHeader>
            <CardContent className="space-y-2 px-3 pb-3">
              {mutable&&initialPackageContext?.enabled?command.items.filter(i=>i.itemType==="service"&&initialPackageContext.options[i.id]?.length).map(i=><div key={i.id} className="space-y-1 border-b pb-2 last:border-b-0">
                <p className="text-xs font-semibold">{i.descriptionSnapshot} · {i.professionalNameSnapshot}</p>
                <select className="min-h-10 w-full rounded-md border bg-card px-2 text-sm" aria-label={`Pacote para ${i.descriptionSnapshot}`} value={packageChoices[i.id]??""} disabled={pending||i.discountCents>0} onChange={e=>setPackageChoices(p=>({...p,[i.id]:e.target.value}))}>
                  <option value="">{initialPackageContext.required[i.id]?"Confirme a sessão autorizada":"Avulso (sem pacote)"}</option>
                  {initialPackageContext.options[i.id]!.map(o=><option key={o.eligibilityId} value={o.eligibilityId}>{o.description} · {o.saleReference} · {Math.min(o.availableSessions,o.availableServiceSessions)} disponíveis</option>)}
                </select>
                {!i.servicePerformed?<p className="text-xs text-muted-foreground">A sessão será consumida e o serviço marcado como realizado ao finalizar.</p>:null}
                {selectedItems.has(i.id)?<Badge variant="secondary">Coberto sem cobrança</Badge>:null}
              </div>):null}
              {receiptRows.map(r=><div key={r.redemptionId} className="text-xs"><Badge variant="secondary">{r.reversed?"Estornada":"Consumida"}</Badge> {r.description} · {r.sessions} sessão(ões)</div>)}
              {coveredAmount>0?<div className="flex justify-between border-t pt-2 text-sm"><span>Coberto pelo pacote</span><strong>{formatCurrencyCentsPtBr(coveredAmount)}</strong></div>:null}
              {packageBlocked?<Alert variant="warning">Confirme a sessão obrigatória, ajuste os pagamentos ou solicite revisão do pacote. Não cobrar novamente.</Alert>:null}
            </CardContent>
          </Card>:null}
          {/* Painel de pagamentos divididos, troco e parcelas (04B) */}
          <CommandPaymentsPanel
            organizationSlug={organizationSlug}
            locationSlug={locationSlug}
            commandId={command.id}
            commandKind={command.commandKind}
            consumptionSettlementMode={command.consumptionSettlementMode}
            commandStatus={command.status}
            commandVersion={command.version}
            canClose={command.permissions.canClose}
            parentPending={pending}
            packageCoveredAmount={coveredAmount}
            checkoutBlocked={packageBlocked || Boolean(command.commercialRevalidationRequired)}
            isLegacyCutover={!!command.fiscalCutoverHold}
            unperformedCount={command.unperformedServicesCount}
            onCheckout={handleCloseCommandCheckout}
            onCloseCommissionDeduction={handleCloseAsCommissionDeduction}
            summary={effectivePaymentsSummary}
            methods={paymentMethods}
            onPaymentsUpdated={(nextSummary, nextVersion) => {
              setPaymentsSummary(nextSummary);
              setCommand((prev) => ({ ...prev, version: nextVersion }));
            }}
          />


          <div className="hidden lg:block">
            <Card>
              <CardHeader className="px-3 py-2.5 sm:px-4">
                <CardTitle className="text-sm">Resumo e ações da comanda</CardTitle>
              </CardHeader>
              <CardContent className="px-3 pb-3 sm:px-4">{renderSummaryBody()}</CardContent>
            </Card>
          </div>
        </aside>

        <div className="space-y-3 lg:col-span-5">
          {/* Painel 04G: documentos fiscais vinculados (NFS-e, NFC-e 65, NF-e 55) */}
          {fiscalStatus ? (
            <details open={!isMutable} className="rounded-md border border-border p-2">
              <summary className="cursor-pointer text-sm font-medium">Documentos fiscais</summary>
            <div className="mt-2"><CommandFiscalPanel
              organizationSlug={organizationSlug}
              locationSlug={locationSlug}
              commandId={command.id}
              commandStatus={command.status}
              financialStatus={command.financialStatus}
              initialFiscalStatus={fiscalStatus}
            /></div></details>
          ) : null}

          {/* Painel 04F: consumo interno não faturável + reconciliação/devolução física */}
          {inventoryContext ? (
            <details className="rounded-md border border-border p-2">
              <summary className="cursor-pointer text-sm font-medium">Estoque e consumo interno</summary>
            <div className="mt-2"><CommandInventoryPanel
              organizationSlug={organizationSlug}
              locationSlug={locationSlug}
              locationTimezone={command.locationTimezone}
              commandId={command.id}
              commandStatus={command.status}
              commandItems={command.items}
              professionals={professionals}
              inventoryContext={inventoryContext}
            /></div></details>
          ) : null}

          {/* Itens removidos preservados */}
          {command.removedItems.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-sm text-muted-foreground">
                  Itens removidos preservados ({command.removedItems.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="divide-y divide-border p-0">
                {command.removedItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs text-muted-foreground"
                  >
                    <div>
                      <p className="line-through font-medium">
                        {item.descriptionSnapshot} ({item.quantity}x{" "}
                        {formatCurrencyCentsPtBr(item.unitPriceCents)})
                      </p>
                      {item.removalReason ? (
                        <p>Motivo: {item.removalReason}</p>
                      ) : null}
                    </div>
                    <Badge variant="outline">Removido</Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          {/* Histórico auditável da comanda */}
          <details className="rounded-md border border-border p-2">
            <summary className="cursor-pointer text-sm font-medium">Histórico de alterações ({command.history.length})</summary>
          <Card className="mt-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-primary" aria-hidden="true" />
                Histórico de alterações ({command.history.length})
              </CardTitle>
              <CardDescription>
                Registro sequencial de abertura, inclusões, ajustes de preço,
                descontos, remoções e mudanças de situação.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {command.history.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-[10px] border border-border bg-muted/35 px-3.5 py-2.5 text-xs space-y-0.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {ev.summary}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {formatDateTimePtBr(
                        ev.createdAt,
                        command.locationTimezone,
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {ev.actorName ? `Por ${ev.actorName}` : "Sistema"}
                    {ev.reason ? ` · Motivo: ${ev.reason}` : ""}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
          </details>
        </div>

      </div>

      {/* Sheet: Incluir serviço / produto / gorjeta */}
      <Sheet
        open={addMode !== null}
        notifyOnUnmount={false}
        onOpenChange={(open) => {
          if (!open) setAddMode(null);
        }}
        side="center"
        size="lg"
        title={
          addMode === "service"
            ? "Incluir serviço na comanda"
            : addMode === "product"
              ? "Incluir produto vendido"
              : "Registrar gorjeta"
        }
        description={
          addMode === "service"
            ? "Inclua o serviço realizado nesta mesma comanda. Não cria um novo agendamento."
            : addMode === "product"
              ? "Produto de revenda ao cliente. A baixa definitiva no estoque ocorre atomicamente no fechamento da comanda."
              : "Gorjeta vinculada integralmente ao profissional beneficiário, sem incidência de desconto."
        }
      >
        <div className="space-y-4">
          {addError ? <Alert variant="destructive">{addError}</Alert> : null}

          {addMode === "service" ? (
            <>
              <Field label="Serviço" htmlFor={addSvcId} required>
                <SearchableCombobox id={addSvcId} required value={selectedServiceId}
                  onValueChange={handleSelectAddService}
                  placeholder="Digite o nome do serviço..."
                  emptyMessage="Nenhum serviço encontrado."
                  options={activeServices.map(s=>({
                    value:s.id, label:s.name,
                    detail:`${s.durationMinutes} min · ${s.priceCents !== null ? formatCurrencyCentsPtBr(s.priceCents) : "Sob consulta"}`,
                  }))}
                />
              </Field>

              <Field label="Profissional habilitado" htmlFor={addProfId} required>
                <SearchableCombobox id={addProfId} required value={selectedProfId}
                  onValueChange={handleSelectAddServiceProf}
                  disabled={!selectedServiceId}
                  placeholder={selectedServiceId ? "Digite o nome do profissional..." : "Selecione o serviço primeiro"}
                  emptyMessage="Nenhum profissional habilitado encontrado."
                  options={enabledProfsForSelectedService.map(l=>({
                    value:l.professionalProfileId, label:l.professionalDisplayName,
                    detail:`${l.effectiveDurationMinutes} min · ${l.effectivePriceCents !== null ? formatCurrencyCentsPtBr(l.effectivePriceCents) : "Sob consulta"}`,
                  }))}
                />
              </Field>
            </>
          ) : null}

          {addMode === "product" ? (
            <>
              <Field label="Produto vendido" htmlFor={addProdId} required>
                <SearchableCombobox id={addProdId} required value={selectedProductId}
                  onValueChange={handleSelectAddProduct}
                  placeholder="Digite o nome, SKU ou código de barras..."
                  emptyMessage="Nenhum produto encontrado."
                  options={activeProducts.map(p=>({
                    value:p.id, label:p.name,
                    searchText:[p.sku,p.barcode].filter(Boolean).join(" "),
                    detail:formatCurrencyCentsPtBr(p.priceCents)+(p.availableQtyMilli !== undefined
                      ? ` · disp. ${formatQuantityMilliPtBr(p.availableQtyMilli)} ${UNIT_META[p.stockUnit ?? "un"].shortLabel}` : ""),
                  }))}
                />
              </Field>

              {selectedAddProduct &&
              selectedAddProduct.availableQtyMilli !== undefined &&
              (Number(addQty) || 1) * QUANTITY_SCALE >
                selectedAddProduct.availableQtyMilli ? (
                <Alert variant="warning">
                  Saldo disponível nesta unidade (
                  {formatQuantityMilliPtBr(selectedAddProduct.availableQtyMilli)}{" "}
                  {UNIT_META[selectedAddProduct.stockUnit ?? "un"].shortLabel}) é
                  menor que a quantidade solicitada ({Number(addQty) || 1}). Não
                  há reserva provisória; o fechamento da comanda exigirá estoque
                  suficiente.
                </Alert>
              ) : null}

              <Field label="Profissional que indicou/vendeu (opcional)" htmlFor={addProfId}>
                <SearchableCombobox id={addProfId} value={selectedProfId}
                  onValueChange={setSelectedProfId}
                  placeholder="Sem vínculo de profissional"
                  options={professionals.map(p=>({value:p.professionalProfileId, label:p.displayName}))}
                />
              </Field>
            </>
          ) : null}

          {addMode === "tip" ? (
            <>
              <Field label="Profissional beneficiário" htmlFor={addProfId} required>
                <SearchableCombobox id={addProfId} required value={selectedProfId}
                  onValueChange={setSelectedProfId}
                  placeholder="Digite o nome do profissional..."
                  options={professionals.map(p=>({value:p.professionalProfileId, label:p.displayName}))}
                />
              </Field>

              <Field label="Descrição (opcional)" htmlFor={addTipDescId}>
                <Input
                  id={addTipDescId}
                  type="text"
                  autoComplete="off"
                  placeholder="Ex.: Gorjeta pelo atendimento"
                  value={addTipDesc}
                  onChange={(e) => setAddTipDesc(e.target.value)}
                />
              </Field>
            </>
          ) : null}

          {addMode === "service" && hasActiveCommercialCondition ? (
            <div className="rounded-[10px] border border-border bg-muted/40 px-3 py-2.5 text-xs space-y-1">
              <p className="font-medium text-foreground">
                Cálculo automático · {command.consumerCommercialCondition?.label}
              </p>
              {addPreviewLoading ? (
                <p className="text-muted-foreground">Calculando condição comercial...</p>
              ) : addPreview?.blocked ? (
                <Alert variant="destructive">{addPreview.blockReason}</Alert>
              ) : addPreview && addPreview.finalChargeCents !== null ? (
                <div className="space-y-0.5 tabular-nums text-muted-foreground">
                  <p>
                    Tabela:{" "}
                    <strong className="text-foreground">
                      {formatCurrencyCentsPtBr(addPreview.catalogGrossCents ?? 0)}
                    </strong>{" "}
                    → Valor final automático:{" "}
                    <strong className="text-foreground">
                      {formatCurrencyCentsPtBr(addPreview.finalChargeCents)}
                    </strong>
                  </p>
                  {addPreview.commissionBreakdown ? (
                    <p>
                      {addPreview.commissionBreakdown.ruleSummary} · Executor:{" "}
                      <strong className="text-foreground">
                        {formatCurrencyCentsPtBr(
                          addPreview.commissionBreakdown.executorCommissionCents,
                        )}
                      </strong>
                      {addPreview.commissionBreakdown.effectiveCommissionBps !==
                      null
                        ? ` (${formatBpsPercentPtBr(addPreview.commissionBreakdown.effectiveCommissionBps)} efetivo)`
                        : ""}{" "}
                      · Salão:{" "}
                      <strong className="text-foreground">
                        {formatCurrencyCentsPtBr(
                          addPreview.commissionBreakdown.salonShareCents,
                        )}
                      </strong>
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  Selecione serviço e profissional para visualizar o valor automático.
                </p>
              )}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            {addMode !== "tip" ? (
              <Field label="Quantidade" htmlFor={addQtyId} required>
                <Input
                  id={addQtyId}
                  type="number"
                  min={1}
                  max={100}
                  value={addQty}
                  onChange={(e) => setAddQty(e.target.value)}
                />
              </Field>
            ) : null}

            {!(addMode === "service" && hasActiveCommercialCondition) ? (
              <Field
                label={
                  addMode === "tip"
                    ? "Valor da gorjeta (R$)"
                    : "Preço unitário (R$)"
                }
                htmlFor={addPriceId}
                required
              >
                <Input
                  id={addPriceId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0,00"
                  value={addUnitPrice}
                  disabled={addMode !== "tip" && !canDiscount}
                  onChange={(e) => setAddUnitPrice(e.target.value)}
                />
              </Field>
            ) : null}
          </div>

          {addMode !== "tip" && canDiscount ? (
            <details className="rounded-md border border-border p-2 text-sm">
              <summary className="cursor-pointer font-medium">Desconto ou ajuste de preço (opcional)</summary>
              <div className="mt-2 space-y-2">
              <Field
                label="Motivo de ajuste de preço (se alterar o valor de tabela)"
                htmlFor={addPriceReasonId}
              >
                <Input
                  id={addPriceReasonId}
                  type="text"
                  autoComplete="off"
                  placeholder="Obrigatório apenas se mudar o preço padrão"
                  value={addPriceReason}
                  onChange={(e) => setAddPriceReason(e.target.value)}
                />
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Desconto no item (R$)" htmlFor={addDiscId}>
                  <Input
                    id={addDiscId}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0,00"
                    value={addDiscount}
                    onChange={(e) => setAddDiscount(e.target.value)}
                  />
                </Field>
                <Field label="Motivo do desconto" htmlFor={addDiscReasonId}>
                  <Input
                    id={addDiscReasonId}
                    type="text"
                    autoComplete="off"
                    placeholder="Ex.: Cortesia fidelidade"
                    value={addDiscountReason}
                    onChange={(e) => setAddDiscountReason(e.target.value)}
                  />
                </Field>
              </div>
              </div>
            </details>
          ) : null}

          {addMode === "service" ? (
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={addPerformed}
                onChange={(e) => setAddPerformed(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <span>Serviço já realizado no atendimento</span>
            </label>
          ) : null}

          <Field label="Observações (opcional)" htmlFor={addNotesId}>
            <Input
              id={addNotesId}
              type="text"
              autoComplete="off"
              value={addNotes}
              onChange={(e) => setAddNotes(e.target.value)}
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={
              pending ||
              (addMode === "service" &&
                (!selectedServiceId ||
                  !selectedProfId ||
                  Boolean(addPreview?.blocked))) ||
              (addMode === "product" && !selectedProductId) ||
              (addMode === "tip" && !selectedProfId)
            }
            onClick={handleSubmitAddItem}
          >
            {pending ? "Incluindo..." : "Incluir na comanda"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Editar item */}
      <Sheet
        open={editingItem !== null}
        onOpenChange={(open) => {
          if (!open) setEditingItem(null);
        }}
        size="md"
        title={
          editingItem
            ? `Editar item: ${editingItem.descriptionSnapshot}`
            : "Editar item"
        }
        description="Alterações de preço, desconto ou profissional ficam registradas no histórico auditável da comanda."
      >
        {editingItem ? (
          <div className="space-y-4">
            {editError ? <Alert variant="destructive">{editError}</Alert> : null}

            <div className="grid gap-3 sm:grid-cols-2">
              {editingItem.itemType !== "tip" ? (
                <Field label="Quantidade" htmlFor={editQtyId}>
                  <Input
                    id={editQtyId}
                    type="number"
                    min={1}
                    max={100}
                    value={editQty}
                    onChange={(e) => setEditQty(e.target.value)}
                  />
                </Field>
              ) : null}
              <Field label="Valor unitário (R$)" htmlFor={editPriceId}>
                <Input
                  id={editPriceId}
                  type="text"
                  inputMode="decimal"
                  value={editUnitPrice}
                  disabled={editingItem.itemType !== "tip" && !canDiscount}
                  onChange={(e) => setEditUnitPrice(e.target.value)}
                />
              </Field>
            </div>

            {editingItem.itemType !== "tip" && canDiscount ? (
              <Field
                label="Motivo do ajuste de preço (se diferente da tabela)"
                htmlFor={editPriceReasonId}
              >
                <Input
                  id={editPriceReasonId}
                  type="text"
                  autoComplete="off"
                  value={editPriceReason}
                  onChange={(e) => setEditPriceReason(e.target.value)}
                />
              </Field>
            ) : null}

            {editingItem.itemType === "service" ? (
              <>
                <Field label="Profissional executor" htmlFor={editProfIdField} required>
                  <SearchableCombobox id={editProfIdField} required value={editProfId}
                    onValueChange={setEditProfId}
                    placeholder="Digite o nome do profissional..."
                    options={[
                      ...(editingItem.professionalProfileId && !enabledProfsForEditingService.some(l=>l.professionalProfileId === editingItem.professionalProfileId)
                        ? [{ value:editingItem.professionalProfileId, label:editingItem.professionalNameSnapshot ?? "Profissional original", detail:"Vínculo original do item" }] : []),
                      ...enabledProfsForEditingService.map(l=>({
                        value:l.professionalProfileId, label:l.professionalDisplayName,
                        detail:`${l.effectiveDurationMinutes} min · ${l.effectivePriceCents !== null ? formatCurrencyCentsPtBr(l.effectivePriceCents) : "Sob consulta"}`,
                      })),
                    ]}
                  />
                </Field>
                {editProfId !== (editingItem.professionalProfileId ?? "") ? (
                  <Field
                    label="Motivo da troca de profissional"
                    htmlFor={editProfReasonId}
                    required
                  >
                    <Input
                      id={editProfReasonId}
                      type="text"
                      autoComplete="off"
                      placeholder="Ex.: Reatribuição por agenda da unidade"
                      value={editProfReason}
                      onChange={(e) => setEditProfReason(e.target.value)}
                    />
                  </Field>
                ) : null}
              </>
            ) : null}

            {editingItem.itemType !== "tip" && canDiscount ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Desconto no item (R$)" htmlFor={editDiscId}>
                  <Input
                    id={editDiscId}
                    type="text"
                    inputMode="decimal"
                    value={editDiscount}
                    onChange={(e) => setEditDiscount(e.target.value)}
                  />
                </Field>
                <Field label="Motivo do desconto" htmlFor={editDiscReasonId}>
                  <Input
                    id={editDiscReasonId}
                    type="text"
                    autoComplete="off"
                    value={editDiscountReason}
                    onChange={(e) => setEditDiscountReason(e.target.value)}
                  />
                </Field>
              </div>
            ) : null}

            {editingItem.itemType === "service" ? (
              <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={editPerformed}
                  onChange={(e) => setEditPerformed(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                <span>Serviço realizado</span>
              </label>
            ) : null}

            <Field label="Observações" htmlFor={editNotesId}>
              <Input
                id={editNotesId}
                type="text"
                autoComplete="off"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
              />
            </Field>

            <Button
              type="button"
              variant="primary"
              size="md"
              className="w-full"
              disabled={pending || (editingItem.itemType === "service" && !editProfId)}
              onClick={handleSubmitEditItem}
            >
              {pending ? "Salvando..." : "Salvar alterações do item"}
            </Button>
          </div>
        ) : null}
      </Sheet>

      {/* Sheet: Desconto global */}
      <Sheet
        open={discountSheetOpen}
        onOpenChange={setDiscountSheetOpen}
        side="center"
        size="lg"
        title="Desconto global da comanda"
        description={`Aplicado proporcionalmente sobre serviços e produtos líquidos (limite atual: ${formatCurrencyCentsPtBr(command.discountableSubtotalCents)}). Gorjetas não sofrem desconto.`}
      >
        <div className="space-y-4">
          {discountError ? (
            <Alert variant="destructive">{discountError}</Alert>
          ) : null}

          <Field label="Valor do desconto global (R$)" htmlFor={globalDiscId}>
            <Input
              id={globalDiscId}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={globalDiscountInput}
              onChange={(e) => setGlobalDiscountInput(e.target.value)}
            />
          </Field>

          <Field
            label="Motivo autorizado (obrigatório quando > 0)"
            htmlFor={globalDiscReasonId}
          >
            <Input
              id={globalDiscReasonId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Desconto pacote combinado na recepção"
              value={globalDiscountReason}
              onChange={(e) => setGlobalDiscountReason(e.target.value)}
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSaveGlobalDiscount}
          >
            {pending ? "Aplicando..." : "Salvar desconto global"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Agrupar agendamentos do dia */}
      <Sheet
        open={groupSheetOpen}
        onOpenChange={setGroupSheetOpen}
        size="md"
        title="Agrupar agendamentos do mesmo dia"
        description={`Agendamentos de ${command.customerName} nesta unidade ainda não vinculados a nenhuma comanda.`}
      >
        <div className="space-y-4">
          {groupError ? <Alert variant="destructive">{groupError}</Alert> : null}

          <div className="space-y-2">
            {command.groupableAppointments.map((appt) => {
              const checked = selectedGroupApptIds.includes(appt.id);
              return (
                <label
                  key={appt.id}
                  className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/35 p-3 text-xs cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelectedGroupApptIds((prev) =>
                        e.target.checked
                          ? [...prev, appt.id]
                          : prev.filter((id) => id !== appt.id),
                      )
                    }
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-foreground">
                      {formatMinutesToHHMM(appt.startMinute)} ·{" "}
                      {appt.serviceNameSnapshot}
                    </span>
                    <span className="block text-muted-foreground">
                      Profissional: {appt.professionalDisplayName} ·{" "}
                      {appt.priceCentsSnapshot !== null
                        ? formatCurrencyCentsPtBr(appt.priceCentsSnapshot)
                        : "Sob consulta"}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending || selectedGroupApptIds.length === 0}
            onClick={handleGroupAppointments}
          >
            {pending ? "Agrupando..." : "Agrupar selecionados na comanda"}
          </Button>
        </div>
      </Sheet>

      {/* Dialog: Remover item */}
      <ConfirmDialog
        open={removingItem !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingItem(null);
        }}
        title="Remover item da comanda?"
        description={
          removingItem
            ? `O item "${removingItem.descriptionSnapshot}" será removido dos totais ativos, mantendo o registro no histórico auditável.`
            : ""
        }
        confirmLabel="Remover item"
        destructive
        pending={pending}
        onConfirm={handleConfirmRemoveItem}
      >
        <div className="space-y-3">
          {removeError ? (
            <Alert variant="destructive">{removeError}</Alert>
          ) : null}
          <Field label="Motivo da remoção" htmlFor={removeReasonId} required>
            <Input
              id={removeReasonId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Cliente desistiu do serviço adicional"
              value={removeReason}
              onChange={(e) => setRemoveReason(e.target.value)}
            />
          </Field>
        </div>
      </ConfirmDialog>

      {/* Dialog: Cancelar comanda */}
      <ConfirmDialog
        open={cancelDialogOpen}
        onOpenChange={setCancelDialogOpen}
        title={`Cancelar Comanda #${command.commandNumber}?`}
        description="O cancelamento preserva todo o histórico e não apaga nem cancela automaticamente agendamentos já realizados na agenda."
        confirmLabel="Confirmar cancelamento"
        destructive
        pending={pending}
        onConfirm={handleConfirmCancelCommand}
      >
        <div className="space-y-3">
          {cancelError ? (
            <Alert variant="destructive">{cancelError}</Alert>
          ) : null}
          <Field
            label="Motivo do cancelamento"
            htmlFor={cancelReasonId}
            required
          >
            <Input
              id={cancelReasonId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Comanda aberta em duplicidade na recepção"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </Field>
        </div>
      </ConfirmDialog>
      {/* Dialog: Estornar comanda encerrada (04C) */}
      <ConfirmDialog
        open={refundDialogOpen}
        onOpenChange={open=>{setRefundDialogOpen(open);if(!open)setRefundConfirmed(false);}}
        title={`Estornar Comanda #${command.commandNumber}?`}
        description="Gera lançamentos compensatórios no razão financeiro e estorna recebíveis em aberto, sem apagar registros originais e sem realizar devolução bancária ou de cartão automaticamente."
        confirmLabel="Confirmar estorno compensatório"
        destructive
        pending={pending}
        onConfirm={handleConfirmRefundCommand}
      >
        <div className="space-y-3">
          {refundError ? <Alert variant="destructive">{refundError}</Alert> : null}
          {receiptRows.some(r=>!r.reversed)?<label className="flex gap-2 rounded-md border p-2 text-sm"><input type="checkbox" checked={refundConfirmed} onChange={e=>setRefundConfirmed(e.target.checked)}/> Confirmo que todos os serviços cobertos não foram realizados; devolver as sessões e registrar estorno de comissão.</label>:null}
          <Field
            label="Motivo obrigatório do estorno"
            htmlFor={refundReasonId}
            required
          >
            <Input
              id={refundReasonId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Erro de cobrança confirmado com a cliente"
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
            />
          </Field>
        </div>
      </ConfirmDialog>
    </div>
  );
}
