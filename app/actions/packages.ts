"use server";
import {headers} from "next/headers";
import {revalidatePath} from "next/cache";
import {requireAuthenticatedActor} from "@/modules/auth/session";
import {isDomainError} from "@/lib/errors";
import {approvePackageAppointment,previewPackageContract,configurePackageSale,getAppointmentOperationalPackage,getOperationalCommandPackages} from "@/modules/package-balances/operational-service";
import type {PackageSetupInput} from "@/modules/package-balances/operational-contract";
type Context={organizationSlug:string;locationSlug:string};
const fail=(e:unknown)=>({ok:false as const,error:isDomainError(e)?e.message:"Operação de pacote bloqueada. Confira os dados e a autorização."});
export async function configurePackageSaleAction(p:Context&{input:PackageSetupInput}){
  try{const actor=await requireAuthenticatedActor(await headers());const r=await configurePackageSale({...p,actor});revalidatePath(`/app/o/${p.organizationSlug}`,"layout");return {ok:true as const,version:r.version};}catch(e){return fail(e);}
}
export async function getAppointmentOperationalPackageAction(p:Context&{appointmentId:string}){
  try{const actor=await requireAuthenticatedActor(await headers());return {ok:true as const,data:await getAppointmentOperationalPackage({...p,actor})};}catch(e){return fail(e);}
}
export async function approvePackageAppointmentAction(p:Context&{appointmentId:string;eligibilityId:string;confirmPendingAttendance:true}){
  try{const actor=await requireAuthenticatedActor(await headers());const r=await approvePackageAppointment({...p,actor});revalidatePath(`/app/o/${p.organizationSlug}`,"layout");return {ok:true as const,approvalId:r.approvalId};}catch(e){return fail(e);}
}
export async function getOperationalCommandPackagesAction(p:Context&{commandId:string}){
  try{const actor=await requireAuthenticatedActor(await headers());return {ok:true as const,data:await getOperationalCommandPackages({...p,actor})};}catch(e){return fail(e);}
}

export async function previewPackageContractAction(p:Context&{input:PackageSetupInput}){
  try{const actor=await requireAuthenticatedActor(await headers());return {ok:true as const,data:await previewPackageContract({...p,actor})};}catch(e){return fail(e);}
}
