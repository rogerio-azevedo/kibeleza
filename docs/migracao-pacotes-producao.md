# Saldos de pacotes — executor de produção (somente abertura, sem receita)

O executor local `migrate:packages` continua restrito ao PostgreSQL local. O comando de produção separado, `migrate:packages:prod`, nunca consulta `.env`; a conexão deve ser colocada explicitamente no ambiente **PACKAGE_IMPORT_PRODUCTION_DATABASE_URL** por quem está autorizado. Não há publicação de aplicativo, migração DDL nem emissão fiscal nesse comando.

## Gates
- Migration aditiva 0020 previamente aplicada ao alvo autorizado, hash do SQL comprovado no journal Drizzle. O executor não aplica DDL.
- Endpoint direto Neon (sem pooler), hostname exato, banco, projeto Neon e UUIDs de organização/unidade conferidos. O fingerprint também vincula a branch Neon quando disponível e a migration. Conexão PostgreSQL TLS `sslmode=verify-full`, CA e hostname verificados pelo socket real do cliente pinado; nenhuma opção da URL pode sobrescrever host ou SSL. A sessão real confirma banco/projeto no servidor.
- Preflight com transação PostgreSQL **READ ONLY**, snapshot repeatable read, sem staging ou escrita. Retorna apenas totais e hashes, nenhum nome, contato, valor individual, caminho ou credencial. Mapeamentos oficiais de clientes/pacotes são conferidos; qualquer divergência bloqueia.
- Apply exige autorização fora do software, três checksums do preflight, arquivo de aprovação íntegro/recente (24h), confirmação explícita de escrita e backup recente, privado, SHA-256 correspondente e legível por `pg_restore --list`. O operador precisa confirmar que o dump realmente veio do endpoint/branch alvo; um dump não certifica hostname por si só. O backup deve conter schema/dados das tabelas 0020 e clientes/mapeamentos.
- Apply em transação serializable, advisory lock por organização e locks de tabelas operacionais/de migração. Esta carga curta precisa de janela sem operações concorrentes. Lock timeout 5s; timeout SQL 90s; se houver bloqueio ou deriva desde o preflight, aborta, sem commit parcial. O pré-requisito existe para proteger o corte operacional.
- Reconciliação antes do COMMIT: todos os registros e campos fonte normalizados, IDs oficiais, catálogo, unidade, cliente, sessões, crédito, validade, lote, contagens e hash dos dados operacionais protegidos (detecta inclusive UPDATE sem mudança de contagem). Zero nova comanda, pagamento, comissão, estoque, caixa, recebível, título, documento fiscal ou convite. Nenhum consumo/resgate. Auditoria do lote mantém os três hashes e a evidência de backup (sem caminho, segredo ou PII); reaplicação do manifesto reconcilia o lote em vez de duplicar.
- A migração de abertura **não habilita** venda nem resgate. Serviços elegíveis/composição não coletados, portanto preserva referência histórica e validade anômala, sem inventar regra. A gestão precisa validar manualmente até a próxima implementação, conforme [plano 05C de pacotes](plans/05c-saldos-pacotes-legado.md).

## Passo 1 — preflight somente leitura
Em shell privado, sem ecoar conexão ou credenciais. Substitua valores de exemplo pelo alvo formalmente aprovado; não copie URLs/IDs de outra empresa:

```bash
npm run migrate:packages:prod -- \
  --org <slug> --location <slug> \
  --expected-org-id <uuid> --expected-location-id <uuid> \
  --expected-db-host <endpoint-direto-neon> \
  --expected-db-name <banco> --expected-neon-project-id <projeto> \
  --packages <arquivo-pacotes> --combos <arquivo-combos> \
  --sales <arquivo-vendas> \
  --output-approval <caminho-privado-novo.json>
```

O relatório aprovado deverá indicar `status: previewed` (ou `already_applied` apenas se as linhas reconciliadas já estiverem presentes), 8 pacotes, 4 combos, 11 vendas, 109 sessões contratadas, 92 usadas e 17 restantes, crédito 125600 centavos, zero crédito ausente e uma validade em revisão, conforme a coleta do proprietário. O operador confere e guarda `targetFingerprint`, `manifestChecksum`, `previewChecksum`. Se diferente do offline, não aplicar.

## Passo 2 — backup verificável
Depois de confirmar que 0020 está aplicada, gerar dump **do alvo aprovado** em formato custom (`pg_dump -Fc`), fora do Git, com permissão 0600. Verificar leitura do catálogo com `pg_restore --list`, conferir escopo/branch e SHA-256. Manter a data ISO UTC e referência do backup. O executor revê arquivo, digest, listagem e permissões, não restaura nem imprime conteúdo. A listagem deve conter `legacy_package_catalog`, `legacy_package_balances`, `customer_profiles` e `legacy_entity_mappings`. O dump deve ser da última janela de 24h.

## Passo 3 — aplicar somente após aprovação expressa
Usar os **mesmos** parâmetros do Passo 1, exceto `--output-approval`, e acrescentar:

```bash
--execute-production-apply --confirm-production-write \
--approval-file <arquivo-aprovacao.json> \
--expected-target-fingerprint <hash-alvo> \
--expected-manifest-checksum <hash-fonte> \
--expected-preview-checksum <hash-previa> \
--backup-ref <id-backup-verificado> \
--backup-verified-at <ISO-UTC> \
--backup-file <arquivo.dump-privado> \
--backup-sha256 <sha256-real>
```

Se qualquer erro, retornar ao preflight; não apagar lote ou ajustar o SQL de forma improvisada. Sempre conferir `status: applied` ou `already_applied`, `zeroOperationalChanges: true`, total e agregados. Reexecutar preflight após o commit, comparar e conferir as fichas dos clientes. Não considerar 04/01 pronto só por ter saldos consultáveis.

## Rollback
O executor de produção **não oferece rollback destrutivo remoto**: se necessário, preparar reversão específica usando o lote já aprovado, confirmar ausência de consumo/deltas e obter autorização separada. O rollback de dados do CLI local permanece disponível para ensaio. O DDL down 0020 só aceita tabelas vazias, sem mapeamentos vinculados, e a própria 0020 como última migração aplicada; rever explicitamente a operação antes de usar em produção.

## Evidências sintéticas
Testes em PostgreSQL descartável: alvo divergente, TLS/URL insegura, preflight read-only, hashes/backup expirado, deriva de UPDATE, repetição idempotente, corrupção de saldo e trigger sintético de efeito operacional induzido. Este último causa rollback atômico demonstrável, sem deixar catálogo/saldos nem alterar as linhas protegidas. Teste de pg_dump custom real, hash, modo de arquivo e arquivo inválido; cadeia integral 0020→0000→0020. Sem acesso à produção ou dados de clientes reais.
