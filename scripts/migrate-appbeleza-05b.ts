import { runMigration05BCli } from "../modules/migration-05b/cli-runner";

runMigration05BCli(process.argv.slice(2), process.env)
  .then((result) => {
    console.log(result.stdout);
    process.exitCode = result.exitCode;
  })
  .catch((error) => {
    console.error(
      "Erro na CLI de migração 05B:",
      error instanceof Error ? error.message : String(error),
    );
    process.exitCode = 1;
  });
