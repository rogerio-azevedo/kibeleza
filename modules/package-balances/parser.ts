import { z } from "zod";
import { parseMoneyReaisToCents } from "@/lib/money";
import { createHash } from "node:crypto";

const id = z.union([z.string(), z.number().int().safe()]).transform(String).pipe(z.string().regex(/^\d+$/));
const raw = z.union([z.string(), z.number(), z.boolean(), z.null()]).optional();
const desc = z.string().trim().min(1).max(500);
const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().min(0).max(1000000));
const packageRow = z.object({
  legacyPackageId: id, description: desc,
  salePriceRaw: raw, totalPriceRaw: raw, registeredAt: raw, availabilityFlag: raw, notes: raw,
  commissionRaw: raw, expiryRaw: raw, pointsFlag: raw, onlinePaymentFlag: raw, maxInstallments: raw, appAvailability: raw,
});
const comboRow = z.object({
  legacyComboId: id, description: desc, priceRaw: raw, durationRaw: raw, presentationFlag: raw, appFlag: raw,
});
const salesRow = z.object({
  legacySaleId: id, legacyClientId: id, legacyPackageId: id, packageDescription: desc,
  totalSessions: count, usedSessions: count, soldAt: raw, packageRegisteredAt: raw,
  creditRaw: raw, saleValueRaw: raw, expiryRaw: raw, legacyPaymentReference: raw,
  legacyPaymentValue: raw, paymentMethod: raw, cardBrand: raw, remainingSessions: count, clientFound: raw, catalogFound: raw,
});
export function money(raw: unknown): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const value = parseMoneyReaisToCents(String(raw));
  if (value === null || !Number.isFinite(value)) throw new Error("Valor monetário inválido na fonte de pacotes.");
  return value;
}
export function expiry(raw: unknown): { expiryDate: string | null; expiryStatus: "not_reported" | "reported" | "review_required" } {
  if (raw == null || String(raw).trim() === "") return {expiryDate:null,expiryStatus:"not_reported"};
  const value = String(raw).trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  const iso = br ? `${br[3]}-${br[2]}-${br[1]}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return {expiryDate:null,expiryStatus:"review_required"};
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0,10)!==iso) return {expiryDate:null,expiryStatus:"review_required"};
  const year=date.getUTCFullYear();
  return {expiryDate:iso,expiryStatus:year<2020||year>2050?"review_required":"reported"};
}
function minutes(raw: unknown): number|null {
  if (raw==null || String(raw).trim()==="") return null;
  const match=/^(\d+)\s*(?:minutos?)?$/i.exec(String(raw).trim());
  if (!match || Number(match[1])>1000000) throw new Error("Duração de combo inválida.");
  return Number(match[1]);
}
function uniqueIds(values: string[]) {
  if (new Set(values).size!==values.length) throw new Error("ID duplicado no arquivo de pacotes/combos/vendas.");
}
export function checksum(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function parsePackageSources(packages: unknown, combos: unknown, sales: unknown) {
  const pkg = z.object({records:z.array(packageRow)}).parse(packages).records.sort((a,b)=>a.legacyPackageId.localeCompare(b.legacyPackageId));
  const cmb = z.object({records:z.array(comboRow)}).parse(combos).records.sort((a,b)=>a.legacyComboId.localeCompare(b.legacyComboId));
  const sold = z.object({records:z.array(salesRow)}).parse(sales).records.sort((a,b)=>a.legacySaleId.localeCompare(b.legacySaleId));
  uniqueIds(pkg.map(x=>x.legacyPackageId)); uniqueIds(cmb.map(x=>x.legacyComboId)); uniqueIds(sold.map(x=>x.legacySaleId));
  const ids=new Set(pkg.map(x=>x.legacyPackageId));
  const catalog=[
    ...pkg.map(x=>({kind:"package" as const, legacyId:x.legacyPackageId, description:x.description, priceCents:money(x.salePriceRaw), totalPriceCents:money(x.totalPriceRaw),durationMinutes:null,sourcePayload:x})),
    ...cmb.map(x=>({kind:"combo" as const, legacyId:x.legacyComboId, description:x.description, priceCents:money(x.priceRaw),totalPriceCents:null,durationMinutes:minutes(x.durationRaw),sourcePayload:x})),
  ];
  const balances=sold.map(x=>{
    if(!ids.has(x.legacyPackageId)) throw new Error("Venda sem pacote correspondente no catálogo.");
    if(x.totalSessions!==x.usedSessions+x.remainingSessions) throw new Error("Saldo de sessões divergente na fonte.");
    return {legacySaleId:x.legacySaleId,legacyClientId:x.legacyClientId,legacyPackageId:x.legacyPackageId,description:x.packageDescription,totalSessions:x.totalSessions,usedSessions:x.usedSessions,remainingSessions:x.remainingSessions,creditCents:money(x.creditRaw),saleValueCents:money(x.saleValueRaw),soldAtRaw:x.soldAt==null?null:String(x.soldAt),...expiry(x.expiryRaw),sourcePayload:x};
  });
  const summary={packages:pkg.length,combos:cmb.length,sales:sold.length,totalSessions:balances.reduce((n,x)=>n+x.totalSessions,0),usedSessions:balances.reduce((n,x)=>n+x.usedSessions,0),remainingSessions:balances.reduce((n,x)=>n+x.remainingSessions,0),creditCents:balances.reduce((n,x)=>n+(x.creditCents??0),0),creditMissing:balances.filter(x=>x.creditCents===null).length,expiryReview:balances.filter(x=>x.expiryStatus==="review_required").length};
  return {catalog,balances,summary,manifestChecksum:checksum({catalog,balances})};
}
export type PackageSources = ReturnType<typeof parsePackageSources>;
