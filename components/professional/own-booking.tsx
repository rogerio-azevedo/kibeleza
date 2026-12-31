"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CalendarPlus, Search } from "lucide-react";
import { ownBookingSearch, ownBookingSlots, ownBookingSubmit } from "@/app/actions/professional-booking";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";

export function OwnBooking({organizationSlug,locationSlug,date,today,baseHref,services}:{
  organizationSlug:string;locationSlug:string;date:string;today:string;baseHref:string;
  services:Array<{id:string;name:string;duration:number}>;
}) {
  const unit={organizationSlug,locationSlug};
  const router=useRouter();
  const [query,setQuery]=useState("");
  const [customers,setCustomers]=useState<Array<{id:string;name:string}>>([]);
  const [customer,setCustomer]=useState<{id:string;name:string}|null>(null);
  const [service,setService]=useState("");
  const [chosenDate,setChosenDate]=useState(date<today?today:date);
  const [slots,setSlots]=useState<string[]>([]);
  const [time,setTime]=useState("");
  const [searchPerformed,setSearchPerformed]=useState(false);
  const [slotsPerformed,setSlotsPerformed]=useState(false);
  const [error,setError]=useState("");
  const [pending,startTransition]=useTransition();
  const duplicateNames = new Set(customers.filter(c=>customers.some(other=>other.id!==c.id&&other.name.trim().toLocaleLowerCase("pt-BR")===c.name.trim().toLocaleLowerCase("pt-BR"))).map(c=>c.id));
  const request=useRef<{key:string;id:string}|null>(null);
  const clearSlots=()=>{setSlots([]);setTime("");setSlotsPerformed(false);setError("");};
  const search=()=>startTransition(async()=>{
    setError("");setCustomer(null);setCustomers([]);setSearchPerformed(false);
    const result=await ownBookingSearch(unit,query);
    if(result.ok){setCustomers(result.customers);setSearchPerformed(true);}
    else setError(result.error);
  });
  const findSlots=()=>startTransition(async()=>{
    clearSlots();
    const result=await ownBookingSlots(unit,chosenDate,service);
    if(result.ok){setSlots(result.slots);setSlotsPerformed(true);if(!result.slots.length&&result.reason)setError(result.reason);}
    else setError(result.error);
  });
  const submit=()=>startTransition(async()=>{
    if(!customer||!service||!time)return;
    setError("");
    const key=JSON.stringify([customer.id,service,chosenDate,time]);
    if(!request.current||request.current.key!==key)request.current={key,id:crypto.randomUUID()};
    const result=await ownBookingSubmit(unit,{customerProfileId:customer.id,serviceId:service,date:chosenDate,startTime:time,requestId:request.current.id});
    if(!result.ok){setError(result.error);return;}
    router.replace(baseHref+"?data="+encodeURIComponent(result.date));
    router.refresh();
  });
  return <Card className="p-4 space-y-4" aria-label="Novo agendamento próprio">
    <div className="flex items-center justify-between gap-2"><h2 className="font-semibold flex items-center gap-2"><CalendarPlus className="size-5 text-primary" aria-hidden="true"/> Novo agendamento</h2><Link prefetch={false} className={buttonVariants({variant:"ghost",size:"sm"})} href={baseHref+"?data="+date}>Cancelar</Link></div>
    {services.length===0?<p className="text-sm text-muted-foreground">Você ainda não possui serviços habilitados para novos agendamentos nesta unidade.</p>:<>
      <div className="space-y-2">
        <label htmlFor="own-client-search" className="font-medium text-sm">Cliente já cadastrado</label>
        {customer?<div className="flex items-center justify-between gap-2 rounded-md border p-3"><span className="text-sm font-medium break-words">{customer.name}</span><Button variant="ghost" size="sm" disabled={pending} onClick={()=>{setCustomer(null);setCustomers([]);setSearchPerformed(false);}}>Trocar</Button></div>:<>
          <div className="flex gap-2"><Input id="own-client-search" value={query} disabled={pending} onChange={event=>{setQuery(event.target.value);setCustomers([]);setSearchPerformed(false);}} onKeyDown={e=>{if(e.key==="Enter"&&query.trim().length>=4&&!pending){e.preventDefault();search();}}} placeholder="Nome ou telefone completo" maxLength={100}/><Button variant="outline" disabled={pending||query.trim().length<4} onClick={search}><Search className="size-4" aria-hidden="true"/> Buscar</Button></div>
          {customers.length>0&&<ul className="rounded-md border divide-y divide-border">{customers.map(c=><li key={c.id}><button type="button" className="w-full text-left p-3 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" disabled={pending||duplicateNames.has(c.id)} onClick={()=>{setCustomer(c);setCustomers([]);}}>{c.name}</button></li>)}</ul>}
          {duplicateNames.size>0&&<p className="text-xs text-muted-foreground">Existem cadastros com o mesmo nome. Busque pelo telefone completo ou solicite ajuda à recepção.</p>}
          {searchPerformed&&customers.length===0&&<p className="text-xs text-muted-foreground">Nenhum cliente encontrado nesta unidade. Solicite à recepção o cadastro ou ajuste.</p>}
        </>}
      </div>
      <div className="space-y-2">
        <label htmlFor="own-service" className="font-medium text-sm">Serviço</label>
        <SearchableCombobox id="own-service" options={services.map(s=>({value:s.id,label:s.name,detail:s.duration+" min"}))} value={service} onValueChange={value=>{setService(value);clearSlots();}} disabled={pending} placeholder="Selecione um serviço"/>
      </div>
      <div className="space-y-2"><label htmlFor="own-date" className="font-medium text-sm">Data do atendimento</label><Input id="own-date" type="date" min={today} value={chosenDate} disabled={pending} onChange={e=>{setChosenDate(e.target.value);clearSlots();}}/></div>
      <Button className="w-full" variant="outline" disabled={pending||!service||!chosenDate||chosenDate<today} onClick={findSlots}>Ver horários livres</Button>
      {slots.length>0&&<fieldset className="space-y-2"><legend className="text-sm font-medium">Escolha o horário</legend><div className="grid grid-cols-3 sm:grid-cols-6 gap-2">{slots.map(slot=><Button key={slot} aria-pressed={slot===time} variant={slot===time?"primary":"outline"} disabled={pending} onClick={()=>setTime(slot)}>{slot}</Button>)}</div></fieldset>}
      {slotsPerformed&&slots.length===0&&!error&&<p className="text-sm text-muted-foreground">Não há horários futuros disponíveis neste dia.</p>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button className="w-full" disabled={pending||!customer||!service||!time} onClick={submit}>{pending?"Aguarde…":"Confirmar agendamento"+(time?" · "+time:"")}</Button>
      <p className="text-xs text-muted-foreground">Somente na sua agenda. A recepção continua responsável pelos demais atendimentos e alterações.</p>
    </>}
  </Card>;
}
