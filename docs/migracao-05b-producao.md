# Runbook Operacional — Importação 05A-R2 & 05B em Produção (`migrate:05b:prod`)

Este runbook descreve o **executor operacional separado e fail-closed** (`npm run migrate:05b:prod`, implementado em `modules/migration-05b/prod-runner.ts` e `scripts/migrate-appbeleza-05b-prod.ts`) para aplicar em produção:

1. **Onda `r2` (05A Rodada 2 complementar):** reutiliza 100% das **52 pessoas inativas** (32 clientes + 20 profissionais) que já estão em produção via `05A`, e importa exclusivamente os **18 serviços removidos do histórico** (inativos), os **36 produtos oficiais** (ativos) + **1 produto removido do histórico** (inativo) e os **6 meios de pagamento base** (reutilizando eventuais meios operacionais já configurados).
2. **Onda `05b` (Histórico Integral de Comandas — 15 meses: `10-2025` a `12-2026`):** importa comandas fechadas e canceladas (`customer` e `professional_consumption` separados), itens, pagamentos, comissões (preservando o flag `Pago` original; `Pago=0` entra em `legacy_pending_reconciliation` com `due_cents = 0`) e o arquivo fiscal histórico isolado em `legacy_fiscal_documents`.

> **Separação de ferramentas:** a CLI local `npm run migrate:05b` continua travada em `localhost`/`127.0.0.1`. O executor de produção `npm run migrate:05b:prod` recusa `localhost` e impõe todas as travas fail-closed abaixo.

---

## Garantias e travas fail-closed

1. **Default somente leitura:** executar `npm run migrate:05b:prod` sem `--execute-production-apply` nem `--execute-production-rollback` roda em transação explícita `SET TRANSACTION READ ONLY` (`preflight` ou `--reconcile`).
2. **TLS verificado obrigatório:** proíbe `--database-url` na linha de comando (exige `DATABASE_URL` somente no ambiente), recusa `localhost`/`127.0.0.1`, exige `sslmode=verify-full` e `rejectUnauthorized: true` com verificação de `servername`.
3. **Alvo e migração `0018` confirmados:** exige `--org`, `--location`, `--expected-org-id`, `--expected-location-id`, `--expected-db-host`, `--expected-db-name` (e opcional `--expected-neon-project-id`), recusa slugs demo e verifica que a migração `0018` (`legacy_fiscal_documents`, `commands.command_kind`, `commands.is_legacy_import`, `commands.global_surcharge_cents`, `commission_entries.legacy_paid_flag`) já está aplicada no banco alvo.
4. **Regras de negócio imutáveis em produção (flags proibidas):**
   - `--include-open` **proibida**: as **38 comandas `Aberta`** permanecem fora do histórico (para saneamento/virada `05C`).
   - `--include-denied-fiscal` **proibida**: tentativas fiscais `Negada` permanecem fora de `legacy_fiscal_documents`.
   - Promoção de quitação de comissões (`--promote-commissions` / `--cutoff-date`) **não exposta**: comissões `Pago=0` entram estritamente como `legacy_pending_reconciliation` com `due_cents = 0` e `forecast_cents = 0` até validação formal da última folha paga.
   - `--expect-zero-new-people` na onda `r2`: falha imediatamente se alguma das 52 pessoas inativas ainda não estiver mapeada em produção (garantindo reuso 100% sem criar pessoas novas).
5. **Lock + Proteção TOCTOU:** no `--execute-production-apply`, a transação adquire `pg_advisory_xact_lock` do tenant e revalida `manifestChecksum`, `targetFingerprint`, pré-requisitos, contagens base e `previewChecksum` **dentro do lock** antes de gravar qualquer linha.
6. **Reconciliação pós-escrita dentro da transação (antes do COMMIT):** valida paridade exata de todas as contagens criadas e confirma **zero variação** em `fiscal_documents`, `fiscal_jobs`, `stock_movements`, `cash_sessions`, `ledger_entries`, `receivables`, `commission_payouts`, `invitations` e `SUM(commission_entries.due_cents)`. Qualquer desvio reverte a transação inteira.
7. **Backup verificável obrigatório:** exige `--backup-ref` (>= 8 caracteres), `--backup-verified-at` (ISO-8601 UTC, <= 24h) e confere o SHA-256 real do dump quando `--backup-file` + `--backup-sha256` são informados.
8. **Zero PII:** terminal, artefatos de aprovação, relatórios JSON e `audit_events` emitem apenas hashes e contagens agregadas.

---

## Pré-condições obrigatórias (antes do Passo 1)

- [ ] Branch `feat/05b-migracao-historico` revisada, integrada em `main` e **migração `0018`** aplicada no banco alvo com aceite explícito do Rogério.
- [ ] `05A` concluída em produção (base ativa + **52 pessoas inativas**: 32 clientes e 20 profissionais já mapeados em `legacy_entity_mappings`).
- [ ] `DATABASE_URL` no ambiente apontando para o **endpoint direto Neon** (sem `-pooler`) com `sslmode=verify-full`. Nunca imprimir `DATABASE_URL`.

---

## Referência agregada do ensaio validado (PG local descartável)

Relatório arquivado em `data/reports/ensaio_05b_20261231_053005/` (zero PII):

| Bloco | Contagem esperada | Observação |
|---|---:|---|
| **R2 — Pessoas inativas (reuso)** | `32` clientes + `20` profissionais | `0` pessoas novas em produção (`--expect-zero-new-people`) |
| **R2 — Serviços removidos** | `18` | Criados `inactive`, `bookable = false` |
| **R2 — Produtos** | `36` ativos + `1` inativo | ZERO `stock_movements` |
| **R2 — Meios de pagamento base** | até `6` | Reutiliza meios operacionais já configurados na unidade |
| **05B — Comandas importadas** | `6.251` | `5.603` clientes + `648` consumo profissionais; **`38` abertas excluídas** |
| **05B — Itens de comanda** | `9.987` | `9.899` serviços + `88` produtos |
| **05B — Pagamentos** | `4.882` | `4.337` analítico (`52` cross-month, `102` split) + `545` cabeçalho; `0` órfãos |
| **05B — Comissões** | `8.597` (+ `4` em staging) | `5.566` `settled` (`Pago=1`) + `3.031` `legacy_pending_reconciliation` (`Pago=0`, **`due_cents = 0`**); `4` linhas de 2 comandas `Itens: null` preservadas em `legacy_staging_records` |
| **05B — Fiscal legado isolado** | `1.099` | Somente em `legacy_fiscal_documents` (`1.074` autorizadas, `11` canceladas, `9` cancel. negado, `5` pendentes; `1.289` negadas ignoradas) |
| **Efeitos colaterais operacionais** | **`0`** | `fiscal_documents = 0`, `fiscal_jobs = 0`, `stock_movements = 0`, `cash_sessions = 0`, `ledger_entries = 0`, `receivables = 0`, `commission_payouts = 0`, `invitations = 0`, `SUM(due_cents) = 0` |

---

## Passo 1 — Preflight somente leitura da Onda `r2`

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05b:prod -- \
  --wave r2 \
  --expect-zero-new-people \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --customers-removed data/staging/rodada2_inativos_revisados/customers_removed.json \
  --professionals-removed data/staging/rodada2_inativos_revisados/professionals_removed.json \
  --products-catalog data/raw/produtos_catalogo_ids_2026-12-31.json \
  --products-stock "data/raw/AppBeleza  Estoque.xlsx" \
  --comandas-dir data/Comandas \
  --output-approval data/reports/aprovacao_05b_r2_producao.json \
  --output-report data/reports/preflight_05b_r2_producao.json
```

Conferir em `data/reports/aprovacao_05b_r2_producao.json` (zero PII):
- `readyForProductionApply: true` e `blockingReasons: []`
- `expectedOperationsR2.customersRemovedToCreate: 0` (`customersRemovedToReuse: 32`)
- `expectedOperationsR2.professionalsRemovedToCreate: 0` (`professionalsRemovedToReuse: 20`)
- `expectedOperationsR2.servicesRemovedToCreate: 18`, `productsOfficialToCreate: 36`, `productsRemovedToCreate: 1`
- Anotar `target.targetFingerprint`, `manifestChecksum` e `previewChecksum`.

---

## Passo 2 — Backup verificável pré-execução

Gerar dump fora do repositório (`chmod 600`), validar com `pg_restore --list`, calcular `shasum -a 256` e registrar o timestamp UTC (`--backup-verified-at`).

---

## Passo 3 — Aplicação real da Onda `r2` (somente após aceite explícito do Rogério)

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05b:prod -- \
  --wave r2 \
  --execute-production-apply \
  --confirm-production-write \
  --expect-zero-new-people \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --approval-file data/reports/aprovacao_05b_r2_producao.json \
  --expected-target-fingerprint "<targetFingerprint_r2>" \
  --expected-manifest-checksum "<manifestChecksum_r2>" \
  --expected-preview-checksum "<previewChecksum_r2>" \
  --backup-ref "<id_do_backup_verificado>" \
  --backup-verified-at "<timestamp_iso8601_utc>" \
  --backup-file "$HOME/.kibeleza-backups/<arquivo.dump>" \
  --backup-sha256 "<sha256_do_arquivo_dump>" \
  --customers-removed data/staging/rodada2_inativos_revisados/customers_removed.json \
  --professionals-removed data/staging/rodada2_inativos_revisados/professionals_removed.json \
  --products-catalog data/raw/produtos_catalogo_ids_2026-12-31.json \
  --products-stock "data/raw/AppBeleza  Estoque.xlsx" \
  --comandas-dir data/Comandas \
  --output-report data/reports/apply_05b_r2_producao.json
```

---

## Passo 4 — Preflight somente leitura da Onda `05b` (após R2 aplicada)

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05b:prod -- \
  --wave 05b \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --comandas-dir data/Comandas \
  --output-approval data/reports/aprovacao_05b_historico_producao.json \
  --output-report data/reports/preflight_05b_historico_producao.json
```

Conferir em `data/reports/aprovacao_05b_historico_producao.json` (zero PII):
- `readyForProductionApply: true` e `blockingReasons: []`
- `missingPrerequisites` todo zerado (`0` em todos os campos, `missingPaymentMethodKeys: []`)
- `commandsToCreate: 6251`, `commandsExcludedOpen: 38`, `commandItemsToCreate: 9987`, `commandPaymentsToCreate: 4882`, `commissionEntriesSettledToCreate: 5566`, `commissionEntriesPendingReconciliationToCreate: 3031`, `commissionEntriesStagedUnmatched: 4`, `legacyFiscalDocumentsToCreate: 1099`, `commissionsDueCentsExpected: 0`
- Anotar `target.targetFingerprint`, `manifestChecksum` e `previewChecksum`.

---

## Passo 5 — Aplicação real da Onda `05b`

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05b:prod -- \
  --wave 05b \
  --execute-production-apply \
  --confirm-production-write \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --approval-file data/reports/aprovacao_05b_historico_producao.json \
  --expected-target-fingerprint "<targetFingerprint_05b>" \
  --expected-manifest-checksum "<manifestChecksum_05b>" \
  --expected-preview-checksum "<previewChecksum_05b>" \
  --backup-ref "<id_do_backup_verificado>" \
  --backup-verified-at "<timestamp_iso8601_utc>" \
  --backup-file "$HOME/.kibeleza-backups/<arquivo.dump>" \
  --backup-sha256 "<sha256_do_arquivo_dump>" \
  --comandas-dir data/Comandas \
  --output-report data/reports/apply_05b_historico_producao.json
```

---

## Passo 6 — Reconciliação pós-execução (somente leitura)

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05b:prod -- \
  --reconcile \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --batch-id "<batchId_05b_retornado_no_passo_5>" \
  --approval-file data/reports/aprovacao_05b_historico_producao.json \
  --output-report data/reports/reconcile_05b_producao.json
```

Critério de sucesso: `exitCode === 0`, `reconcile.ok === true`, `anomalies: []`, `verifiedBatchMatch: true`, todos os invariantes de efeitos colaterais zerados e `commandCounterConsistent: true`.

---

## Passo 7 — Rollback cirúrgico auditável (somente em caso de contingência)

Reverta sempre na ordem inversa (`05b` primeiro; depois `r2`, se necessário). O rollback remove apenas registros com `created_target_in_batch = true` não utilizados por operações pós-virada, preservando integralmente as 52 pessoas inativas da `05A`, comandas nativas novas e outros tenants.

```bash
DATABASE_URL="<endpoint_direto_neon_com_sslmode_verify_full>" \
npm run migrate:05b:prod -- \
  --execute-production-rollback \
  --confirm-production-rollback \
  --org salao-escovato \
  --location matriz \
  --expected-org-id 7917bb36-430a-4e1b-a622-0feffb8fdbc4 \
  --expected-location-id 3dd6b3b9-4c16-450f-b26d-1fa4b01db3ca \
  --expected-db-host ep-quiet-hat-blid7z5p.c-17.us-east-1.aws.neon.tech \
  --expected-db-name neondb \
  --expected-neon-project-id lively-glade-83568084 \
  --expected-target-fingerprint "<targetFingerprint>" \
  --batch-id "<batchId_a_reverter>" \
  --reason "<motivo_detalhado_min_10_caracteres>" \
  --output-report data/reports/rollback_05b_producao.json
```
