import { runMigration05ACli } from "../modules/migration-05a/cli-runner";

runMigration05ACli(process.argv.slice(2), process.env)
  .then((result) => {
    console.log(result.stdout);
    process.exitCode = result.exitCode;
  })
  .catch((error) => {
    console.error(
      "Erro na CLI de migração 05A:",
      error instanceof Error ? error.message : String(error),
    );
    process.exitCode = 1;
  });
