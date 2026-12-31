import { runActivationProdCli } from "@/modules/migration-05c/activation-prod";
import { DomainError } from "@/lib/errors";

runActivationProdCli(process.argv.slice(2)).then(result=>{
  process.stdout.write(JSON.stringify(result.output,null,2)+"\n");
  process.exitCode=result.exitCode;
}).catch(error=>{
  process.stderr.write(error instanceof DomainError?error.message+"\n":"Ativação 05C interrompida. Nenhuma saída sensível exibida.\n");
  process.exitCode=1;
});
