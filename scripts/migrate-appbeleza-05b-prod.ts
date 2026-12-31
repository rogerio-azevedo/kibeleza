import { runMigration05BProdCli } from "@/modules/migration-05b/prod-runner";

runMigration05BProdCli(process.argv.slice(2), process.env)
  .then((result) => {
    process.stdout.write(`${result.stdout}\n`);
    process.exitCode = result.exitCode;
  })
  .catch((error: unknown) => {
    const message =
      error instanceof Error
        ? error.message
        : "Falha inesperada no executor operacional 05B de produção.";
    process.stderr.write(`ERRO [05B-PROD]: ${message}\n`);
    process.exitCode = 1;
  });
