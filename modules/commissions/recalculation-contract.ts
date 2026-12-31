import { z } from "zod";

const isoDate = z.iso.date();
export const recalculationFiltersSchema = z.object({
  startDate: isoDate,
  endDate: isoDate,
  ruleDate: isoDate,
  professionalProfileId: z.uuid().nullable(),
  serviceId: z.uuid().nullable(),
}).strict().refine((f) => {
  const span = Date.parse(f.endDate) - Date.parse(f.startDate);
  return span >= 0 && span <= 30 * 86_400_000;
}, { message: "Selecione um período de até 31 dias." });
export type RecalculationFilters = z.infer<typeof recalculationFiltersSchema>;

export const recalculationRequestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("preview"), filters: recalculationFiltersSchema }).strict(),
  z.object({
    operation: z.literal("apply"),
    filters: recalculationFiltersSchema,
    previewToken: z.string().regex(/^[a-f0-9]{64}$/),
    confirmation: z.literal("RECALCULAR"),
    reason: z.string().trim().min(3).max(300),
  }).strict(),
]);

export type RecalculationRow = {
  entryId: string;
  commandNumber: number;
  date: string;
  professionalName: string;
  serviceName: string;
  currentCents: number;
  proposedCents: number | null;
  differenceCents: number | null;
  currentRule: string;
  proposedRule: string | null;
  outcome: "change" | "unchanged" | "held";
  explanation: string;
};

export type RecalculationPreview = {
  filters: RecalculationFilters;
  previewToken: string;
  rows: RecalculationRow[];
  changedCount: number;
  heldCount: number;
  unchangedCount: number;
  currentCents: number;
  proposedCents: number;
  differenceCents: number;
};

export type RecalculationReceipt = {
  appliedCount: number;
  differenceCents: number;
  alreadyApplied: boolean;
};
