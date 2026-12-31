import { runMigration05AProdCli } from "@/modules/migration-05a/prod-runner";

runMigration05AProdCli(process.argv.slice(2), process.env)
  .then((result) => {
    process.stdout.write(`${result.stdout}\n`);
    process.exitCode = result.exitCode;
  })
  .catch((error: unknown) => {
    const message =
      error instanceof Error
        ? error.message
        : "Falha inesperada no executor operacional 05A de produção.";
    process.stderr.write(`ERRO [05A-PROD]: ${message}\n`);
    process.exitCode = 1;
  });
