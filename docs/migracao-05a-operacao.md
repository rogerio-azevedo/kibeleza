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

### 0) Rodada 1 focada — preservação dos 1.365 IDs ativos com pendências auditáveis (decisão autorizada)

Por padrão, a CLI opera em **modo estrito**: bloqueia clientes sem celular válido e bloqueia profissionais cujo telefone/e-mail coincida com um cliente. Para o ensaio completo dos 1.365 IDs ativos (1.217 clientes ativos, 22 profissionais ativos e 126 serviços) preservando **todos os IDs sem mesclar pessoas e sem fabricar CPF/telefone**, utilize as flags opt-in explícitas + manifesto local de pendências:

- `--allow-incomplete-legacy-phone`: permite importar cliente legado sem celular válido com `phone_raw = null`, `phone_e164 = null`, `contact_status = 'pending_phone'` e pendência automática `missing_valid_phone`. Novos cadastros na UI/API continuam exigindo celular válido, e contatos automáticos (WhatsApp/SMS/sugestões do painel) ficam bloqueados até a correção.
- `--allow-separate-professional-contact`: permite importar profissional ativo cujo contato já exista em um cliente como **identidade separada** (`persons` + `staff_members` + `professional_profiles` + mapeamento legado próprio), sem mesclar pessoas, sem criar login/convite e sem conceder papéis, abrindo automaticamente a pendência `shared_contact_separate_identity`.
- `--pendings-manifest <caminho.json>`: anexa pendências explícitas e auditáveis por `(dataset, legacyId, reasonCode, description)` (ex.: pares de CPF duplicado limpos em ambos os registros ou campos opcionais saneados), exibidas na UI com a etiqueta laranja **Corrigir cadastro** sem alterar o nome real.

#### Formato do arquivo `--pendings-manifest` (JSON local em `data/staging/`, nunca versionado)

```json
{
  "version": "1",
  "sourceSystem": "appbeleza",
  "entries": [
    {
      "dataset": "customers_active",
      "legacyId": "1042",
      "reasonCode": "duplicate_cpf_cleared",
      "description": "CPF duplicado removido em ambos os registros na preparação para conferência na recepção."
    },
    {
      "dataset": "customers_active",
      "legacyId": "1088",
      "reasonCode": "invalid_email_cleared",
      "description": "E-mail inválido limpo antes da importação; confirmar com a cliente."
    },
    {
      "dataset": "professionals_active",
      "legacyId": "509",
      "reasonCode": "legacy_manager_review",
      "description": "Marcador de Gestor no AppBeleza preservado apenas como nota; avaliar convite em Acessos."
    }
  ]
}
```

Valores aceitos:
- `dataset`: `"customers_active"` | `"customers_removed"` | `"professionals_active"` | `"professionals_removed"`
- `reasonCode`:
  - `"missing_valid_phone"` (também gerada automaticamente com `--allow-incomplete-legacy-phone`; só resolve ao salvar celular válido)
  - `"duplicate_cpf_cleared"` (auto-resolvida ao salvar CPF válido ou via justificativa auditada)
  - `"invalid_cpf_cleared"`
  - `"invalid_email_cleared"`
  - `"invalid_birth_date_cleared"`
  - `"invalid_secondary_phone_cleared"`
  - `"invalid_address_cleared"`
  - `"shared_contact_separate_identity"` (também gerada automaticamente com `--allow-separate-professional-contact`)
  - `"duplicate_tuple_distinct_id"`
  - `"legacy_manager_review"`
  - `"other_legacy_review"`

#### Dry-run offline dos 1.365 IDs ativos (saída exclusivamente agregada, zero PII)

```bash
npm run migrate:05a -- \
  --offline \
  --org escovato \
  --location matriz \
  --customers-active data/staging/clientes_ativos_saneado.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --professionals-active data/staging/profissionais_ativos_saneado.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --allow-incomplete-legacy-phone \
  --allow-separate-professional-contact \
  --pendings-manifest data/staging/pendencias_cadastro_rodada1.json \
  --export-review-dir data/reports/revisao_05a \
  --output-report data/reports/dry_run_05a_rodada1_1365_agregado.json
```

> Removidos, pacotes, combos e vendas de pacotes permanecem segurados (Rodada 2). Os 126 serviços seguem com `bookable = false` e sem ativação de comissões.

#### Ensaio com gravação e reversão em PostgreSQL local descartável (1.365 IDs)

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:<porta>/<db_descartavel>" \
npm run migrate:05a -- \
  --org escovato-ensaio \
  --location matriz \
  --customers-active data/staging/clientes_ativos_saneado.xlsx \
  --customers-active-ids data/staging/clientes_ativos_ids_completo_2026-12-30.json \
  --professionals-active data/staging/profissionais_ativos_saneado.xlsx \
  --professionals-active-ids data/staging/profissionais_ativos_ids_2026-12-30.json \
  --services data/raw/servicos_2026-12-30_2254.xlsx \
  --services-ids data/staging/servicos_ids_2026-12-30.json \
  --allow-incomplete-legacy-phone \
  --allow-separate-professional-contact \
  --pendings-manifest data/staging/pendencias_cadastro_rodada1.json \
  --apply \
  --confirm-local-write \
  --output-report data/reports/apply_05a_ensaio_1365_agregado.json
```

> Reexecutar exatamente o mesmo comando acima é 100% idempotente (`alreadyApplied: true`, sem duplicar pessoas nem pendências). O `--rollback <batchId> --confirm-local-write` desfaz de forma cirúrgica os registros e pendências criados pelo lote.

### 0b) Dry-run estrito (padrão sem opt-in) + exportação de planilhas de decisão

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

1. Aplicar migrations (`0000`–`0017`) em um banco local descartável isolado.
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

As migrations versionadas são puramente aditivas e possuem scripts de reversão revisados:
- `drizzle/0016_migracao_dados_base_05a.sql` -> `drizzle/rollback/0016_migracao_dados_base_05a_down.sql`
- `drizzle/0017_pendencias_cadastro_legado_05a.sql` -> `drizzle/rollback/0017_pendencias_cadastro_legado_05a_down.sql` (reverte a tabela `person_registration_pendings`, `persons.contact_status` e restaura `NOT NULL` em `phone_raw`/`phone_e164` após saneamento de eventuais cadastros pendentes).
