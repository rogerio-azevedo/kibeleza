import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { TEST_DATABASE_URL, resetAndMigrateTestDatabase } from "@/tests/helpers/test-db";
import { seedSynthetic05ABaseFor05C, writeSynthetic05CFixturesToDir } from "./synthetic-fixtures";
import { parse05CProdArgs, run05CProdCli, verify05CProdUrl } from "./prod-runner";

describe("05C prod — preflight, confirmação e reconciliação em banco descartável", () => {
  const now = new Date("2026-12-31T15:00:00Z");
  const env = { DATABASE_URL: TEST_DATABASE_URL };
  let pool: Pool;
  let dir: string;
  beforeAll(async () => {
    await resetAndMigrateTestDatabase(TEST_DATABASE_URL);
    pool = new Pool({connectionString: TEST_DATABASE_URL});
    dir = await mkdtemp(path.join(os.tmpdir(), "05c-prod-test-"));
  });
  afterAll(async () => {
    await pool?.end();
    if (dir) await rm(dir, {recursive: true, force: true});
  });

  it("recusa host diferente, pooler, query SSL ambígua, conexão local sem opção interna", () => {
    const direct = "ep-example.us-east-2.aws.neon.tech";
    const valid = verify05CProdUrl(`postgres://u:p@${direct}/db?sslmode=verify-full`, direct, "db");
    expect(valid.ssl).toEqual({rejectUnauthorized: true, servername: direct});
    expect(valid.connectionString).not.toContain("sslmode");
    expect(() => verify05CProdUrl(`postgres://u:p@${direct}/db?sslmode=require`, direct, "db")).toThrow();
    expect(() => verify05CProdUrl(`postgres://u:p@${direct}/db?sslmode=verify-full&sslmode=require`, direct, "db")).toThrow();
    expect(() => verify05CProdUrl(`postgres://u:p@${direct}/db?sslmode=verify-full&sslcert=x`, direct, "db")).toThrow();
    expect(() => verify05CProdUrl("postgres://u:p@ep-foo-pooler.aws.neon.tech/db?sslmode=verify-full", "ep-foo-pooler.aws.neon.tech", "db")).toThrow();
    expect(() => verify05CProdUrl("postgres://u:p@127.0.0.1/db", "127.0.0.1", "db")).toThrow();
    expect(() => parse05CProdArgs(["--mode", "apply"])).toThrow();
  });

  it("preflight read-only, rejeita drift e aprovação antiga, aplica só após novo checksum; sem ativação/finanças", async () => {
    const db = drizzle(pool, {schema});
    const files = await writeSynthetic05CFixturesToDir(dir);
    const seeded = await seedSynthetic05ABaseFor05C({db, orgSlug:"escovato-runner", locationSlug:"matriz", bundle: files.bundle});
    await db.insert(schema.legacyMigrationBatches).values({organizationId:seeded.organizationId, locationId:seeded.locationId,
      sourceSystem:"appbeleza", batchKind:"history_05b", mode:"apply", status:"applied", parserVersion:"synthetic", manifestChecksum:"synthetic-history", appliedAt:now});
    const backup = path.join(dir, "backup.synthetic");
    const payload = "synthetic backup validation fixture";
    await writeFile(backup, payload);
    const backupHash = crypto.createHash("sha256").update(payload).digest("hex");
    const args = [
      "--org", "escovato-runner", "--location", "matriz", "--org-id", seeded.organizationId,
      "--location-id", seeded.locationId, "--expected-db-host", "127.0.0.1", "--expected-db-name", new URL(TEST_DATABASE_URL).pathname.slice(1),
      "--retain-unresolved-commercial-refs", "--neon-project-id", "project-synthetic", "--expected-dates", "2026-12-31", "--proposal-effective-from", "2027-01-04",
      "--payment-types", files.paymentTypesPath, "--schedules", files.schedulesPath, "--habilitacoes", files.habilitacoesPath,
      "--agenda", files.agendaPath, "--services-commissions", files.servicesCommissionsPath, "--preflight-ref", files.preflightRefPath,
      "--backup-file", backup, "--backup-sha256", backupHash, "--backup-ref", "synthetic-restore-check", "--backup-verified-at", now.toISOString(),
    ];
    const counts = async () => (await db.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM appointments`)).rows[0]!.count;
    const preflight = async (file: string) => {
      const out = await run05CProdCli([...args, "--mode", "preflight", "--approval-file", file], env, {local:true, now});
      expect(out.exitCode).toBe(0);
      expect(out.output).toHaveProperty("approvalChecksum");
      const checksum = (out.output as {approvalChecksum: string}).approvalChecksum;
      expect(JSON.stringify(out.output)).not.toContain(files.bundle.catalogMeta.customers[0]!.fullName);
      return checksum;
    };
    const missingApproval = path.join(dir, "missing.json");
    const blockedRefs = await run05CProdCli([...args.filter(a => a !== "--retain-unresolved-commercial-refs"), "--mode", "preflight", "--approval-file", missingApproval], env, {local:true, now});
    expect(blockedRefs.exitCode).toBe(2);
    expect(blockedRefs.output).toHaveProperty("preview.blockers", expect.arrayContaining([expect.stringMatching(/Referências comerciais/)]));
    await expect(run05CProdCli([...args, "--mode", "preflight", "--approval-file", missingApproval], env, {local:true, now:new Date(now.getTime() + 25*60*60*1000)})).rejects.toThrow(/Backup/);
    const file1 = path.join(dir, "approval1.json");
    const checksum1 = await preflight(file1);
    expect(await counts()).toBe(0);
    const apply = (file: string, checksum: string, date = now) => run05CProdCli([...args, "--mode", "apply", "--approval-file", file, "--approve-checksum", checksum, "--confirm-prod-write"], env, {local:true, now:date});
    await expect(apply(file1, "a".repeat(64))).rejects.toThrow(/aprovação/i);
    // Drift por alteração de campo, não apenas contagem.
    await db.update(schema.services).set({priceCents: 12345}).where(eq(schema.services.id, seeded.serviceIdByLegacyId.get("8001")!));
    await expect(apply(file1, checksum1)).rejects.toThrow(/drift/i);
    expect(await counts()).toBe(0);
    const file2 = path.join(dir, "approval2.json");
    const checksum2 = await preflight(file2);
    const applied = await apply(file2, checksum2);
    expect(applied.exitCode).toBe(0);
    expect(applied.output).toHaveProperty("zeroProtectedSideEffects", true);
    expect(await counts()).toBe(31);
    expect((await db.select().from(schema.locationOperatingHours)).length).toBe(0);
    expect((await db.select().from(schema.professionalProfiles)).every(p => !p.acceptsBookings)).toBe(true);
    expect((await db.select().from(schema.commissionRules)).every(r => r.status === "inactive")).toBe(true);
    expect((await db.select().from(schema.commands)).length).toBe(0);
    await expect(apply(file2, checksum2)).rejects.toThrow(/drift|bloqueio/i);
    expect(await counts()).toBe(31);
  });
});
