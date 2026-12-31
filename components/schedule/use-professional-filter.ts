"use client";

import { useCallback,useMemo,useSyncExternalStore } from "react";
import { createProfessionalFilterStore,professionalFilterStorageKey } from "./professional-filter-preference";

const store=createProfessionalFilterStore(()=>window.localStorage);
const listeners=new Set<()=>void>();
const serverSnapshot=()=>null;

/**
 * String primitiva como snapshot estável; a primeira renderização do SSR/f5
 * nunca mostra todos os profissionais antes de ler a preferência do usuário.
 */
export function useProfessionalFilter(scope:string) {
  const key=professionalFilterStorageKey(scope);
  const getSnapshot=useCallback(()=>JSON.stringify(store.read(key)),[key]);
  const subscribe=useCallback((callback:()=>void)=>{
    listeners.add(callback);
    const handle=(event:StorageEvent)=>{
      if(event.key===key||event.key===null)callback();
    };
    window.addEventListener("storage",handle);
    return ()=>{
      listeners.delete(callback);
      window.removeEventListener("storage",handle);
    };
  },[key]);
  const snapshot=useSyncExternalStore(subscribe,getSnapshot,serverSnapshot);
  const excludedProfIds=useMemo<string[]>(()=>snapshot===null?[]:JSON.parse(snapshot),[snapshot]);
  const setExcludedProfIds=useCallback((next:string[]|((prev:string[])=>string[]))=>{
    // Só escreve em ação explícita, nunca em hydration ou troca de rota/data.
    store.update(key,next);
    listeners.forEach(listener=>listener());
  },[key]);
  return {excludedProfIds,setExcludedProfIds,isFilterReady:snapshot!==null};
}
