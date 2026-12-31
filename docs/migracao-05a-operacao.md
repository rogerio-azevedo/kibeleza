# Operação da Migração 05A — Dados Base (AppBeleza -> Ki Beleza)

Este guia documenta o uso local e seguro da CLI `migrate:05a` (Plano 05A, etapas 05A.1–05A.5) com **dry-run padrão sem escrita** e **saída exclusivamente agregada (zero PII)**.

## Regras de segurança obrigatórias

1. **Nunca versionar ou empacotar `data/`**: protegido em `.gitignore`, `.vercelignore`, `next.config.ts` (`outputFileTracingExcludes`), `eslint.config.mjs` e `tsconfig.json`.
2. **Dry-run é o modo padrão**: nenhum comando grava em banco sem `--apply --confirm-local-write` ou `--stage --confirm-local-write`.
3. **Banco remoto/produção bloqueado nesta etapa**: a CLI exige `DATABASE_URL` estritamente local (`localhost` / `127.0.0.1`) quando não está em `--offline`, recusando qualquer URL remota/Neon.
4. **Demo local preservado**: as organizações `escovato-demo` e `atelie-brisa-demo` são bloqueadas para escrita por padrão.
5. **Seleção explícita de tenant obrigatória**: sempre informar `--org <slug>` e `--location <slug>`.
6. **Zero efeitos colaterais operacionais**:
   - Clientes e profissionais importados não recebem login, senha, convite, membership nem papel (`Gestor` é preservado apenas como metadado legado para revisão).
   - Profissionais entram com `acceptsBookings = false`, sem grade semanal e sem vínculos `professional_services`.
   - Serviços entram com `categoryId = null`, `bookable = false`, `suggestedReturnDays = null`, sem apuração retroativa de comissão e sem ativação automática de regra `100%` ou comissão vazia.
   - Pacotes, combos e vendas de pacotes entram **somente em prévia/staging** (sem inventar composição e sem criar receita, pagamento, recebível ou crédito automático).

## Comandos de dry-run offline para execução local (saída agregada, zero PII)

### 0) Rodada 1 focada (decisão de 31/12): somente Clientes Ativos, Profissionais Ativos e Serviços + planilhas locais de pendências para decisão

```bash
npm run migrate:05a -- \
  --offline \
  --org escovato \
  --location matriz \
  --customers-active data/raw/clientes_ativos_2026-12-30_2253.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --professionals-active data/raw/profissionais_ativos_2026-12-30_2253.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --export-review-dir data/reports/revisao_05a \
  --output-report data/reports/dry_run_05a_rodada1_agregado.json
```

> Os arquivos CSV separados (`clientes_decisao_pendente.csv`, `profissionais_revisao.csv` e `servicos_comissao_revisao.csv`) são salvos **exclusivamente** em `data/reports/revisao_05a/` (pasta privada ignorada pelo Git e empacotamento), prontos para abrir no Excel sem exibir nenhum dado pessoal no terminal. Removidos, pacotes, combos e vendas de pacotes ficam segurados para a Rodada 2 (e também podem ser retidos explicitamente com `--hold-removed`).

### 1) Dry-run offline completo (planilhas `data/raw/` + IDs conciliados `data/staging/` + prévia de pacotes/combos/vendas)

```bash
npm run migrate:05a -- \
  --offline \
  --org escovato \
  --location matriz \
  --customers-active data/raw/clientes_ativos_2026-12-30_2253.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --customers-removed data/raw/clientes_removidos_2026-12-30_2253.xlsx \
  --customers-removed-ids data/staging/clientes_removidos_ids_2026-12-30.json \
  --professionals-active data/raw/profissionais_ativos_2026-12-30_2253.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --professionals-removed data/raw/profissionais_removidos_2026-12-30_2253.xlsx \
  --professionals-removed-ids data/staging/profissionais_removidos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --packages-catalog data/staging/pacotes_catalogo_ids_2026-12-30.json \
  --combos-catalog data/staging/combos_catalogo_ids_2026-12-30.json \
  --package-sales data/staging/vendas_pacotes_2026-12-30.json
```

### 2) Dry-run offline salvando relatório JSON agregado (zero PII)

```bash
npm run migrate:05a -- \
  --offline \
  --json \
  --org escovato \
  --location matriz \
  --customers-active data/raw/clientes_ativos_2026-12-30_2253.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --customers-removed data/raw/clientes_removidos_2026-12-30_2253.xlsx \
  --customers-removed-ids data/staging/clientes_removidos_ids_2026-12-30.json \
  --professionals-active data/raw/profissionais_ativos_2026-12-30_2253.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --professionals-removed data/raw/profissionais_removidos_2026-12-30_2253.xlsx \
  --professionals-removed-ids data/staging/profissionais_removidos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --packages-catalog data/staging/pacotes_catalogo_ids_2026-12-30.json \
  --combos-catalog data/staging/combos_catalogo_ids_2026-12-30.json \
  --package-sales data/staging/vendas_pacotes_2026-12-30.json \
  --output-report data/reports/dry_run_05a_agregado_2026-12-30.json
```

### 3) Ensaio em PostgreSQL local descartável (somente após aprovação)

1. Aplicar migrations (`0000`–`0016`) em um banco local descartável isolado.
2. Provisionar o tenant/unidade de ensaio (sem tocar em `escovato-demo` nem em produção).
3. Executar dry-run contra o banco local (sem `--offline` e sem `--apply`) para validar conflitos.
4. Somente após revisão, executar `--apply --confirm-local-write` e, se necessário, testar reversão com:

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:<porta>/<db_descartavel>" \
npm run migrate:05a -- \
  --org escovato-ensaio \
  --location matriz \
  --rollback <batchId> \
  --reason "Teste de reversao em ambiente descartavel" \
  --confirm-local-write
```

## Rollback de schema (DDL)

A migration versionada `drizzle/0016_migracao_dados_base_05a.sql` é puramente aditiva (não altera tabelas de 0000–0015) e possui script de reversão revisado em `drizzle/rollback/0016_migracao_dados_base_05a_down.sql`.
