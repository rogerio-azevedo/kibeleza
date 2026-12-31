# Relatório de Prova de Conceito — Frente 05C (Virada Operacional Escovato)

**Data:** 31/12/2026  
**Branch/Worktree:** `feat/05c-virada-operacional` (baseada no commit `9f20fcb` da 05B, sem alteração em `main`, na worktree 05B ou em dados reais)  
**Migration:** `0019_virada_operacional_05c.sql` (+ rollback `0019_virada_operacional_05c_down.sql`, puramente aditiva e ortogonal à `0018`)

---

## 1. Resumo do que foi implementado

1. **Migration aditiva `0019_virada_operacional_05c.sql`**:
   - Extensão de rastreabilidade legada em `appointments` (`is_legacy_import`, `legacy_appointment_id`, `legacy_command_code`, `legacy_command_item_id`, `legacy_package_ref`, `legacy_exception_flags`), índice único parcial por `(organization_id, legacy_appointment_id)` e CHECK `appointments_legacy_consistency_chk` garantindo que reservas novas criadas no Ki Beleza nunca carreguem metadados legados.
   - Extensão em `professional_schedule_exceptions` (`is_legacy_import`, `legacy_exception_id`), índice único parcial por `(organization_id, legacy_exception_id)` e CHECK `prof_exceptions_legacy_consistency_chk`.
   - Ampliação aditiva dos CHECKs de `legacy_migration_batches`, `legacy_entity_mappings` e `legacy_staging_records` para os datasets e entidades 05C (`operational_05c`, `payment_types_05c`, `location_operating_hours_05c`, `professional_schedules_05c`, `professional_services_05c`, `commission_proposals_05c`, `agenda_appointments_05c`, `agenda_blocks_05c`).

2. **Motor e CLI local `modules/migration-05c/` + `npm run migrate:05c`**:
   - **Normalizador de hora de parede (`wall-clock.ts`)**: extrai literalmente a data/hora de parede e converte em UTC para `America/Cuiaba` (`-04:00`), preservando a hora exibida na tela mesmo quando a origem traz offset `-03:00` (ex.: `2026-12-31T09:00:00-03:00` -> `2026-12-31T13:00:00.000Z` -> exibe `09:00` em Cuiabá, sem deslocar 1 hora).
   - **Parser multi-contrato (`parser.ts`)**: suporta os 5 contratos privados de `data/staging/` (`tipos_pagamento_2026-12-31.json`, `jornadas_profissionais_2026-12-31.json`, `habilitacoes_profissionais_2026-12-31.json`, `agenda_2026-12-31_operacional.json` e `agenda_2026-12-31_preflight_05c.json`), com redação de campos proibidos, sanitização HTML, detecção automática de agendamentos fora da jornada, pares sobrepostos, sobreposição com bloqueios, verificação de vínculos profissional × serviço e paridade com o preflight de referência.
   - **Motor transacional idempotente (`engine-db.ts`)**: advisory lock por organização, validação fail-closed de pré-requisitos 05A/05B antes de qualquer escrita, deduplicação por checksum do manifesto e por chaves estáveis individuais (suportando lotes `delta_05c`), coexistência bidirecional com 05B (reutilizando meios de pagamento sem ativar o 6º tipo histórico e reconciliando ponteiros `command_items.appointment_id` sem alterar valores), e rollback cirúrgico completo.
   - **CLI travada para ambiente local (`cli-runner.ts`)**: recusa URL remota/Neon, protege organizações demo, exige `--confirm-local-write` para gravar/reverter e emite saída 100% agregada sem PII.

3. **Homologação fiel da agenda 31/12 + guardas operacionais**:
   - `getDayAgendaBoard` e `evaluateProfessionalDayAvailability` passam a exibir em modo **somente leitura (`Agenda inativa`)** profissionais ativos ainda com `acceptsBookings = false` que possuam agendamentos ou bloqueios reais na data, mantendo admin/recepção/contabilidade fora da agenda e sem afrouxar nenhuma validação de `createAppointment` ou `rescheduleAppointment`.
   - `openCommand`, `linkAppointmentsToCommand` e `AgendaBoard` bloqueiam a abertura de nova comanda sobre agendamentos legados que já carregam `legacyCommandCode` ou `legacyPackageRef`, exibindo painel auditável **Rastreabilidade legada (AppBeleza)** e evitando duplicação de faturamento.

---

## 2. Evidências da Prova de Conceito (fixtures sintéticos equivalentes)

Foram gerados fixtures 100% sintéticos (`modules/migration-05c/synthetic-fixtures.ts`) com cardinalidade e anomalias equivalentes à coleta de 31/12/2026:

| Dimensão validada | Esperado (coleta 31/12) | Validado na PoC sintética |
|---|---|---|
| Tipos de pagamento oficiais | 5 (sem taxas/prazos/bandeiras inventadas; 6º tipo fora do checkout vivo) | 5 criados (`fee=0`, `D+0`, `brands=[]`, `maxInstallments=1`), 0 regras inventadas; 6º tipo 05B preservado inativo |
| Profissionais e jornadas | 22 ativos (17 com 96 jornadas, 5 vazios) | 22 reconciliados, 17 com 96 jornadas, 5 vazios (Admin/Recepção/Contabilidade/Apoio/Financeiro); 0 `acceptsBookings` ativados |
| Habilitações profissional × serviço | 597/597 mapeados; 1 override 60%, 596 em branco | 597/597 criados; 1 proposta override 60% inativa; 596 em branco preservados; serviços internos mantidos `bookable=false` |
| Propostas de comissão | Base como proposta sem ativar 100% / em branco; zero recálculo passado | 119 propostas base inativas + 1 override 60% inativo; 4 de 100% e 3 em branco retidos em staging; 0 regras ativas; 0 `commission_entries` alterados |
| Agenda 31/12/2026 | 37 únicos (31 agendamentos / 6 bloqueios), 22 clientes, 14 serviços, 9 recursos, 23 comandas, 3 fora da jornada, 3 pares sobrepostos (5 registros), 31/31 vínculos comprovados | 37/37 importados com paridade 11/11 contra `preflight_05c`, hora de parede `America/Cuiaba` preservada em 37/37 registros (`-03:00` -> UTC-4 real), 0 exceções de vínculo |
| Efeitos colaterais proibidos | Zero comandas/pagamentos/caixa/estoque/fiscal/convites/e-mails | 0 em todas as tabelas financeiras, de estoque, fiscal e auth; 0 e-mails no outbox sintético |
| Validação de novas reservas | Não afrouxar | `createAppointment` rejeita profissional inativo na agenda, horário em bloqueio importado, horário fora da jornada e sobreposição sem Encaixe |
| Proteção anti-duplicação | Não duplicar cobrança | `openCommand` rejeita agendamentos com `legacyCommandCode`/`legacyPackageRef` e permite abertura apenas em agendamentos sem referência legada |
| Idempotência, delta e rollback | Retry idempotente, lote delta e reversão cirúrgica | Retry retorna `deduplicated: true`; lote `delta_05c` reutiliza 31/31 e adiciona apenas o delta; rollback reverte cirurgicamente preservando itens em uso e 05A/05B |

### Gates executados e aprovados

- **Migração & Rollback DDL (`db/migrations.test.ts` em `kibeleza_test_05c`)**: aplicou `0000`–`0019`, validou constraints 05C, executou rollback `0019` -> `0000` (0 tabelas) e reaplicou com sucesso.
- **Suíte completa (`npm test` em `kibeleza_test_05c`)**: **40/40 arquivos, 129/129 testes aprovados** (incluindo 6 unitários + 3 integrações completas da 05C, mais regressão de 01–05B).
- **TypeScript (`npm run typecheck`)**: 0 erros.
- **ESLint (`npm run lint`)**: 0 erros, 0 avisos.
- **Build Next.js (`npm run build`)**: compilação e geração estática/PPR concluídas sem erros.
- **Navegador real (Chrome em banco descartável `kibeleza_homolog_05c`)**:
  - **Desktop (`1440x900`)**: login, dashboard, agenda `31/12/2026` exibindo os 9 recursos com nomes visíveis + `Agenda inativa`, horários de parede Cuiabá (`07:00–07:45`, `18:15–19:00`, pares sobrepostos lado a lado `09:00`/`09:30`/`10:00` e `14:00`/`14:30`), 6 bloqueios, Sheet de detalhe com rastreabilidade legada e alerta anti-duplicação (sem botão `Abrir comanda`), e `/pagamentos` com exatamente 5 meios (`0%`, `D+0`).
  - **Mobile (`390x844`)**: 0px de overflow horizontal, seletor de profissionais funcionando, `Agenda inativa` visível sem atalhos de agendamento indevidos, Sheet de detalhe íntegro, 0 erros de console e 0 respostas 4xx/5xx.

---

## 3. Próximos passos para a virada 04/01/2027

A PoC 05C valida o motor local e a reprodução fiel da agenda de 31/12, mas **não substitui** os dados finais nem autoriza corte em produção. A sequência recomendada até 04/01:

### 3.1. Preflight real local e homologação da agenda 31/12 (imediato)
- Buddy executa `npm run migrate:05c -- --mode dry-run --offline` sobre os 5 arquivos privados em `data/staging/` (conforme [docs/migracao-05c-operacao.md](migracao-05c-operacao.md)) e confirma paridade 100% com `agenda_2026-12-31_preflight_05c.json`.
- Em banco PostgreSQL local descartável (com cópia local de 05A), aplica 05C e abre `Agenda -> 31/12/2026` para a recepção e Rogério validarem visualmente horários, bloqueios, sobreposições e observações.
- Confirmar com Rogério a **lista nominal de profissionais agendáveis** (`acceptsBookings = true` — excluindo administração, recepção e contabilidade) e a **lista de serviços agendáveis** (`bookable = true` — preservando serviços internos).

### 3.2. Delta futuro até 04/01/2027 (agenda e cadastros pós-31/12)
- Definir hora exata de congelamento de lançamentos no AppBeleza em 03/01 (evitando operação paralela que duplique agenda ou comandas).
- Capturar o **delta de agenda futura** (todos os agendamentos e bloqueios a partir de 01/01–04/01+, bem como cancelamentos/remarcações feitos após a captura de 31/12) e eventuais novos clientes/serviços criados entre 31/12 e 03/01.
- Executar preflight e carga incremental com `--batch-kind delta_05c` (idempotente por `legacy_appointment_id` e `legacy_exception_id`), tratando separadamente agendamentos futuros sem comanda associada (liberados para abertura de comanda no Ki Beleza) daqueles vinculados a pacote ou sinal já pago.

### 3.3. Pacotes e combos em andamento
- Conciliar composição oficial de cada pacote/combo ativo e o saldo remanescente real de sessões por cliente (sem inferir crédito proporcional de vendas antigas).
- Definir modelo operacional de baixa de sessão de pacote vinculado ao agendamento futuro para que o atendimento consuma crédito do pacote sem gerar nova cobrança ou duplicar receita já reconhecida no legado.

### 3.4. Saldos, comandas abertas, pagamentos e comissões
- **Comandas abertas**: reconciliar todas as comandas abertas remanescentes (as 38 identificadas no ensaio 05B mais eventuais aberturas entre 31/12 e 03/01) — decidir com Rogério quais fecham no legado antes do corte e quais precisam ser transportadas com aceite explícito.
- **Saldos financeiros**: confirmar saldo de abertura por conta financeira/caixa, créditos e débitos em aberto de clientes e recebíveis pendentes de cartão (sem lançamentos fictícios).
- **Meios de pagamento**: confirmar com a gestão e adquirentes as bandeiras aceitas, taxas reais (`fee_bps`), prazos de liquidação (`settlement_days`) e limites de parcelamento dos 5 tipos oficiais antes de operar checkout em produção.
- **Comissões**: confirmar com Rogério a política da organização (`calculation_base`, `recognition_policy`), a data de vigência (ex.: `2027-01-04`), a resolução dos **4 serviços com 100%** e **3 serviços em branco**, e a data de corte da última folha paga (para promoção das 3.035 flags `legacy_pending_reconciliation` da 05B). Somente após esse aceite ativar as propostas hoje gravadas como `inactive`.

### 3.5. Estoque inicial
- Realizar inventário físico aprovado pela gestão e resolver os **3 produtos com saldos fracionários pendentes** apontados no ensaio 05B (padronizando unidade de estoque/consumo e fator de conversão).
- Registrar carga inicial de estoque de forma auditável e separada do histórico de vendas fechado da 05B (sem rebaixar movimentações passadas).

### 3.6. Faturamento fiscal
- Configurar CNPJ/emitente real, certificado digital A1 criptografado (`FISCAL_ENCRYPTION_KEY`) e parametrização tributária validada pelo contador para NFS-e nacional / NFC-e / NF-e conforme o regime real do Escovato.
- Homologar emissão, retorno em tempo real, cancelamento e contingência legal em ambiente apropriado (sem assumir que simulador autoriza transmissão fiscal e sem reemitir nenhum documento histórico de 2025/2026 preservado em `legacy_fiscal_documents`).
- Caso a homologação fiscal não conclua até o corte, somente seguir mediante fluxo fiscal alternativo legítimo formalmente validado pelo contador e pelo Rogério.

### 3.7. Integração de código, executor de produção e Go/No-Go
- Reconciliar as branches `feat/05b-migracao-historico` e `feat/05c-virada-operacional` com `main` (migration `0018` seguida de `0019`, sem conflitos nos módulos `migration-05b` e `migration-05c`).
- Preparar executor operacional de produção separado (fail-closed, backup prévio obrigatório, verificação TOCTOU e aprovação explícita), executar teste final em Preview/staging e formalizar o aceite humano Go/No-Go com plano de contingência/rollback antes de qualquer escrita em produção.
