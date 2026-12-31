import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { customerProfiles, legacyPackageBalances, legacyPackageCatalog } from "@/db/schema";
import { requireLocationAccess } from "@/modules/authorization/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { DomainError } from "@/lib/errors";
import { z } from "zod";

type Context={actor:AuthenticatedActor;organizationSlug:string;locationSlug:string};
export async function listCustomerPackageBalances(params:Context & {customerProfileId:string}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"clients:view"});
  const id=z.uuid().safeParse(params.customerProfileId);
  if(!id.success) throw new DomainError("NOT_FOUND","Cliente não encontrado neste salão.");
  const db=getDb();
  const [customer]=await db.select({id:customerProfiles.id}).from(customerProfiles).where(and(eq(customerProfiles.organizationId,scope.organizationId),eq(customerProfiles.id,id.data)));
  if(!customer) throw new DomainError("NOT_FOUND","Cliente não encontrado neste salão.");
  return db.select({id:legacyPackageBalances.id,description:legacyPackageBalances.description,totalSessions:legacyPackageBalances.totalSessions,usedSessions:legacyPackageBalances.usedSessions,remainingSessions:legacyPackageBalances.remainingSessions,creditCents:legacyPackageBalances.creditCents,expiryDate:legacyPackageBalances.expiryDate,expiryStatus:legacyPackageBalances.expiryStatus}).from(legacyPackageBalances).where(and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),eq(legacyPackageBalances.customerProfileId,customer.id))).orderBy(asc(legacyPackageBalances.description),asc(legacyPackageBalances.id));
}
export async function listLegacyPackageCatalog(params:Context){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"services:view"});
  return getDb().select({id:legacyPackageCatalog.id,kind:legacyPackageCatalog.kind,description:legacyPackageCatalog.description,priceCents:legacyPackageCatalog.priceCents,totalPriceCents:legacyPackageCatalog.totalPriceCents,durationMinutes:legacyPackageCatalog.durationMinutes}).from(legacyPackageCatalog).where(and(eq(legacyPackageCatalog.organizationId,scope.organizationId),eq(legacyPackageCatalog.locationId,scope.locationId))).orderBy(asc(legacyPackageCatalog.kind),asc(legacyPackageCatalog.description));
}
