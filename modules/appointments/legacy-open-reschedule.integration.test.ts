import crypto from "node:crypto";
import { and,eq } from "drizzle-orm";
import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
import { closeDb,getDb } from "@/db";
import * as s from "@/db/schema";
import { resetAndMigrateTestDatabase,TEST_DATABASE_URL } from "@/tests/helpers/test-db";
import { seedSynthetic05ABaseFor05C } from "@/modules/migration-05c/synthetic-fixtures";
import { addDaysToIsoDate,getTodayIsoInTimeZone,getWeekdayForIsoDate,zonedDateMinuteToUtc } from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { getDayAgendaBoard,rescheduleAppointment } from "./service";
import { openCommand } from "@/modules/commands/service";
import { inspectLegacyCutoverGroup } from "@/modules/commands/legacy-cutover";

describe.skipIf(!process.env.TEST_DATABASE_URL)("Agenda — correção operacional do legado aberto/autorizado",()=>{
  beforeAll(()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>{vi.unstubAllEnvs();await closeDb();});
  it("permite somente ajuste no mesmo dia sem referência financeira e preserva IDs, preço, origem e auditoria",async()=>{
    const db=getDb(),org="agenda-legado-aberto-test",location="matriz";
    const base=await seedSynthetic05ABaseFor05C({db,orgSlug:org,locationSlug:location});
    const tz="America/Cuiaba",today=getTodayIsoInTimeZone(tz),weekday=getWeekdayForIsoDate(today);
    const customer=base.customerIdByLegacyId.get("7001")!,p1=base.professionalIdByLegacyId.get("9001")!,p2=base.professionalIdByLegacyId.get("9002")!,p3=base.professionalIdByLegacyId.get("9003")!,svc=base.serviceIdByLegacyId.get("8001")!;
    const userId=crypto.randomUUID(), email="agenda-test@example.test";
    await db.insert(s.user).values({id:userId,email,name:"Gestor teste",emailVerified:true,accountStatus:"active"});
    const [member]=await db.insert(s.memberships).values({userId,organizationId:base.organizationId,locationId:base.locationId,scopeType:"location",status:"active"}).returning();
    await db.insert(s.roleAssignments).values({organizationId:base.organizationId,locationId:base.locationId,membershipId:member!.id,roleCode:"proprietario",status:"active"});
    const actor:AuthenticatedActor={userId,email,name:"Gestor teste",accountStatus:"active",sessionId:crypto.randomUUID(),sessionExpiresAt:new Date(Date.now()+3600000)};
    const context={actor,organizationSlug:org,locationSlug:location},scope={organizationId:base.organizationId,locationId:base.locationId,locationTimezone:tz};
    await db.update(s.services).set({bookable:true,priceCents:1000,durationMinutes:30}).where(eq(s.services.id,svc));
    for(const prof of [p1,p2,p3]){
      await db.update(s.professionalProfiles).set({acceptsBookings:true}).where(eq(s.professionalProfiles.id,prof));
      await db.insert(s.professionalServices).values({organizationId:base.organizationId,locationId:base.locationId,professionalProfileId:prof,serviceId:svc,customPriceCents:prof===p3?2000:1000});
      await db.insert(s.professionalWeeklySchedules).values({organizationId:base.organizationId,locationId:base.locationId,professionalProfileId:prof,weekday,startMinute:480,endMinute:1200});
    }
    await db.insert(s.locationOperatingHours).values({organizationId:base.organizationId,locationId:base.locationId,weekday,startMinute:480,endMinute:1200});
    const statuses=["open","open","closed","cancelled","open","open","open","open"] as const;
    vi.stubEnv("KB_CUTOVER_LEGACY_APPROVAL",JSON.stringify({organizationId:base.organizationId,locationId:base.locationId,dateIso:today,snapshotSha256:"b".repeat(64),commands:statuses.map((status,i)=>({code:String(50001+i),status}))}));
    const add=async(i:number,minute:number,opts:{packageRef?:string;local?:boolean;unreferenced?:boolean}={})=>{
      const [a]=await db.insert(s.appointments).values({organizationId:base.organizationId,locationId:base.locationId,customerProfileId:customer,professionalProfileId:p1,serviceId:svc,
        startsAt:zonedDateMinuteToUtc(today,minute,tz),endsAt:zonedDateMinuteToUtc(today,minute+30,tz),timezone:tz,serviceNameSnapshot:"Serviço fictício",durationMinutesSnapshot:30,priceCentsSnapshot:1000,status:"confirmed",
        isLegacyImport:!opts.local,legacyAppointmentId:opts.local?null:String(52001+i),legacyCommandCode:opts.local||opts.unreferenced?null:String(50001+i),
        legacyCommandItemId:opts.local||opts.unreferenced?null:String(51001+i),legacyPackageRef:opts.packageRef??null}).returning();
      return a!;
    };
    const open=await add(0,480),open2=await add(1,540),closed=await add(2,600),cancelled=await add(3,660),
      pkg=await add(4,720,{packageRef:"synthetic-pkg"}),mapped=await add(5,780),existingCommand=await add(6,840),
      fiscal=await add(7,900),unknown=await add(8,960),unreferenced=await add(9,1020,{unreferenced:true}),local=await add(10,1080,{local:true});
    await db.update(s.appointments).set({legacyCommandCode:open.legacyCommandCode}).where(eq(s.appointments.id,open2.id));
    await db.insert(s.legacyEntityMappings).values({organizationId:base.organizationId,sourceSystem:"appbeleza",entityType:"command_item",legacyId:mapped.legacyCommandItemId!,sourceDataset:"command_items",rowFingerprint:"synthetic",resolutionStatus:"active"});
    await db.insert(s.commands).values({organizationId:base.organizationId,locationId:base.locationId,customerProfileId:customer,commandNumber:800,isLegacyImport:true,legacyCommandCode:existingCommand.legacyCommandCode,originType:"appointment",status:"cancelled",cancelledAt:new Date(),cancellationReason:"Histórico sintético"});
    // Referência fiscal bloqueia mesmo com origem inicialmente aberta.
    await db.insert(s.legacyFiscalDocuments).values({organizationId:base.organizationId,locationId:base.locationId,legacyDocumentKey:"synthetic-fiscal",legacyCommandCode:fiscal.legacyCommandCode,legacyStatus:"authorized",amountCents:1000});
    const board=await getDayAgendaBoard({...context,date:today});
    expect(board.appointments.filter(a=>a.legacyOpenRescheduleAllowed).map(a=>a.id).sort()).toEqual([open.id,open2.id].sort());
    const move=(id:string,version:number,professionalProfileId:string=p1,startTime="08:15",durationMinutes=45,date=today)=>rescheduleAppointment({...context,appointmentId:id,input:{expectedVersion:version,professionalProfileId,date,startTime,durationMinutes,notes:null}});
    for(const ref of [closed,cancelled,pkg,mapped,existingCommand,fiscal,unknown]){
      await expect(move(ref.id,ref.version)).rejects.toMatchObject({code:"CONFLICT"});
    }
    await expect(move(open.id,open.version,p1,"08:15",45,addDaysToIsoDate(today,1))).rejects.toMatchObject({code:"CONFLICT"});
    const resized=await move(open.id,open.version);
    expect(resized.durationMinutesSnapshot).toBe(45);
    expect(resized.legacyOpenRescheduleAllowed).toBe(true);
    await expect(move(open.id,resized.version,p3)).rejects.toMatchObject({code:"CONFLICT"});
    const moved=await move(open.id,resized.version,p2);
    expect(moved.professionalProfileId).toBe(p2);
    expect(moved.priceCentsSnapshot).toBe(1000);
    expect(moved.legacyAppointmentId).toBe(open.legacyAppointmentId);
    expect(moved.legacyCommandCode).toBe(open.legacyCommandCode);
    expect(moved.legacyCommandItemId).toBe(open.legacyCommandItemId);
    expect((await inspectLegacyCutoverGroup(db,scope,open.legacyCommandCode!)).eligible).toBe(true);
    const audits=await db.select().from(s.auditEvents).where(and(eq(s.auditEvents.action,"appointment.rescheduled"),eq(s.auditEvents.targetId,open.id)));
    expect(audits).toHaveLength(2);
    expect(audits[0]!.metadata).toMatchObject({legacyOpenReschedule:true,sourceStatus:"open",snapshotSha256:"b".repeat(64),legacyCommandItemId:open.legacyCommandItemId,priceCentsSnapshot:1000});
    expect(await db.select().from(s.commandItems)).toHaveLength(0);
    // Importado sem referência financeira e local continuam usando a autorização normal da agenda.
    const unrefMove=await move(unreferenced.id,unreferenced.version,p2,"17:00",30);
    expect(unrefMove.professionalProfileId).toBe(p2);
    const localMove=await move(local.id,local.version,p2,"18:00",30);
    expect(localMove.professionalProfileId).toBe(p2);
    // Abre a comanda autorizada após a alteração, mantendo o novo executor e preço.
    // O grupo exige todos os itens originais, sem dispersar o vínculo por data.
    await expect(openCommand({...context,input:{appointmentIds:[open.id],confirmLegacyCutover:true}})).rejects.toMatchObject({code:"CONFLICT"});
    const adopted=await openCommand({...context,input:{appointmentIds:[open.id,open2.id],confirmLegacyCutover:true}});
    expect(adopted.command.items).toHaveLength(2);
    expect(adopted.command.items.find(i=>i.appointmentId===open.id)?.professionalProfileId).toBe(p2);
    expect(adopted.command.items.find(i=>i.appointmentId===open.id)?.unitPriceCents).toBe(1000);
    expect(adopted.command.items.find(i=>i.appointmentId===open2.id)?.professionalProfileId).toBe(p1);
    expect(adopted.command.legacyCommandCode).toBe(open.legacyCommandCode);
    await expect(move(open.id,moved.version,p1)).rejects.toMatchObject({code:"CONFLICT"});
  },30000);
});
