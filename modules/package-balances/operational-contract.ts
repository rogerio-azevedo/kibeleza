export type PackageUseOption={eligibilityId:string;balanceId:string;description:string;saleReference:string;serviceId:string;serviceUnits:number;sessionsPerRedemption:number;availableSessions:number;availableServiceSessions:number};
export type PackageAppointmentOperational={enabled:boolean;canApprove:boolean;canOpen:boolean;options:PackageUseOption[];approvalId:string|null;requiredEligibilityId:string|null;reason:string|null};
export type PackageCommandContext={enabled:boolean;options:Record<string,PackageUseOption[]>;required:Record<string,{eligibilityId:string;marker:string}>;blockedItems:string[];receipts:Array<{itemId:string;redemptionId:string;sessions:number;reversed:boolean;description:string}>};
export type PackageSelection={commandItemId:string;eligibilityId:string;expectedItemQuantity:number;expectedLegacyPackageRef?:string|null;reason:string};
export type PackageSetupInput={balanceId:string;mode:"homogeneous"|"explicit_multiservice";confirmedNetPaidCents:number;expiryPolicy:"source_reported"|"explicit_no_expiry";evidence:string;contract?:{checkedDate:string;discrepancyReason:string;previewDigest:string};lines:Array<{serviceId:string;serviceUnits:number;sessionsPerRedemption:number;totalSessions:number;historicalUsedSessions:number;netPaidCents:number;commissionRateBps:number|null}>};

/** Only for authorized operational selection / management, never consultive API.
 * Imported IDs must be numeric; fallback is the internal non-secret short reference. */
export function packageSaleReference(row:{id:string;legacySaleId:string;soldAtRaw:string|null}){
  const date=row.soldAtRaw?.match(/^\d{2}\/\d{2}\/\d{4}/)?.[0];
  const code=/^\d{1,20}$/.test(row.legacySaleId)?row.legacySaleId:row.id.slice(0,8);
  return [date,`Venda #${code}`].filter(Boolean).join(" · ");
}
