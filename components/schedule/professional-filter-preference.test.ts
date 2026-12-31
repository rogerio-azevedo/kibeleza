import {describe,expect,it} from "vitest";
import {createProfessionalFilterStore,decodeProfessionalFilter,professionalFilterStorageKey} from "./professional-filter-preference";

const a="11111111-1111-4111-8111-111111111111";
const b="22222222-2222-4222-8222-222222222222";
const c="33333333-3333-4333-8333-333333333333";
const key=professionalFilterStorageKey("a".repeat(64))!;
const other=professionalFilterStorageKey("b".repeat(64))!;
function fakeStorage(){
  const map=new Map<string,string>();
  const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
  return {map,storage};
}

describe("Preferência persistente de profissionais da agenda",()=>{
  it("preserva seleção entre instâncias, escopos e novos profissionais; Todos remove sem apagar outro usuário",()=>{
    const {map,storage}=fakeStorage();
    const first=createProfessionalFilterStore(()=>storage);
    first.update(key,[a,b]);
    const afterReload=createProfessionalFilterStore(()=>storage);
    expect(afterReload.read(key)).toEqual([a,b]);
    expect(afterReload.read(other)).toEqual([]);
    expect([a,b,c].filter(id=>!afterReload.read(key).includes(id))).toEqual([c]);
    // Todos os atuais ocultos: zero explícito persiste.
    afterReload.update(key,prev=>[...prev,c]);
    expect(createProfessionalFilterStore(()=>storage).read(key)).toEqual([a,b,c]);
    afterReload.update(other,[b]);
    afterReload.update(key,[]);
    expect(map.has(key)).toBe(false);
    expect(afterReload.read(other)).toEqual([b]);
  });
  it("ignora JSON inválido, versões desconhecidas, PII e quantidade excessiva",()=>{
    for(const raw of [null,"{ quebrado","[]",JSON.stringify({version:2,hiddenIds:[a]}),
      JSON.stringify({version:1,hiddenIds:["nome@example.test"]}),JSON.stringify({version:1,hiddenIds:Array(501).fill(a)})]){
      expect(decodeProfessionalFilter(raw)).toEqual([]);
    }
    expect(decodeProfessionalFilter(JSON.stringify({version:1,hiddenIds:[b,a,a]}))).toEqual([a,b]);
    expect(professionalFilterStorageKey("nome@example.test")).toBeNull();
  });
  it("mantém preferência em memória se acesso ou escrita do armazenamento falhar",()=>{
    const denied=createProfessionalFilterStore(()=>{throw new Error("StorageDenied");});
    expect(denied.read(key)).toEqual([]);
    denied.update(key,[a]);
    denied.update(key,prev=>[...prev,b]);
    expect(denied.read(key)).toEqual([a,b]);
    expect(denied.read(other)).toEqual([]);
    denied.update(key,[]);
    expect(denied.read(key)).toEqual([]);
    const {storage}=fakeStorage();
    storage.setItem(key,JSON.stringify({version:1,hiddenIds:[a]}));
    const quota=createProfessionalFilterStore(()=>({...storage,setItem:()=>{throw new Error("Quota");}}));
    quota.update(key,[b]);
    expect(quota.read(key)).toEqual([b]);
    quota.update(key,[]);
    expect(quota.read(key)).toEqual([]);
  });
});
