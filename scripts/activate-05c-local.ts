import { runActivationLocalCli } from "@/modules/migration-05c/activation-local";
import { DomainError } from "@/lib/errors";
runActivationLocalCli(process.argv.slice(2)).then(r=>{
  process.stdout.write(JSON.stringify(r.output,null,2)+"\n");
  process.exitCode=r.exitCode;
}).catch(error=>{
  process.stderr.write(error instanceof DomainError?error.message+"\n":"Ativação local interrompida, saída sensível omitida.\n");
  process.exitCode=1;
});
