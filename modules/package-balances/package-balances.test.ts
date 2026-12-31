import { describe, expect, it } from "vitest";
import { expiry, parsePackageSources } from "./parser";
const pkgs={records:[{legacyPackageId:"11",description:"Pacote fictício",salePriceRaw:"R$ 900,00",totalPriceRaw:"900.00",expiryRaw:"",notes:"Referência sintética"}]};
const combos={records:[{legacyComboId:"11",description:"Combo fictício",priceRaw:"79,00",durationRaw:"45 Minutos"}]};
const sale={legacySaleId:"41",legacyClientId:"7001",legacyPackageId:"11",packageDescription:"Pacote fictício",totalSessions:"10",usedSessions:"8",remainingSessions:"2",creditRaw:"125.00",saleValueRaw:"900.00",expiryRaw:"19/10/2163",soldAt:"01/12/2026 12:00"};
describe("contratos legados de pacotes",()=>{
  it("mantém crédito não proporcional e expiração anômala sem omitir saldo",()=>{
    const p=parsePackageSources(pkgs,combos,{records:[sale]});
    expect(p.summary).toEqual({packages:1,combos:1,sales:1,totalSessions:10,usedSessions:8,remainingSessions:2,creditCents:12500,creditMissing:0,expiryReview:1});
    expect(p.balances[0]).toMatchObject({expiryStatus:"review_required",expiryDate:"2163-10-19",creditCents:12500,soldAtRaw:sale.soldAt});
    expect(p.catalog[1]).toMatchObject({kind:"combo",durationMinutes:45,priceCents:7900});
  });
  it("não assume ausência da data como prazo ilimitado",()=>{
    expect(expiry("")).toEqual({expiryDate:null,expiryStatus:"not_reported"});
    expect(expiry("31/02/2027")).toEqual({expiryDate:null,expiryStatus:"review_required"});
    expect(expiry("29/02/2028")).toEqual({expiryDate:"2028-02-29",expiryStatus:"reported"});
  });
  it("bloqueia IDs iguais, pacote inexistente, saldo errado e valor inválido",()=>{
    for(const sales of [[sale,sale],[{...sale,legacyPackageId:"99"}],[{...sale,remainingSessions:"3"}],[{...sale,creditRaw:"-5"}]]) expect(()=>parsePackageSources(pkgs,combos,{records:sales})).toThrow();
  });
  it("hash independe da ordem das vendas; preserva campos de origem",()=>{
    const second={...sale,legacySaleId:"42"};
    const p=parsePackageSources(pkgs,combos,{records:[sale,second]});
    expect(p.manifestChecksum).toEqual(parsePackageSources(pkgs,combos,{records:[second,sale]}).manifestChecksum);
    expect(p.catalog[0]?.sourcePayload).toHaveProperty("notes","Referência sintética");
  });
});
