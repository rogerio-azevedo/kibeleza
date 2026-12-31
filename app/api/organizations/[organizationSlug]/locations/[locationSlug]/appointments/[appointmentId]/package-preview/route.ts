import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { getAppointmentPackagePreview } from "@/modules/package-balances/service";

export async function GET(request:Request, context:{params:Promise<{organizationSlug:string;locationSlug:string;appointmentId:string}>}){
  try{
    const actor=await requireAuthenticatedActor(request.headers);
    const scope=await context.params;
    return NextResponse.json(await getAppointmentPackagePreview({actor,...scope}),{headers:{"Cache-Control":"no-store"}});
  }catch(error){return toErrorResponse(error);}
}
