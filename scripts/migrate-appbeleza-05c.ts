import { runMigration05CCli } from "@/modules/migration-05c/cli-runner";

runMigration05CCli(process.argv.slice(2))
  .then((res) => {
    process.stdout.write(`${res.stdout}\n`);
    process.exit(res.exitCode);
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Erro na CLI de migração 05C: ${message}\n`);
    process.exit(1);
  });
