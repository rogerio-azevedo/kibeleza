# 05C — Executor de produção inicial (não é delta)

**Não executar até homologar a versão/fonte de corte real.** A agenda de 31/12 usada no ensaio não é a agenda de abertura em 04/01. Este comando é separado de `migrate:05c`, que permanece estritamente local. O runner não aplica migrações DDL, não publica, não automatiza backup ou emissão fiscal e não abre o salão para reservas. Requer 0019 (hash do SQL exato) e lote 05B aplicado na unidade. É destinado à carga inicial; agendas já existentes por ID bloqueiam o apply, e remarcações/cancelamentos e carga incremental exigem executor de delta próprio.

## Preparar

1. Confirmar tenant e unidade (slugs e UUIDs) na produção, em consulta independente, e projeto/endpoint direto (não pooler) e banco no painel Neon. Usar conexão `sslmode=verify-full`; não colocar URL, usuário ou senha na linha de comando/relatório. Carregar `DATABASE_URL` em ambiente seguro. O runner compara banco/host/UUID; quando o Neon disponibilizar a configuração de projeto na sessão, compara também o ID. O vínculo projeto–host precisa ser confirmado no painel porque o PostgreSQL pode não expor o project ID.
2. Criar backup recente do **mesmo banco** e verificar capacidade de restauração em ambiente isolado. Passar caminho para arquivo local não vazio, SHA-256 conferido, identificação da evidência e horário ISO da verificação (até 24 h). O executor verifica integridade do arquivo e idade; não atesta a restauração por si só. A evidência e os dados locais devem ficar fora do Git.
3. Reconciliar a coleta final dos seis arquivos (pagamentos, jornadas, habilitações, agenda, referência e comissões). Confirmar datas da abertura e vigência das propostas de comissão. O arquivo de referência precisa conter métricas de contagem, status, sobreposições e fora da jornada.
4. Realizar em janela exclusiva, com app/Neon agentes sem escrever: o apply bloqueia brevemente tabelas necessárias (inclusive de outros tenants) com timeout de cinco segundos para evitar espera prolongada. Em caso de bloqueio, drift ou qualquer erro, não repetir às cegas.

## Preflight somente leitura

Exemplo esquemático (substituir os placeholders, nunca copiar valores de outro projeto):

```bash
npm run migrate:05c:prod -- --mode preflight \
  --org <slug> --location <slug> --org-id <uuid> --location-id <uuid> \
  --expected-db-host <endpoint-direto-neon> --expected-db-name <banco> --neon-project-id <id> \
  --expected-dates 2027-01-04 --proposal-effective-from 2027-01-04 \
  --payment-types <json> --schedules <json> --habilitacoes <json> \
  --agenda <json> --preflight-ref <json> --services-commissions <json> \
  --backup-file <arquivo-local> --backup-sha256 <sha256> \
  --backup-ref <referencia-restauracao-verificada> --backup-verified-at <horario-iso> \
  --approval-file <novo-arquivo-local-json>
```

O preflight roda em transação read-only, imprime agregados, hash das fontes + referência e estado agregado do tenant e grava artefato de aprovação com permissão 0600 (não sobrescreve). Se houver bloqueios, retorna código 2 sem emitir artefato válido. Revisar o resumo e as referências não resolvidas. Itens/comandas/pacotes sem vínculo somente podem ser retidos como metadados por decisão explícita `--retain-unresolved-commercial-refs`. Esse flag não gera pagamentos nem dá baixa em pacote. A ausência de mapeamento físico de cliente, profissional na unidade ou serviço é bloqueio sem exceção.

Não deriva horários da unidade por padrão; somente se aprovado explicitamente, repetir o preflight com `--derive-location-hours-if-empty`. Isso nunca sobrescreve horários já configurados. Não libera nenhum profissional/serviço para bookings automaticamente e não ativa comissões.

## Aplicação

Após aprovação humana do checksum e da prévia (incluindo flags, backup e datas), repetir os mesmos argumentos trocando `--mode preflight` por `--mode apply --confirm-prod-write --approve-checksum <approvalChecksum>`. O artefato expira em 24 h, vincula fontes, destino, estado, backup e opções. Qualquer alteração exige novo preflight/novo arquivo e aprovação. O código revalida tudo **dentro** da transação serializável com locks; o engine executa em savepoint. Antes do commit externo, verifica deltas persistidos e hashes das tabelas protegidas. Não cria/atualiza comandas nem vincula ponteiros de itens (permanece referência legada nos agendamentos), não movimenta caixa/estoque, não recalcula comissão, não emite fiscal, não convida usuários. Propostas de comissão não entram ativas. O runner não faz rollback remoto automático pós-commit; recuperação requer diagnóstico e procedimento supervisionado, usando backup verificado se necessário.

O sucesso retorna batch ID, contagens criadas/reutilizadas e `zeroProtectedSideEffects:true`. Validar o lote e a agenda no app antes de declarar GO. Guardar o artefato e saída em local privado. Nunca usar arquivo de aprovação antigo para um delta.
