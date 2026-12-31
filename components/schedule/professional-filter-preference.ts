/**
 * Preferência local da grade, sem PII, sem data/expiração.
 * IDs ocultos (em vez de IDs visíveis) deixam novos profissionais visíveis
 * por padrão. Zero visível é representado ocultando todos os IDs atuais.
 */
const VERSION=1;
const PREFIX="kibeleza:agenda:profissionais:v1:";
const MAX_HIDDEN_IDS=500;
const MAX_RECORD_LENGTH=23000;
const MAX_MEMORY_SCOPES=32;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type StoragePort=Pick<Storage,"getItem"|"setItem"|"removeItem">;

export function professionalFilterStorageKey(scope:string):string|null {
  return /^[a-f0-9]{64}$/.test(scope) ? PREFIX+scope : null;
}

export function decodeProfessionalFilter(raw:string|null):string[] {
  if(!raw||raw.length>MAX_RECORD_LENGTH)return [];
  try{
    const parsed:unknown=JSON.parse(raw);
    if(!parsed||typeof parsed!=="object")return [];
    const record=parsed as {version?:unknown;hiddenIds?:unknown};
    if(record.version!==VERSION||!Array.isArray(record.hiddenIds)||
      record.hiddenIds.length>MAX_HIDDEN_IDS||!record.hiddenIds.every(id=>typeof id==="string"&&uuid.test(id)))return [];
    return [...new Set(record.hiddenIds.map(id=>id.toLowerCase()))].sort();
  } catch { return []; }
}

type Updater=string[] | ((previous:string[])=>string[]);

/** Isolado por escopo. Escrita recusada (Safari/privacidade/quota) não impede uso da agenda. */
export function createProfessionalFilterStore(getStorage:()=>StoragePort) {
  const memory=new Map<string,string[]>();
  const read=(key:string|null):string[]=>{
    if(!key)return [];
    const cached=memory.get(key);
    if(cached)return [...cached];
    try{return decodeProfessionalFilter(getStorage().getItem(key));}
    catch{return [];}
  };
  function update(key:string|null,next:Updater):string[]{
    if(!key)return [];
    const proposed=typeof next==="function"?next(read(key)):next;
    const ids=[...new Set(proposed.filter(id=>uuid.test(id)).map(id=>id.toLowerCase()))].sort().slice(0,MAX_HIDDEN_IDS);
    try{
      const storage=getStorage();
      if(ids.length===0)storage.removeItem(key); // Todos = sem preferência.
      else storage.setItem(key,JSON.stringify({version:VERSION,hiddenIds:ids}));
      memory.delete(key);
    }catch{
      memory.delete(key);
      memory.set(key,ids);
      if(memory.size>MAX_MEMORY_SCOPES)memory.delete(memory.keys().next().value!);
    }
    return ids;
  }
  return {read,update};
}
