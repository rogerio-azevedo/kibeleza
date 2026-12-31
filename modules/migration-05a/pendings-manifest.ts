import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  PERSON_PENDING_REASON_CODES,
  type PersonPendingReasonCode,
} from "@/db/schema/people";
import { DomainError } from "@/lib/errors";
import { MAX_SOURCE_FILE_BYTES } from "./constants";
import { normalizeOfficialLegacyId } from "./normalizers";

export const MANIFEST_PERSON_DATASETS = [
  "customers_active",
  "customers_removed",
  "professionals_active",
  "professionals_removed",
] as const;

export type ManifestPersonDataset = (typeof MANIFEST_PERSON_DATASETS)[number];

export const pendingsManifestEntrySchema = z.object({
  dataset: z.enum(MANIFEST_PERSON_DATASETS),
  legacyId: z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .transform((raw, ctx) => {
      const normalized = normalizeOfficialLegacyId(raw);
      if (!normalized) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Identificador legado inválido no manifesto de pendências.",
        });
        return z.NEVER;
      }
      return normalized;
    }),
  reasonCode: z.enum(PERSON_PENDING_REASON_CODES),
  description: z
    .string()
    .trim()
    .min(
      3,
      "Cada entrada do manifesto exige uma descrição operacional (mínimo 3 caracteres).",
    )
    .max(
      240,
      "Descrição do manifesto deve ter no máximo 240 caracteres (sem PII).",
    ),
});

export const pendingsManifestFileSchema = z.object({
  version: z.literal("1").optional().default("1"),
  sourceSystem: z.literal("appbeleza").optional().default("appbeleza"),
  entries: z.array(pendingsManifestEntrySchema).max(50_000),
});

export type PendingsManifestEntry = {
  dataset: ManifestPersonDataset;
  legacyId: string;
  reasonCode: PersonPendingReasonCode;
  description: string;
};

export type LoadedPendingsManifest = {
  filename: string;
  sha256: string;
  byteSize: number;
  entries: PendingsManifestEntry[];
  byDatasetAndLegacyId: Map<string, PendingsManifestEntry[]>;
};

export function loadPendingsManifestFromBuffer(params: {
  filename: string;
  buffer: Buffer;
}): LoadedPendingsManifest {
  if (params.buffer.length > MAX_SOURCE_FILE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo de manifesto de pendências excede o tamanho máximo permitido.",
    );
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(params.buffer.toString("utf8"));
  } catch {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo de manifesto de pendências não contém JSON válido.",
    );
  }

  const parsed = pendingsManifestFileSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Manifesto de pendências inválido: ${parsed.error.issues[0]?.message ?? "formato inesperado."}`,
    );
  }

  const sha256 = crypto
    .createHash("sha256")
    .update(params.buffer)
    .digest("hex");

  const byDatasetAndLegacyId = new Map<string, PendingsManifestEntry[]>();
  const dedupKeys = new Set<string>();
  const entries: PendingsManifestEntry[] = [];

  for (const entry of parsed.data.entries) {
    const dedup = `${entry.dataset}:${entry.legacyId}:${entry.reasonCode}`;
    if (dedupKeys.has(dedup)) continue;
    dedupKeys.add(dedup);
    entries.push(entry);

    const key = `${entry.dataset}:${entry.legacyId}`;
    const list = byDatasetAndLegacyId.get(key) ?? [];
    list.push(entry);
    byDatasetAndLegacyId.set(key, list);
  }

  return {
    filename: path.basename(params.filename),
    sha256,
    byteSize: params.buffer.length,
    entries,
    byDatasetAndLegacyId,
  };
}

export async function loadPendingsManifestFromDisk(
  filePath: string,
): Promise<LoadedPendingsManifest> {
  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O caminho do manifesto de pendências não é um arquivo regular.",
    );
  }
  const buffer = await readFile(filePath);
  return loadPendingsManifestFromBuffer({
    filename: path.basename(filePath),
    buffer,
  });
}
