"use server";

import "server-only";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { searchOwnBookingCustomers } from "@/modules/professional-portal/booking-scope";
import { createOwnAppointment, suggestOwnAppointmentSlots } from "@/modules/appointments/service";

type Unit = {organizationSlug:string;locationSlug:string};
const errorMessage=(error:unknown)=>isDomainError(error)?error.message:"Não foi possível concluir agora. Tente novamente.";

export async function ownBookingSearch(unit:Unit,query:string) {
  try {return {ok:true as const,customers:await searchOwnBookingCustomers({...unit,actor:await requireAuthenticatedActor(),query})};}
  catch(error){return {ok:false as const,error:errorMessage(error)};}
}
export async function ownBookingSlots(unit:Unit,date:string,serviceId:string) {
  try {return {ok:true as const,...await suggestOwnAppointmentSlots({...unit,actor:await requireAuthenticatedActor(),date,serviceId})};}
  catch(error){return {ok:false as const,error:errorMessage(error)};}
}
export async function ownBookingSubmit(unit:Unit,input:unknown) {
  try {
    const hdrs=await headers();
    const result=await createOwnAppointment({...unit,actor:await requireAuthenticatedActor(hdrs),input,ipAddress:extractClientIp(hdrs),userAgent:hdrs.get("user-agent")});
    return {ok:true as const,...result};
  }
  catch(error){return {ok:false as const,error:errorMessage(error)};}
}
