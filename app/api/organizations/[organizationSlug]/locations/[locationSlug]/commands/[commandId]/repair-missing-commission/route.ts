import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { repairMissingMirrorCommission } from "@/modules/commissions/repair-missing-mirror";
export async function POST(request:Request,context:{params:Promise<{organizationSlug:string;locationSlug:string;commandId:string}>}){
  try{
    const actor=await requireAuthenticatedActor(request.headers);
    return NextResponse.json(await repairMissingMirrorCommission({actor,...await context.params,input:await request.json().catch(()=>null)}),{headers:{"Cache-Control":"no-store"}});
  }catch(error){return toErrorResponse(error)}
}
