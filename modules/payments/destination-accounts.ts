import type { FinancialAccountType } from "@/db/schema/finance";
import type { PaymentMethodType } from "@/db/schema/payments";

/** A seleção da interface e a validação no servidor usam exatamente a mesma regra. */
export function isCompatiblePaymentDestination(
  methodType: PaymentMethodType,
  accountType: FinancialAccountType,
): boolean {
  switch (methodType) {
    case "cash":
      return accountType === "cash_register";
    case "pix":
    case "bank_transfer":
      return accountType === "bank_account";
    case "debit_card":
    case "credit_card":
      return accountType === "bank_account" || accountType === "acquirer_wallet";
    case "credit_receivable":
    case "other":
      return accountType !== "cash_register";
    default:
      return false;
  }
}
