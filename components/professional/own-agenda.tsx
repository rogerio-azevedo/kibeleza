import Link from "next/link";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Clock3 } from "lucide-react";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { addDaysToIsoDate } from "@/lib/time-slots";
import { APPOINTMENT_STATUS_LABELS } from "@/modules/appointments/schemas";
import type { OwnAgendaDTO } from "@/modules/professional-portal/service";

const variants: Record<keyof typeof APPOINTMENT_STATUS_LABELS, BadgeProps["variant"]> = {
  scheduled: "warning", confirmed: "info", completed: "success", cancelled: "secondary", no_show: "destructive",
};
export function OwnAgenda({ agenda, baseHref, canBook=false }: {agenda: OwnAgendaDTO; baseHref: string; canBook?:boolean}) {
  const date = new Date(agenda.dateIso + "T12:00:00Z");
  const dayLabel = new Intl.DateTimeFormat("pt-BR", {timeZone:"UTC", weekday:"long", day:"numeric", month:"long"}).format(date);
  const isToday = agenda.dateIso === agenda.todayIso;
  const upcoming = agenda.appointments.filter(row => row.upcoming);
  const next = isToday ? upcoming[0] : undefined;
  return <section className="mx-auto max-w-3xl space-y-4" aria-label="Minha agenda">
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">Sua rotina de atendimento</p>
      <h1 className="text-2xl font-semibold tracking-tight">Minha agenda</h1>
      {agenda.professionalName && <p className="text-sm text-muted-foreground">Olá, {agenda.professionalName}.</p>}
    </div>
    {canBook && agenda.professionalName && <Link prefetch={false} href={baseHref+"?data="+agenda.dateIso+"&agendar=1"} className={buttonVariants({className:"w-full sm:w-auto"})}><CalendarPlus aria-hidden="true" className="size-4"/> Novo agendamento</Link>}
    {!agenda.professionalName ? <Card className="p-5 space-y-2"><h2 className="font-semibold">Cadastro profissional não vinculado</h2><p className="text-sm text-muted-foreground">Peça à gestão do salão para vincular seu cadastro profissional a esta conta e unidade. Nenhum atendimento foi exibido.</p></Card> : <>
      <Card className="p-3 space-y-3">
        <nav className="flex items-center justify-between gap-2" aria-label="Selecionar dia">
          <Link prefetch={false} aria-label="Dia anterior" href={baseHref+"?data="+addDaysToIsoDate(agenda.dateIso,-1)} className={buttonVariants({variant:"outline",size:"icon"})}><ChevronLeft aria-hidden="true" className="size-5"/></Link>
          <div className="min-w-0 text-center"><p className="text-xs text-muted-foreground">{isToday ? "Hoje" : agenda.dateIso.slice(0,4)}</p><p className="font-semibold text-sm capitalize">{dayLabel}</p></div>
          <Link prefetch={false} aria-label="Próximo dia" href={baseHref+"?data="+addDaysToIsoDate(agenda.dateIso,1)} className={buttonVariants({variant:"outline",size:"icon"})}><ChevronRight aria-hidden="true" className="size-5"/></Link>
        </nav>
        {!isToday && <Link prefetch={false} href={baseHref} className={buttonVariants({variant:"secondary",size:"md",className:"w-full"})}>Voltar a hoje</Link>}
      </Card>
      {next && <Card className="p-4 border-primary/30 bg-primary/5">
        <p className="flex items-center gap-2 text-xs font-semibold text-primary"><Clock3 aria-hidden="true" className="size-4"/> Próximo atendimento</p>
        <p className="mt-1 text-sm font-medium break-words">{next.startTime} · {next.serviceName}</p>
        <p className="text-sm text-muted-foreground break-words">{next.customerName}</p>
      </Card>}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Atendimentos</h2>
        <span className="text-xs text-muted-foreground">{agenda.appointments.length} {agenda.appointments.length === 1 ? "agendamento" : "agendamentos"}</span>
      </div>
      {agenda.appointments.length === 0 ? <Card className="p-6 text-center space-y-2"><CalendarDays className="size-8 mx-auto text-muted-foreground" aria-hidden="true"/><p className="font-medium">Nenhum atendimento neste dia</p><p className="text-sm text-muted-foreground">Consulte os próximos dias usando as setas acima.</p></Card> :
      <ol className="space-y-2">{agenda.appointments.map((row, index) => <li key={index}><Card className="flex gap-3 items-start p-3 sm:p-4">
        <div className="w-[70px] shrink-0 border-r border-border pr-3 tabular-nums"><p className="font-semibold text-base">{row.startTime}</p><p className="text-xs text-muted-foreground">{row.endTime}</p></div>
        <div className="flex-1 min-w-0 space-y-1"><p className="font-semibold leading-snug break-words">{row.serviceName}</p><p className="text-sm text-muted-foreground break-words">{row.customerName}</p><Badge variant={variants[row.status]}>{APPOINTMENT_STATUS_LABELS[row.status]}</Badge></div>
      </Card></li>)}</ol>}
    </>}
  </section>;
}
