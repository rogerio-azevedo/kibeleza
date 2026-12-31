# Runbook Operacional — Importação 05A em Produção (`migrate:05a:prod`)

Este runbook descreve o **executor operacional separado** (`npm run migrate:05a:prod`, implementado em `modules/migration-05a/prod-runner.ts`) criado para executar a importação da Rodada 1 em produção com travas fail-closed, **sem enfraquecer** a CLI local `npm run migrate:05a` (que permanece bloqueada para qualquer banco fora de `localhost`/`127.0.0.1`).

## Garantias e travas fail-closed

1. **Default sem escrita**: executar `npm run migrate:05a:prod` sem `--execute-production-apply` nem `--execute-production-rollback` roda exclusivamente em transação `READ ONLY` (`preflight`).
2. **TLS verificado obrigatório**: recusa `--database-url` na linha de comando (exige `DATABASE_URL` no ambiente), recusa `localhost`/`127.0.0.1`, exige `sslmode=verify-full` e `rejectUnauthorized: true` com verificação do hostname (`servername`).
3. **Escopo e destino confirmados**: exige `--org`, `--location`, `--expected-org-id`, `--expected-location-id`, `--expected-db-host`, `--expected-db-name` (e opcional `--expected-neon-project-id`), recusando slugs demo.
4. **Zero bloqueios, zero updates/links não aprovados e zero mesclas silenciosas**: falha se houver qualquer linha `invalid_data`, `unimportable`, `conflict_requires_review`, `duplicate_in_batch`, `proposed_update`, `linkable_existing`, `staged_preview_only`, ID provisório, entrada não casada no manifesto de pendências ou fusão silenciosa de identidade.
5. **Revalidação TOCTOU dentro do lock**: no `--execute-production-apply`, o `manifestChecksum`, o `targetFingerprint`, o `previewChecksum` e todos os gates são revalidados **dentro da mesma transação com advisory lock do tenant**.
6. **Backup verificado obrigatório**: exige `--backup-ref` + `--backup-verified-at` (<= 24h) e suporta conferência criptográfica direta do dump local via `--backup-file` + `--backup-sha256`.
7. **Fast path bulk transacional automático para lote novo limpo (`bulk_clean_new`)**: quando 100% do lote é novo com IDs oficiais (zero updates, zero links, zero conflitos/inválidos, zero mesclas), executa inserts em chunks por tabela dentro da mesma transação com UUIDs pré-gerados e respeito rigoroso às FKs e ao limite de parâmetros do PostgreSQL (~43 round-trips para 1.365 registros vs ~5.500 no caminho linha-a-linha, reduzindo execução sobre WAN Neon para ~10s). Qualquer outro caso recai fail-closed no caminho `row_by_row`.
8. **Reexecução idempotente e rollback auditáveis**: reexecução do mesmo `manifestChecksum` retorna `alreadyApplied: true` (zero novas escritas) com auditoria; `--execute-production-rollback` remove apenas registros não utilizados criados pelo lote, preservando registros já em uso.
9. **Zero PII**: terminal, artefato de aprovação JSON e `audit_events` emitem exclusivamente contagens e hashes.

---

## Passo 1 — Preflight somente leitura no tenant real (Buddy)

> **Atenção:** garanta que `DATABASE_URL` no ambiente local esteja com `sslmode=verify-full` e endpoint direto (sem `-pooler`) ou o host exatamente igual a `--expected-db-host`. Nunca imprima `DATABASE_URL` no terminal.

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05a:prod -- \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --customers-active data/staging/clientes_ativos_saneado.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --professionals-active data/staging/profissionais_ativos_saneado.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --allow-incomplete-legacy-phone \
  --allow-separate-professional-contact \
  --pendings-manifest data/staging/pendencias_cadastro_rodada1.json \
  --output-approval data/reports/aprovacao_05a_producao.json \
  --output-report data/reports/preflight_05a_producao.json
```

Verifique no artefato gerado (`data/reports/aprovacao_05a_producao.json`, zero PII):
- `readyForProductionApply: true`
- `blockingReasons: []`
- `expectedOperations`: `customersToCreate: 1217`, `professionalsToCreate: 22`, `servicesToCreate: 126`, `pendingsToOpen: 103`
- Anote `target.targetFingerprint`, `manifestChecksum` e `previewChecksum`.

---

## Passo 2 — Backup verificável imediatamente antes da execução

Use `postgres:18-alpine` com `sslmode=verify-full&sslrootcert=system` (mantendo o arquivo fora do Git, `chmod 600`), confira com `pg_restore --list` e anote o `SHA-256` e o timestamp UTC (`backupVerifiedAt`).

---

## Passo 3 — Execução real (SOMENTE após validação humana do preflight e do backup)

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05a:prod -- \
  --execute-production-apply \
  --confirm-production-write \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --approval-file data/reports/aprovacao_05a_producao.json \
  --expected-target-fingerprint "<targetFingerprint_do_preflight>" \
  --expected-manifest-checksum "<manifestChecksum_do_preflight>" \
  --expected-preview-checksum "<previewChecksum_do_preflight>" \
  --backup-ref "<id_do_backup_verificado>" \
  --backup-verified-at "<timestamp_iso8601_utc>" \
  --backup-file "$HOME/.kibeleza-backups/<arquivo.dump>" \
  --backup-sha256 "<sha256_do_arquivo_dump>" \
  --customers-active data/staging/clientes_ativos_saneado.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --professionals-active data/staging/profissionais_ativos_saneado.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --allow-incomplete-legacy-phone \
  --allow-separate-professional-contact \
  --pendings-manifest data/staging/pendencias_cadastro_rodada1.json \
  --output-report data/reports/apply_05a_producao.json
```

---

## Passo 4 — Rollback cirúrgico auditável (se necessário)

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05a:prod -- \
  --execute-production-rollback \
  --confirm-production-rollback \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-target-fingerprint "<targetFingerprint_do_preflight>" \
  --batch-id "<batchId_retornado_no_apply>" \
  --reason "<motivo_detalhado_da_reversao>"
```
