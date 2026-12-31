import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GET as listAccessProfilesRoute,
  POST as createAccessProfileRoute,
} from "@/app/api/organizations/[organizationSlug]/access-profiles/route";
import { POST as setAccessProfileStatusRoute } from "@/app/api/organizations/[organizationSlug]/access-profiles/[profileId]/status/route";
import {
  GET as listCustomersRoute,
  POST as createCustomerRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import {
  DELETE as revokeProfileFromMembershipRoute,
  POST as assignProfileToMembershipRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/memberships/[membershipId]/profiles/route";
import { POST as revokeMembershipRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/memberships/[membershipId]/revoke/route";
import {
  GET as listTeamRoute,
  POST as createTeamRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import {
  GET as getTeamDetailRoute,
  PATCH as updateTeamRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/[staffId]/route";
import { POST as setTeamStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/[staffId]/status/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  auditEvents,
  invitations,
  professionalProfiles,
  session as sessionTable,
  locations,
  membershipAccessProfiles,
  memberships,
  organizations,
  persons,
  platformAdmins,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { getServerSession } from "@/modules/auth/session";
import { POST as createInvitationRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/invitations/route";
import { acceptInvitationByToken, createLocationInvitation, hashInviteToken, reissueLocationInvitation, revokeLocationInvitation } from "@/modules/invitations/service";
import { changeProfessionalAccountLink, listProfessionalAccountOptions } from "@/modules/memberships/professional-account-link";
import { getOwnAgenda, resolveActiveOwnProfessional } from "@/modules/professional-portal/service";
import { signInWithEmailPassword } from "@/modules/auth/service";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

function jsonReq(
  url: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  cookie?: string,
  body?: unknown,
) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Fatia 02B — Equipe, Profissionais sem login e Perfis de Acesso Personalizáveis", () => {
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let locA1: { id: string; slug: string };
  let locA2: { id: string; slug: string };
  let locB1: { id: string; slug: string };
  let ownerACookie: string;
  let ownerALocA1MembershipId: string;
  let gestorA1Cookie: string;
  let profA2Cookie: string;
  let profA2MembershipId: string;
  let ownerBCookie: string;
  let superadminCookie: string;

  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
    const db = getDb();
    const password = "FixturePassword#2026";
    const passwordHash = await hashPassword(password);
    const now = new Date();

    const [a] = await db
      .insert(organizations)
      .values({ name: "Salão Aurora", slug: "salao-aurora", status: "active" })
      .returning();
    const [b] = await db
      .insert(organizations)
      .values({ name: "Studio Brisa", slug: "studio-brisa", status: "active" })
      .returning();
    orgA = { id: a!.id, slug: a!.slug };
    orgB = { id: b!.id, slug: b!.slug };

    const [la1] = await db
      .insert(locations)
      .values({
        organizationId: orgA.id,
        name: "Unidade Centro",
        slug: "centro",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    const [la2] = await db
      .insert(locations)
      .values({
        organizationId: orgA.id,
        name: "Unidade Jardins",
        slug: "jardins",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    const [lb1] = await db
      .insert(locations)
      .values({
        organizationId: orgB.id,
        name: "Unidade Norte",
        slug: "norte",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    locA1 = { id: la1!.id, slug: la1!.slug };
    locA2 = { id: la2!.id, slug: la2!.slug };
    locB1 = { id: lb1!.id, slug: lb1!.slug };

    const createUser = async (name: string, email: string) => {
      const id = crypto.randomUUID();
      await db.insert(userTable).values({
        id,
        name,
        email,
        emailVerified: true,
        accountStatus: "active",
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(accountTable).values({
        id: crypto.randomUUID(),
        accountId: id,
        providerId: "credential",
        userId: id,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      });
      const signed = await signInWithEmailPassword(
        { email, password },
        new Headers({ "x-forwarded-for": "127.0.0.1" }),
      );
      return {
        id,
        cookie: extractCookieHeaderFromSetCookie(signed.responseHeaders),
      };
    };

    const grant = async (
      userId: string,
      organizationId: string,
      locationId: string | null,
      roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional",
    ) => {
      const [m] = await db
        .insert(memberships)
        .values({
          userId,
          organizationId,
          locationId,
          scopeType: locationId ? "location" : "organization",
          status: "active",
        })
        .returning();
      await db.insert(roleAssignments).values({
        organizationId,
        locationId,
        membershipId: m!.id,
        roleCode,
        status: "active",
      });
      return m!.id;
    };

    const ownerA = await createUser("Clara Owner", "owner.a@exemplo.local");
    ownerACookie = ownerA.cookie;
    await grant(ownerA.id, orgA.id, null, "proprietario");
    ownerALocA1MembershipId = await grant(
      ownerA.id,
      orgA.id,
      locA1.id,
      "proprietario",
    );
    await grant(ownerA.id, orgA.id, locA2.id, "proprietario");

    const gestorA1 = await createUser("Rafael Gestor", "gestor.a1@exemplo.local");
    gestorA1Cookie = gestorA1.cookie;
    await grant(gestorA1.id, orgA.id, locA1.id, "gestor");

    const profA2 = await createUser("Lúcia Prof", "prof.a2@exemplo.local");
    profA2Cookie = profA2.cookie;
    profA2MembershipId = await grant(
      profA2.id,
      orgA.id,
      locA2.id,
      "profissional",
    );

    const ownerB = await createUser("Carlos Owner B", "owner.b@exemplo.local");
    ownerBCookie = ownerB.cookie;
    await grant(ownerB.id, orgB.id, null, "proprietario");
    await grant(ownerB.id, orgB.id, locB1.id, "proprietario");

    const superadmin = await createUser("Super Admin", "super@exemplo.local");
    superadminCookie = superadmin.cookie;
    await db.insert(platformAdmins).values({
      userId: superadmin.id,
      role: "superadmin",
      status: "active",
      grantedBy: "test",
    });
  });

  afterAll(async () => {
    await closeDb();
  });


  async function professionalLinkFixture() {
    const db = getDb();
    const actor = await getServerSession(new Headers({cookie: ownerACookie}));
    const professionalActor = await getServerSession(new Headers({cookie: profA2Cookie}));
    if (!actor || !professionalActor) throw new Error("Fixture de sessão inválida");
    const context = {organizationSlug: orgA.slug, locationSlug: locA2.slug, actor};
    const create = async (name: string, phone: string, locationIds = [locA2.id]) => {
      const response = await createTeamRoute(
        jsonReq("http://localhost:3000/team", "POST", ownerACookie, {
          fullName: name, phone, email: name.toLowerCase().replaceAll(" ", ".") + "@example.test",
          jobTitle: "Cabeleireira", locationIds, isProfessional: true, displayName: name,
          colorToken: "sage", acceptsBookings: true,
        }),
        {params: Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA2.slug})},
      );
      expect(response.status).toBe(201);
      const result = await response.json() as {personId:string; professional:{id:string}};
      return result;
    };
    const first = await create("Profissional Um", "(65) 99911-2201");
    const second = await create("Profissional Dois", "(65) 99911-2202");
    const input = {operation:"link", membershipId:profA2MembershipId, professionalId:first.professional.id} as const;
    return {db, actor, professionalActor, context, first, second, input};
  }

  it("vincula a conta profissional pelo proprietário, usa agenda própria e desvincula com auditoria e sessão revogada", async () => {
    const {db, professionalActor, context, first, second, input} = await professionalLinkFixture();
    const ownContext = {...context, actor:professionalActor};
    expect((await getOwnAgenda(ownContext)).professionalName).toBeNull();
    expect((await listProfessionalAccountOptions(context)).candidates.map(p => p.id)).toContain(first.professional.id);
    const prior = (await db.select().from(persons).where(eq(persons.id, first.personId)))[0]!;
    const result = await changeProfessionalAccountLink({...context,input});
    expect(result.personId).toBe(first.personId);
    expect((await getOwnAgenda(ownContext)).professionalName).toBe("Profissional Um");
    expect(await resolveActiveOwnProfessional({organizationId:orgB.id, locationId:locB1.id,userId:professionalActor.userId})).toBeNull();
    const linked = await listProfessionalAccountOptions(context);
    expect(linked.linked).toContainEqual({membershipId:profA2MembershipId,personId:first.personId,name:"Profissional Um"});
    expect(linked.candidates.map(p => p.id)).not.toContain(first.professional.id);
    expect(linked.candidates.map(p => p.id)).toContain(second.professional.id);
    const after = (await db.select().from(persons).where(eq(persons.id,first.personId)))[0]!;
    expect(after).toMatchObject({id:prior.id,userId:professionalActor.userId,email:prior.email,fullName:prior.fullName,version:prior.version + 1});
    await expect(changeProfessionalAccountLink({...context,input:{...input,professionalId:second.professional.id}})).rejects.toMatchObject({code:"CONFLICT"});
    await expect(changeProfessionalAccountLink({...context,input:{operation:"unlink",membershipId:profA2MembershipId,personId:second.personId}})).rejects.toMatchObject({code:"CONFLICT"});
    const unlink = await changeProfessionalAccountLink({...context,input:{operation:"unlink",membershipId:profA2MembershipId,personId:first.personId}});
    expect(unlink.sessionsRevoked).toBe(1);
    expect(await getServerSession(new Headers({cookie:profA2Cookie}))).toBeNull();
    expect(await resolveActiveOwnProfessional({organizationId:orgA.id,locationId:locA2.id,userId:professionalActor.userId})).toBeNull();
    expect((await db.select().from(persons).where(eq(persons.id,first.personId)))[0]).toMatchObject({id:prior.id,userId:null,email:prior.email,version:prior.version + 2});
    expect(await db.select().from(sessionTable).where(eq(sessionTable.userId,professionalActor.userId))).toHaveLength(0);
    expect((await db.select().from(auditEvents).where(eq(auditEvents.targetId,first.personId))).filter(a => a.action.startsWith("professional.account")).map(a => a.action).sort()).toEqual(["professional.account_linked","professional.account_unlinked"]);
  });

  it("nega gestor, profissional, outro salão, vínculo em unidade errada e conta com papel adicional", async () => {
    const {db, actor, professionalActor, context, first, input} = await professionalLinkFixture();
    const manager = await getServerSession(new Headers({cookie:gestorA1Cookie}));
    const ownerB = await getServerSession(new Headers({cookie:ownerBCookie}));
    expect(manager).not.toBeNull(); expect(ownerB).not.toBeNull();
    await expect(changeProfessionalAccountLink({...context,actor:professionalActor,input})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(changeProfessionalAccountLink({...context,actor:manager!,locationSlug:locA1.slug,input})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(changeProfessionalAccountLink({actor:ownerB!,organizationSlug:orgB.slug,locationSlug:locB1.slug,input})).rejects.toMatchObject({code:"NOT_FOUND"});
    await expect(changeProfessionalAccountLink({actor,organizationSlug:orgA.slug,locationSlug:locA1.slug,input})).rejects.toMatchObject({code:"NOT_FOUND"});
    const otherUnitRes = await createTeamRoute(
      jsonReq("http://localhost:3000/team", "POST", ownerACookie, {
        fullName:"Profissional Centro", phone:"(65) 99911-2299", isProfessional:true,
        displayName:"Profissional Centro", colorToken:"sage",locationIds:[locA1.id],acceptsBookings:true,
      }),
      {params:Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA1.slug})},
    );
    expect(otherUnitRes.status).toBe(201);
    const otherUnit = await otherUnitRes.json();
    await expect(changeProfessionalAccountLink({...context,input:{...input,professionalId:otherUnit.professional.id}})).rejects.toMatchObject({code:"CONFLICT"});
    await db.update(userTable).set({accountStatus:"suspended"}).where(eq(userTable.id,professionalActor.userId));
    await expect(changeProfessionalAccountLink({...context,input})).rejects.toMatchObject({code:"CONFLICT"});
    await db.update(userTable).set({accountStatus:"active"}).where(eq(userTable.id,professionalActor.userId));
    await db.update(persons).set({userId:manager!.userId}).where(eq(persons.id,first.personId));
    await expect(changeProfessionalAccountLink({...context,input})).rejects.toMatchObject({code:"CONFLICT"});
    expect((await db.select().from(persons).where(eq(persons.id,first.personId)))[0]?.userId).toBe(manager!.userId);
    await db.update(persons).set({userId:null}).where(eq(persons.id,first.personId));
    await db.insert(roleAssignments).values({organizationId:orgA.id,locationId:locA2.id,membershipId:profA2MembershipId,roleCode:"recepcionista",status:"active"});
    await expect(changeProfessionalAccountLink({...context,input})).rejects.toMatchObject({code:"CONFLICT"});
    expect((await db.select().from(persons).where(eq(persons.id,first.personId)))[0]?.userId).toBeNull();
  });

  it("não sobrescreve vínculos existentes nem duplica em concorrência", async () => {
    const {db,context,first,second,input,professionalActor} = await professionalLinkFixture();
    const results = await Promise.allSettled([
      changeProfessionalAccountLink({...context,input}),
      changeProfessionalAccountLink({...context,input:{...input,professionalId:second.professional.id}}),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const linked = await db.select().from(persons).where(eq(persons.userId,professionalActor.userId));
    expect(linked).toHaveLength(1);
    expect([first.personId,second.personId]).toContain(linked[0]!.id);
  });


  it("convite profissional exige seleção no servidor e vincula automaticamente no aceite de nova conta", async () => {
    const {db, context, first, second, professionalActor} = await professionalLinkFixture();
    const endpoint = { params:Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA2.slug}) };
    const missing = await createInvitationRoute(jsonReq("http://localhost:3000/invitations","POST",ownerACookie,
      {email:"novo-prof@example.test",roleCode:"profissional"}),endpoint);
    expect(missing.status).toBe(400);
    const invalid = await createInvitationRoute(jsonReq("http://localhost:3000/invitations","POST",ownerACookie,
      {email:"novo-prof@example.test",roleCode:"recepcionista",professionalId:first.professional.id}),endpoint);
    expect(invalid.status).toBe(400);
    const original = (await db.select().from(persons).where(eq(persons.id,first.personId)))[0]!;
    const invite = await createLocationInvitation({...context,input:{email:"novo-prof@example.test",roleCode:"profissional",professionalId:first.professional.id}});
    expect(invite.invitation).toMatchObject({professionalId:first.professional.id,professionalName:"Profissional Um"});
    expect((await listProfessionalAccountOptions(context)).candidates.map(p=>p.id)).not.toContain(first.professional.id);
    await expect(createLocationInvitation({...context,input:{email:"outra-conta@example.test",roleCode:"profissional",professionalId:first.professional.id}})).rejects.toMatchObject({code:"CONFLICT"});
    await expect(changeProfessionalAccountLink({...context,input:{operation:"link",membershipId:profA2MembershipId,professionalId:first.professional.id}})).rejects.toMatchObject({code:"CONFLICT"});
    const rotated = await reissueLocationInvitation({...context,invitationId:invite.invitation.id});
    expect(rotated.invitation).toMatchObject({id:invite.invitation.id,professionalId:first.professional.id,expiresAt:invite.invitation.expiresAt});
    expect(rotated.inviteToken).not.toBe(invite.inviteToken);
    await expect(acceptInvitationByToken({rawToken:invite.inviteToken,body:{mode:"new_account",name:"Novo Login",password:"NovoLogin#2027"},sessionActor:null})).rejects.toMatchObject({code:"INVITATION_INVALID"});
    const accepted = await acceptInvitationByToken({rawToken:rotated.inviteToken,body:{mode:"new_account",name:"Novo Login",password:"NovoLogin#2027"},sessionActor:null});
    expect(accepted.createdNewAccount).toBe(true);
    const signed = await signInWithEmailPassword({email:"novo-prof@example.test",password:"NovoLogin#2027"},new Headers({"x-forwarded-for":"127.0.0.1"}));
    const cookie = extractCookieHeaderFromSetCookie(signed.responseHeaders);
    const newActor = await getServerSession(new Headers({cookie}));
    expect(newActor).not.toBeNull();
    expect(newActor?.userId).not.toBe(professionalActor.userId);
    expect((await getOwnAgenda({...context,actor:newActor!})).professionalName).toBe("Profissional Um");
    expect((await db.select().from(persons).where(eq(persons.id,first.personId)))[0]).toMatchObject({id:original.id,email:original.email,fullName:original.fullName,userId:newActor!.userId,version:original.version+1});
    expect((await db.select().from(persons).where(eq(persons.id,second.personId)))[0]?.userId).toBeNull();
    await expect(reissueLocationInvitation({...context,invitationId:invite.invitation.id})).rejects.toMatchObject({code:"CONFLICT"});
    await expect(revokeLocationInvitation({...context,invitationId:invite.invitation.id})).rejects.toMatchObject({code:"CONFLICT"});
    const audit=(await db.select().from(auditEvents).where(eq(auditEvents.targetId,first.personId))).find(a=>a.action==="professional.account_linked");
    expect(audit?.metadata).toMatchObject({via:"invitation",invitationId:invite.invitation.id,linkedUserId:newActor!.userId});
  });

  it("aceite existente exige sessão certa, valida papel exclusivo e não sobrescreve vínculos", async () => {
    const {db,context,first,second,professionalActor} = await professionalLinkFixture();
    const professionalInvite = await createLocationInvitation({...context,input:{email:professionalActor.email,roleCode:"profissional",professionalId:first.professional.id}});
    const body = {mode:"existing_account"} as const;
    await expect(acceptInvitationByToken({rawToken:professionalInvite.inviteToken,body,sessionActor:context.actor})).rejects.toMatchObject({code:"FORBIDDEN"});
    const [extraRole] = await db.insert(roleAssignments).values({organizationId:orgA.id,locationId:locA2.id,membershipId:profA2MembershipId,roleCode:"recepcionista",status:"active"}).returning();
    await expect(acceptInvitationByToken({rawToken:professionalInvite.inviteToken,body,sessionActor:professionalActor})).rejects.toMatchObject({code:"CONFLICT"});
    expect((await db.select().from(persons).where(eq(persons.id,first.personId)))[0]?.userId).toBeNull();
    expect((await db.select().from(invitations).where(eq(invitations.id,professionalInvite.invitation.id)))[0]?.status).toBe("pending");
    await db.delete(roleAssignments).where(eq(roleAssignments.id,extraRole!.id));
    expect((await acceptInvitationByToken({rawToken:professionalInvite.inviteToken,body,sessionActor:professionalActor})).createdNewAccount).toBe(false);
    expect((await getOwnAgenda({...context,actor:professionalActor})).professionalName).toBe("Profissional Um");
    await expect(createLocationInvitation({...context,input:{email:professionalActor.email,roleCode:"profissional",professionalId:second.professional.id}})).rejects.toMatchObject({code:"CONFLICT"});
  });

  it("convites associados respeitam escopo, revogação/expiração e concorrência; perfil inativo bloqueia aceite atomicamente", async () => {
    const {db,context,first,second} = await professionalLinkFixture();
    const manager = await getServerSession(new Headers({cookie:gestorA1Cookie}));
    const ownerB = await getServerSession(new Headers({cookie:ownerBCookie}));
    const input = {roleCode:"profissional",email:"profile-race@example.test",professionalId:first.professional.id};
    await expect(createLocationInvitation({...context,actor:manager!,locationSlug:locA1.slug,input})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(createLocationInvitation({...context,actor:ownerB!,organizationSlug:orgB.slug,locationSlug:locB1.slug,input})).rejects.toMatchObject({code:"NOT_FOUND"});
    await expect(createLocationInvitation({...context,locationSlug:locA1.slug,input})).rejects.toMatchObject({code:"CONFLICT"});
    const race=await Promise.allSettled([
      createLocationInvitation({...context,input}),
      createLocationInvitation({...context,input:{...input,email:"profile-race-2@example.test"}}),
    ]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const chosen=race.find(r=>r.status==="fulfilled")!; if(chosen.status!=="fulfilled")throw Error("sem convite");
    await db.update(invitations).set({expiresAt:new Date(Date.now()-1000)}).where(eq(invitations.id,chosen.value.invitation.id));
    const body={mode:"new_account",name:"Conta Nova",password:"ContaNova#2027"} as const;
    await expect(acceptInvitationByToken({rawToken:chosen.value.inviteToken,body,sessionActor:null})).rejects.toMatchObject({code:"INVITATION_INVALID"});
    await expect(reissueLocationInvitation({...context,invitationId:chosen.value.invitation.id})).rejects.toMatchObject({code:"CONFLICT"});
    const invite = await createLocationInvitation({...context,input:{...input,email:"revogar-profile@example.test"}});
    await revokeLocationInvitation({...context,invitationId:invite.invitation.id});
    await expect(acceptInvitationByToken({rawToken:invite.inviteToken,body,sessionActor:null})).rejects.toMatchObject({code:"INVITATION_INVALID"});
    const inactive = await createLocationInvitation({...context,input:{...input,email:"inactive-profile@example.test",professionalId:second.professional.id}});
    await db.update(professionalProfiles).set({status:"inactive"}).where(eq(professionalProfiles.id,second.professional.id));
    await expect(acceptInvitationByToken({rawToken:inactive.inviteToken,body,sessionActor:null})).rejects.toMatchObject({code:"CONFLICT"});
    expect(await db.select().from(userTable).where(eq(userTable.email,"inactive-profile@example.test"))).toHaveLength(0);
    expect((await db.select().from(invitations).where(eq(invitations.id,inactive.invitation.id)))[0]?.status).toBe("pending");
  });

  it("convite profissional pré-migração sem associação continua aceito e recuperável no vínculo manual", async () => {
    const {db,context,first,professionalActor} = await professionalLinkFixture();
    const raw = crypto.randomBytes(32).toString("base64url");
    const [old] = await db.insert(invitations).values({organizationId:orgA.id,locationId:locA2.id,scopeType:"location",
      roleCode:"profissional",email:professionalActor.email,tokenHash:hashInviteToken(raw),status:"pending",
      invitedByUserId:context.actor.userId,expiresAt:new Date(Date.now()+60_000),professionalProfileId:null}).returning();
    await expect(reissueLocationInvitation({...context,invitationId:old!.id})).rejects.toMatchObject({code:"CONFLICT"});
    await acceptInvitationByToken({rawToken:raw,body:{mode:"existing_account"},sessionActor:professionalActor});
    expect((await getOwnAgenda({...context,actor:professionalActor})).professionalName).toBeNull();
    await changeProfessionalAccountLink({...context,input:{operation:"link",membershipId:profA2MembershipId,professionalId:first.professional.id}});
    expect((await getOwnAgenda({...context,actor:professionalActor})).professionalName).toBe("Profissional Um");
  });

  it("reutiliza Person sem duplicar, permite profissional sem login na agenda e separa recepcionista sem perfil profissional", async () => {
    // 1) Cria cliente primeiro
    const custRes = await createCustomerRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        ownerACookie,
        {
          fullName: "Camila Souza",
          phone: "(65) 99811-2233",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(custRes.status).toBe(201);
    const { customer } = await custRes.json();

    // 2) Promove a MESMA pessoa para equipe + profissional sem login (sem duplicar persons!)
    const profFromPersonRes = await createTeamRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/team",
        "POST",
        ownerACookie,
        {
          existingPersonId: customer.personId,
          jobTitle: "Cabeleireira",
          locationIds: [locA1.id],
          isProfessional: true,
          displayName: "Camila S.",
          specialty: "Escova e corte",
          colorToken: "terracotta",
          acceptsBookings: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(profFromPersonRes.status).toBe(201);
    const profStaff = await profFromPersonRes.json();
    expect(profStaff.personId).toBe(customer.personId);
    expect(profStaff.isAlsoCustomer).toBe(true);
    expect(profStaff.hasLinkedUserAccount).toBe(false);
    expect(profStaff.professional?.displayName).toBe("Camila S.");

    // Confirma que há somente 1 registro em `persons` para Camila
    const db = getDb();
    const personRows = await db
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.organizationId, orgA.id));
    expect(personRows).toHaveLength(1);

    // 3) Cria recepcionista SEM perfil profissional (não entra na agenda)
    const recepStaffRes = await createTeamRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/team",
        "POST",
        ownerACookie,
        {
          fullName: "Beatriz Balcão",
          phone: "(65) 99822-3344",
          jobTitle: "Recepcionista",
          locationIds: [locA1.id],
          isProfessional: false,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(recepStaffRes.status).toBe(201);

    // 4) Profissionais elegíveis na Unidade Centro: apenas Camila (sem login!), nunca Beatriz
    const eligibleA1 = await listEligibleProfessionalsForLocation({
      organizationId: orgA.id,
      locationId: locA1.id,
    });
    expect(eligibleA1).toHaveLength(1);
    expect(eligibleA1[0]!.displayName).toBe("Camila S.");
    expect(eligibleA1[0]!.userId).toBeNull();

    // Unidade Jardins (sem vínculo ainda) tem 0 profissionais elegíveis
    const eligibleA2 = await listEligibleProfessionalsForLocation({
      organizationId: orgA.id,
      locationId: locA2.id,
    });
    expect(eligibleA2).toHaveLength(0);

    // 5) Inativação retira da agenda sem apagar ficha; reativação devolve
    const inactivateRes = await setTeamStatusRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/team/${profStaff.id}/status`,
        "POST",
        ownerACookie,
        { expectedVersion: 1, status: "inactive" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          staffId: profStaff.id,
        }),
      },
    );
    expect(inactivateRes.status).toBe(200);
    expect(
      await listEligibleProfessionalsForLocation({
        organizationId: orgA.id,
        locationId: locA1.id,
      }),
    ).toHaveLength(0);

    // 6) Isolamento cross-tenant: Org B não acessa nem altera equipe da Org A
    const crossTenantGet = await getTeamDetailRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/studio-brisa/locations/norte/team/${profStaff.id}`,
        "GET",
        ownerBCookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgB.slug,
          locationSlug: locB1.slug,
          staffId: profStaff.id,
        }),
      },
    );
    expect(crossTenantGet.status).toBe(404);

    // Gestor/Owner tentando vincular unidade de OUTRO tenant é rejeitado
    const badUnitUpdate = await updateTeamRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/team/${profStaff.id}`,
        "PATCH",
        ownerACookie,
        {
          expectedVersion: 2,
          fullName: "Camila Souza",
          phone: "(65) 99811-2233",
          locationIds: [locB1.id],
          isProfessional: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          staffId: profStaff.id,
        }),
      },
    );
    expect(badUnitUpdate.status).toBe(400);
  });

  it("gerencia perfis personalizáveis no servidor com menor privilégio, revogação imediata e proteção contra escalada/cross-tenant", async () => {
    // 1) Bloqueia criação por gestor, profissional e superadmin sem vínculo
    for (const deniedCookie of [gestorA1Cookie, profA2Cookie, superadminCookie]) {
      const denied = await createAccessProfileRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/salao-aurora/access-profiles",
          "POST",
          deniedCookie,
          {
            name: "Perfil Indevido",
            description: "Não deve passar",
            permissions: ["clients:view"],
          },
        ),
        { params: Promise.resolve({ organizationSlug: orgA.slug }) },
      );
      expect(denied.status).toBe(403);
    }

    // 2) Bloqueia nome reservado e permissão proibida (remuneração / org:manage / futuro não habilitado)
    const reservedNameRes = await createAccessProfileRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/access-profiles",
        "POST",
        ownerACookie,
        {
          name: "Proprietário",
          description: "Tentativa de nome reservado",
          permissions: ["clients:view"],
        },
      ),
      { params: Promise.resolve({ organizationSlug: orgA.slug }) },
    );
    expect(reservedNameRes.status).toBe(400);

    const forbiddenPermRes = await createAccessProfileRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/access-profiles",
        "POST",
        ownerACookie,
        {
          name: "Financeiro Indireto",
          description: "Tentativa de escalar para remuneração",
          permissions: ["clients:view", "compensation:view"],
        },
      ),
      { params: Promise.resolve({ organizationSlug: orgA.slug }) },
    );
    expect(forbiddenPermRes.status).toBe(400);

    // 3) Proprietário cria perfil mínimo: somente `clients:view`
    const createdProfileRes = await createAccessProfileRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/access-profiles",
        "POST",
        ownerACookie,
        {
          name: "Consulta de Clientes",
          description: "Permite somente visualizar fichas de clientes na unidade.",
          permissions: ["clients:view"],
        },
      ),
      { params: Promise.resolve({ organizationSlug: orgA.slug }) },
    );
    expect(createdProfileRes.status).toBe(201);
    const customProfile = await createdProfileRes.json();

    // Antes da atribuição: Profissional A2 é negada em GET /customers (403)
    const beforeAssignRes = await listCustomersRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "GET",
        profA2Cookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(beforeAssignRes.status).toBe(403);

    // Bloqueia autoatribuição pelo proprietário
    const selfAssign = await assignProfileToMembershipRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/memberships/${ownerALocA1MembershipId}/profiles`,
        "POST",
        ownerACookie,
        { profileId: customProfile.id },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          membershipId: ownerALocA1MembershipId,
        }),
      },
    );
    expect(selfAssign.status).toBe(403);

    // Bloqueia outro tenant de ver ou usar o perfil de Org A
    const ownerBListA = await listAccessProfilesRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/access-profiles",
        "GET",
        ownerBCookie,
      ),
      { params: Promise.resolve({ organizationSlug: orgA.slug }) },
    );
    expect(ownerBListA.status).toBe(403);

    // 4) Proprietário atribui perfil "Consulta de Clientes" à Profissional A2 na Unidade Jardins
    const assignRes = await assignProfileToMembershipRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/memberships/${profA2MembershipId}/profiles`,
        "POST",
        ownerACookie,
        { profileId: customProfile.id },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
          membershipId: profA2MembershipId,
        }),
      },
    );
    expect(assignRes.status).toBe(201);

    // Agora Profissional A2 PODE consultar clientes em Jardins (200),
    // mas CONTINUA NEGADA em POST /customers (403) e em Unidade Centro (403)!
    const afterAssignGet = await listCustomersRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "GET",
        profA2Cookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(afterAssignGet.status).toBe(200);

    const afterAssignCreate = await createCustomerRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "POST",
        profA2Cookie,
        { fullName: "Bloqueado", phone: "(65) 99000-0000" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(afterAssignCreate.status).toBe(403);

    const otherUnitGet = await listCustomersRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "GET",
        profA2Cookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(otherUnitGet.status).toBe(403);

    // 5) Desativar perfil com revokeExistingAssignments=true revoga imediatamente e preserva histórico
    const deactivateRes = await setAccessProfileStatusRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/access-profiles/${customProfile.id}/status`,
        "POST",
        ownerACookie,
        {
          expectedVersion: 1,
          status: "inactive",
          revokeExistingAssignments: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          profileId: customProfile.id,
        }),
      },
    );
    expect(deactivateRes.status).toBe(200);
    const deactivated = await deactivateRes.json();
    expect(deactivated.revokedAssignmentsCount).toBe(1);

    // Acesso revogado imediatamente na próxima requisição
    const afterDeactivateGet = await listCustomersRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "GET",
        profA2Cookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(afterDeactivateGet.status).toBe(403);

    // Nova atribuição de perfil desativado é bloqueada (409)
    const reassignInactive = await assignProfileToMembershipRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/memberships/${profA2MembershipId}/profiles`,
        "POST",
        ownerACookie,
        { profileId: customProfile.id },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
          membershipId: profA2MembershipId,
        }),
      },
    );
    expect(reassignInactive.status).toBe(409);

    // Histórico preservado em membership_access_profiles com status='revoked'
    const db = getDb();
    const historyRows = await db
      .select()
      .from(membershipAccessProfiles)
      .where(eq(membershipAccessProfiles.profileId, customProfile.id));
    expect(historyRows).toHaveLength(1);
    expect(historyRows[0]!.status).toBe("revoked");
    expect(historyRows[0]!.revokedAt).not.toBeNull();

    // Reativa, reatribui e testa revogação individual via DELETE
    await setAccessProfileStatusRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/access-profiles/${customProfile.id}/status`,
        "POST",
        ownerACookie,
        { expectedVersion: 2, status: "active" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          profileId: customProfile.id,
        }),
      },
    );
    const reassignOk = await assignProfileToMembershipRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/memberships/${profA2MembershipId}/profiles`,
        "POST",
        ownerACookie,
        { profileId: customProfile.id },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
          membershipId: profA2MembershipId,
        }),
      },
    );
    expect(reassignOk.status).toBe(201);

    const revokeSingle = await revokeProfileFromMembershipRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/memberships/${profA2MembershipId}/profiles`,
        "DELETE",
        ownerACookie,
        { profileId: customProfile.id },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
          membershipId: profA2MembershipId,
        }),
      },
    );
    expect(revokeSingle.status).toBe(200);

    // 6) Proteção do último proprietário: não permite revogar o único proprietário
    const revokeLastOwner = await revokeMembershipRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/memberships/${ownerALocA1MembershipId}/revoke`,
        "POST",
        gestorA1Cookie,
        { revokeSessions: false },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          membershipId: ownerALocA1MembershipId,
        }),
      },
    );
    expect([403, 409]).toContain(revokeLastOwner.status);

    // Listagem de equipe para recepcionista/profissional sem team:view é 403
    const profListTeam = await listTeamRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/team",
        "GET",
        profA2Cookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(profListTeam.status).toBe(403);
  });
});
