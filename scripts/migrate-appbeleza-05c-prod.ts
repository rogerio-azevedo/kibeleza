import { run05CProdCli } from "@/modules/migration-05c/prod-runner";
import { DomainError } from "@/lib/errors";

run05CProdCli(process.argv.slice(2)).then(result => {
  process.stdout.write(JSON.stringify(result.output, null, 2) + "\n");
  process.exitCode = result.exitCode;
}).catch(error => {
  // Erros PG/FS podem conter linhas pessoais, URLs ou credenciais.
  process.stderr.write(error instanceof DomainError ? error.message + "\n" : "Executor 05C interrompido. Nenhuma saída sensível foi exibida.\n");
  process.exitCode = 1;
});
