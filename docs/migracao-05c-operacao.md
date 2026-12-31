# Operação Local da Virada 05C — Escovato (AppBeleza -> Ki Beleza)

Este manual documenta a execução local e segura da CLI `migrate:05c` para preflight, ensaio em PostgreSQL descartável, homologação visual da agenda de 31/12/2026 pela recepção e reversão cirúrgica.

## Regras obrigatórias de segurança

1. **Banco remoto/produção estritamente bloqueado**: a CLI `migrate:05c` recusa qualquer `DATABASE_URL` fora de `localhost` / `127.0.0.1` / `::1` via `assertIsolatedLocalDatabase`.
2. **Dry-run é o modo padrão**: nenhuma escrita ocorre sem `--mode apply --confirm-local-write` (ou `--mode rollback --confirm-local-write`).
3. **Saída 100% agregada (ZERO PII)**: terminal, logs, auditoria e relatórios `--output-report` jamais imprimem nomes de clientes/profissionais, telefones, CPFs, e-mails ou texto livre de observações.
4. **Arquivos privados fora do Git**: `data/` permanece estritamente local e ignorado por `.gitignore`, `.vercelignore`, `next.config.ts`, `eslint.config.mjs` e `tsconfig.json`.
5. **Zero efeitos colaterais operacionais ou financeiros**:
   - Jornadas e habilitações **nunca** ativam `professional_profiles.accepts_bookings` (admin, recepção e contabilidade permanecem fora da agenda agendável), **nunca** ativam `services.bookable` (serviços internos preservados) e **nunca** criam usuários, convites ou papéis.
   - Os 5 tipos de pagamento oficiais entram sem inventar taxas (`defaultFeeBps = 0`), prazos (`defaultSettlementDays = 0`), bandeiras (`allowedBrands = []`) ou regras de parcelamento; o 6º tipo histórico inferido pela 05B (`Outros`) permanece excluído do checkout vivo.
   - Comissões base (lidas do metadado 05A ou arquivo opcional) e o override explícito de 60% entram exclusivamente como **propostas inativas** (`status = 'inactive'`); comissões de **100%** e **em branco** ficam retidas em `legacy_staging_records` (branco jamais vira 0%). Nenhuma comissão passada (`commission_entries`) é recalculada.
   - Agendamentos e bloqueios de 31/12 preservam a **hora de parede em `America/Cuiaba`** mesmo quando a fonte traz offset `-03:00` (sem deslocar 1 hora).
   - Agendamentos com referência de comanda/item/pacote no AppBeleza preservam essa referência sem criar comandas, cobranças, pagamentos, lançamentos de caixa/razão, baixas de estoque, documentos/jobs fiscais ou envios a clientes, e ficam protegidos contra duplicação de faturamento na abertura manual de comandas.
   - A validação de **novas reservas** na agenda operacional (`createAppointment` / `rescheduleAppointment`) permanece integralmente rígida (não é afrouxada).

---

## Contratos dos 5 arquivos privados em `data/staging/`

A CLI aceita os formatos coletados pela UI autorizada (envelopes diretos em array ou objetos com chaves semânticas em português/inglês, incluindo formato FullCalendar com `extendedProps` e `recursos`/`resources`), redigindo automaticamente colunas proibidas (`senha`, `token`, `cookie`, `session`, `dt_rowid`, `foto`, etc.) e higienizando eventuais tags HTML:

| Arquivo privado (`data/staging/`) | Flag CLI | Papel na 05C |
|---|---|---|
| `tipos_pagamento_2026-12-31.json` | `--payment-types` | 5 tipos oficiais (Crédito, Débito, Desconto de Comissão, Dinheiro, PIX), sem taxas/prazos/bandeiras inventadas |
| `jornadas_profissionais_2026-12-31.json` | `--schedules` | 22 profissionais (17 com 96 jornadas semanais, 5 vazios), suportando turnos/almoço e dias da semana por nome ou código |
| `habilitacoes_profissionais_2026-12-31.json` | `--habilitacoes` | 597 vínculos profissional × serviço mapeados por IDs oficiais + único override explícito 60% (demais em branco) |
| `agenda_2026-12-31_operacional.json` | `--agenda` | 37 registros únicos (31 agendamentos + 6 bloqueios), preservando hora de parede `America/Cuiaba`, observações, status/confirmado, exceções/overlaps e vínculo comanda/item/pacote |
| `agenda_2026-12-31_preflight_05c.json` | `--preflight-ref` | Referência de preflight offline para checagem automática de paridade (11 métricas agregadas) |

---

## Passo 1 — Preflight offline real (zero escrita, sem banco)

Para Buddy validar os 5 arquivos privados em `data/staging/` e conferir paridade com `agenda_2026-12-31_preflight_05c.json`:

```bash
npm run migrate:05c -- \
  --mode dry-run \
  --offline \
  --org escovato \
  --location matriz \
  --timezone America/Cuiaba \
  --proposal-effective-from 2027-01-04 \
  --payment-types data/staging/tipos_pagamento_2026-12-31.json \
  --schedules data/staging/jornadas_profissionais_2026-12-31.json \
  --habilitacoes data/staging/habilitacoes_profissionais_2026-12-31.json \
  --agenda data/staging/agenda_2026-12-31_operacional.json \
  --preflight-ref data/staging/agenda_2026-12-31_preflight_05c.json \
  --output-report data/reports/preflight_05c_offline_agregado.json
```

Conferir no JSON agregado:
- `previewSummary.blockingErrors` vazio (`[]`)
- `previewSummary.paymentTypes.officialCount === 5` e `excludedHistoricalOtherCount === 0`
- `previewSummary.schedules`: `totalProfessionalsInFile === 22`, `professionalsWithSchedulesCount === 17`, `professionalsEmptyCount === 5`, `totalScheduleEntries === 96`
- `previewSummary.habilitacoes`: `totalLinks === 597`, `explicitCommissionOverridesCount === 1`, `blankCommissionOverridesCount === 596`
- `previewSummary.agenda`: `totalUniqueRecords === 37`, `appointmentsCount === 31`, `blocksCount === 6`, `appointmentsOutsideWeeklyScheduleCount === 3`, `overlappingPairsCount === 3`, `overlappingRecordsCount === 5`, `unprovenServiceLinkCount === 0`, `wallClockOffsetAdjustedCount === 37`
- `previewSummary.preflightReferenceComparison.matchesAllExpected === true`

---

## Passo 2 — Dry-run conectado em PostgreSQL local descartável

Pré-requisito: PostgreSQL local isolado (ex.: `kibeleza_ensaio_05c` em `127.0.0.1:55499`) já migrado até `0019_virada_operacional_05c.sql` e com a base `05A` (e opcionalmente `05B`) aplicada para a organização de ensaio (ex.: `escovato-ensaio` / `matriz`).

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:55499/kibeleza_ensaio_05c" \
npm run db:migrate

DATABASE_URL="postgresql://postgres@127.0.0.1:55499/kibeleza_ensaio_05c" \
npm run migrate:05c -- \
  --mode dry-run \
  --org escovato-ensaio \
  --location matriz \
  --payment-types data/staging/tipos_pagamento_2026-12-31.json \
  --schedules data/staging/jornadas_profissionais_2026-12-31.json \
  --habilitacoes data/staging/habilitacoes_profissionais_2026-12-31.json \
  --agenda data/staging/agenda_2026-12-31_operacional.json \
  --preflight-ref data/staging/agenda_2026-12-31_preflight_05c.json \
  --output-report data/reports/dry_run_05c_db_agregado.json
```

Verifique:
- `missingCustomerIdsCount === 0`, `missingProfessionalIdsCount === 0`, `missingServiceIdsCount === 0`
- `commissionProposals`: `base100PercentHeldForReviewCount === 4`, `baseBlankUnconfiguredCount === 3`, `overrideProposalsInactiveCount === 1`, `activeCommissionRulesCreated === 0`, `pastCommissionsRecalculated === 0`
- `dbStateHints.recommendDeriveLocationHoursIfEmpty`: se `true`, inclua `--derive-location-hours-if-empty` no `apply` para derivar o horário comercial da unidade a partir da união das jornadas (somente quando vazio) e permitir visualização fiel dos turnos na agenda descartável.

---

## Passo 3 — Apply transacional e idempotente em banco descartável

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:55499/kibeleza_ensaio_05c" \
npm run migrate:05c -- \
  --mode apply \
  --confirm-local-write \
  --derive-location-hours-if-empty \
  --org escovato-ensaio \
  --location matriz \
  --payment-types data/staging/tipos_pagamento_2026-12-31.json \
  --schedules data/staging/jornadas_profissionais_2026-12-31.json \
  --habilitacoes data/staging/habilitacoes_profissionais_2026-12-31.json \
  --agenda data/staging/agenda_2026-12-31_operacional.json \
  --preflight-ref data/staging/agenda_2026-12-31_preflight_05c.json \
  --output-report data/reports/apply_05c_ensaio_agregado.json
```

> **Idempotência**: reexecutar exatamente o comando acima retorna `deduplicated: true` e `wroteToDatabase: false`, sem duplicar agendamentos, bloqueios, jornadas, habilitações, propostas de comissão ou meios de pagamento.

---

## Passo 4 — Homologação visual da agenda 31/12/2026 pela recepção

Suba o servidor local apontando **exclusivamente** para o banco descartável:

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:55499/kibeleza_ensaio_05c" \
BETTER_AUTH_SECRET="segredo-local-descartavel-minimo-32-caracteres" \
BETTER_AUTH_URL="http://127.0.0.1:3059" \
AUTH_EMAIL_DELIVERY="disabled" \
npx next start -H 127.0.0.1 -p 3059
```

Acesse `/app/o/escovato-ensaio/u/matriz/agenda?data=2026-12-31` com uma conta de teste da recepção/gestão e valide:
1. Apenas os 9 profissionais com agendamentos/bloqueios em 31/12 aparecem em colunas somente leitura (`Agenda inativa`), sem exibir admin/recepção/contabilidade.
2. Horários de parede em `America/Cuiaba` coincidem exatamente com a tela do AppBeleza (nenhum deslocamento de 1 hora).
3. Os 6 bloqueios aparecem nas faixas corretas; os 3 pares sobrepostos (5 registros) aparecem lado a lado; os 3 agendamentos fora da jornada exibem a marcação auditável.
4. Ao abrir o painel de detalhe de um agendamento com comanda/pacote legado, o bloco **Rastreabilidade legada (AppBeleza)** exibe o número da comanda/item/pacote e bloqueia a abertura de nova comanda para impedir cobrança em duplicidade.
5. Em `/pagamentos`, constam exatamente os 5 tipos oficiais com taxa `0%` e liquidação `D+0` (sem 6º tipo histórico no checkout vivo).
6. Em `/comissoes`, nenhuma regra foi ativada automaticamente e o histórico passado não foi alterado.

---

## Passo 5 — Rollback cirúrgico de lote e reversão DDL

### Rollback do lote de dados 05C

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:55499/kibeleza_ensaio_05c" \
npm run migrate:05c -- \
  --mode rollback \
  --confirm-local-write \
  --org escovato-ensaio \
  --location matriz \
  --batch-id "<UUID_DO_LOTE_05C>" \
  --reason "Reversao de ensaio local 05C"
```

O rollback remove exclusivamente as entidades criadas pelo lote 05C (`created_target_in_batch = true`), desvincula eventuais ponteiros `command_items.appointment_id` reconciliados pelo lote, preserva intacta a base 05A/05B e preserva qualquer entidade já referenciada por operação posterior.

### Reversão de schema (DDL)

A migration aditiva `drizzle/0019_virada_operacional_05c.sql` possui script revisado de reversão em `drizzle/rollback/0019_virada_operacional_05c_down.sql`, validado integralmente por `db/migrations.test.ts` (`0019 -> ... -> 0000 -> reapply`).
