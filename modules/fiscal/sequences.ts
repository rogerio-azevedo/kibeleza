import "server-only";
import { sql } from "drizzle-orm";
import type { Database } from "@/db";
import { fiscalSequences } from "@/db/schema";
import type { FiscalDocumentType, FiscalEnvironment } from "@/db/schema/fiscal";

type DbOrTx = Pick<Database, "insert">;

/**
 * Aloca o próximo número fiscal atomicamente sob concorrência no escopo estrito
 * `(organizationId, issuerId, environment, documentType, series)`.
 * Nunca mistura homologação com produção nem renumera cegamente.
 */
export async function allocateNextFiscalNumberTx(params: {
  tx: DbOrTx;
  organizationId: string;
  issuerId: string;
  environment: FiscalEnvironment;
  documentType: FiscalDocumentType;
  series: string;
}): Promise<number> {
  const [row] = await params.tx
    .insert(fiscalSequences)
    .values({
      organizationId: params.organizationId,
      issuerId: params.issuerId,
      environment: params.environment,
      documentType: params.documentType,
      series: params.series,
      lastNumber: 1,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        fiscalSequences.organizationId,
        fiscalSequences.issuerId,
        fiscalSequences.environment,
        fiscalSequences.documentType,
        fiscalSequences.series,
      ],
      set: {
        lastNumber: sql`${fiscalSequences.lastNumber} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({ lastNumber: fiscalSequences.lastNumber });

  return row!.lastNumber;
}
