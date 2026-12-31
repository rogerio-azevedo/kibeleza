# 04J — Consumo profissional, quitação, adiantamentos e acerto quinzenal

**Status:** implementação isolada em branch/worktree (`feat/04jk-condicoes-consumo-acerto`), dependente da Etapa 04K (`0025`). Não aplicar migrações em produção, não publicar, não alterar dados legados nem executar reconciliação de consumos legados sem autorização expressa.

**Dependências:** 04K (motor de condições comerciais por pessoa), 03B (agenda), 04A–04E (comandas, pagamentos, caixa e comissões), 04G (fiscal), portal profissional (0024).

**Coordenação de migrações:** esta etapa reserva **`0026_professional_consumption_settlement_04j.sql`** (com rollback `0026_professional_consumption_settlement_04j_down.sql`), sequencial após `0025`. Coordenar antes do merge caso outra branch paralela reserve `0025+`.

---

## 1. Abertura unificada na agenda e comanda (Cliente | Profissional)

- Na **mesma abertura de agendamento** (Agenda) e na **mesma abertura de comanda** (Comandas), há um seletor explícito **`Cliente` (padrão) | `Profissional`**.
- Ao alternar para **`Profissional`**:
  - A lista de seleção passa a exibir exclusivamente **profissionais ativos vinculados à unidade atual**, reutilizando `professional_profiles` e `persons` sem duplicar pessoa nem criar cliente fictício.
  - O **consumidor** (`consumer_professional_profile_id`) é gravado separadamente do **executor** (`professional_profile_id`).
  - Auto-atendimento (`consumidor === executor`) é bloqueado nesta entrega até definição gerencial específica.
  - A comanda nasce com `command_kind = 'professional_consumption'` e `customer_profile_id = NULL`, mantida separada da listagem operacional padrão de clientes (com aba/filtro dedicado para visualização de consumo profissional) e estritamente excluída do faturamento gerencial de clientes (`salesRevenueCents`).

---

## 2. Reutilização do motor 04K no consumo profissional

- O profissional consumidor utiliza a mesma tabela `person_commercial_conditions` (04K), sem hardcode de percentual global: a gestão configura o desconto permanente desejado por pessoa (ex.: `50%`) mantendo `Somente comissão = OFF`.
- Caso a pessoa esteja com `Somente comissão = ON` ao abrir/fechar consumo profissional, o servidor bloqueia e exige revisão da gestão.
- **Exemplo sintético (serviço R$ 100,00 · desconto permanente 50% · comissão normal 50%):**
  - Profissional consumidor paga/consome: **R$ 50,00**
  - Profissional executor recebe comissão normal de 50% sobre o valor cobrado: **R$ 25,00**
  - Parcela do salão (antes de taxas/tributos): **R$ 25,00**
- Nunca se mistura o consumo do próprio profissional (débito do consumidor) com a comissão de quem executou o serviço (crédito do executor).

---

## 3. Quitação no checkout (pagamento normal vs Descontar da comissão)

No fechamento de uma comanda `professional_consumption`, o operador escolhe uma das duas modalidades mutuamente exclusivas:

1. **Pagamento normal (PIX, cartão ou dinheiro real):**
   - Usa os meios reais configurados na unidade (`command_payments`), bloqueando venda a prazo (`credit_receivable`).
   - Movimenta caixa/conta bancária real (`affects_revenue = false`, sem inflar receita gerencial de clientes).
   - Não gera débito na folha do consumidor (já foi quitado — impossível cobrar novamente).
2. **Descontar da comissão (`settlementMode = 'commission_deduction'`):**
   - Exige ausência de pagamentos lançados na comanda (`staged`) e bloqueia gorjetas/pacotes.
   - Cria **exatamente um** registro imutável em `professional_consumption_debits` (`UNIQUE(organization_id, command_id)`) no saldo do profissional **consumidor** — garantindo abatimento único e impossibilitando cobrança dupla.
   - **Não cria entrada fictícia no caixa, nem recebível, nem lançamento bancário.**
   - Apura normalmente a comissão do profissional **executor** (`commission_entries`).
- **Fiscal:** `enqueueFiscalDocumentsOnCommandCloseTx` permanece estritamente restrito a `command_kind = 'customer'`. Nenhuma nota fiscal é emitida ou simulada para consumo profissional.
- **Estorno de comanda encerrada (`refundClosedCommand`):**
  - Se o débito de consumo ainda estiver em aberto, é estornado integralmente (`status = 'reversed'`).
  - Se parte ou total já foi abatido em acerto quinzenal confirmado, gera crédito compensatório em `professional_settlement_adjustments` sem reescrever o acerto passado.

---

## 4. Adiantamentos parcelados por quinzena

Tabela `professional_advances` + parcelas determinísticas em `professional_advance_installments` (centavos conservados via `splitInstallmentsLastAbsorbs`):
- Campos: profissional ativo na unidade, valor total (centavos > 0), quantidade de parcelas (`1..24`), primeira quinzena (`YYYY-MM-Q1` ou `YYYY-MM-Q2`), motivo obrigatório, referência de pagamento sanitizada e conta financeira opcional.
- **Saída efetiva uma única vez:** quando vinculada a conta financeira (ex.: caixa aberto ou banco), gera um único lançamento de saída (`entry_type = 'professional_advance'`, `affects_revenue = false`) no desembolso; as parcelas apenas imputam o desconto em cada quinzena sem duplicar saída de caixa.
- **Imputação por período e carry-forward:** no acerto da quinzena `K`, somente parcelas com `target_fortnight_key <= K` e saldo em aberto entram na prévia. Parcelas futuras permanecem protegidas para suas respectivas quinzenas; saldos não absorvidos por insuficiência de comissão carregam automaticamente para as quinzenas seguintes.
- Cancelamento/reversão de adiantamento permitido somente com auditoria e estorno compensatório quando aplicável.

---

## 5. Acerto por quinzena (prévia, confirmação, concorrência e estorno)

Fórmula determinística por profissional, unidade e quinzena (`01–15` = `Q1`, `16–fim do mês` = `Q2` no fuso da unidade):

$$\text{Líquido} = (\text{Comissões devidas} + \text{Gorjetas devidas} + \text{Ajustes}) - \text{Consumos abatidos} - \text{Parcelas de adiantamento abatidas}$$

Regras de integridade:
- **Sem líquido negativo:** o total abatido nunca excede a remuneração bruta elegível (`comissões + gorjetas + ajustes`). Ordem determinística FIFO: primeiro consumos em aberto até a data final da quinzena, depois parcelas de adiantamentos vencidas até a quinzena. O restante não absorvido é exibido explicitamente como **saldo carregado (carry)** para o próximo acerto.
- **Líquido R$ 0,00:** permitido apenas quando há remuneração positiva absorvida integralmente por débitos (acerto compensado sem transferência). Sem remuneração positiva elegível, não registra acerto fictício.
- **Prévia com digest SHA-256 + confirmação atômica:** `previewFortnightlySettlement` gera o espelho exato e seu `previewDigest`; `confirmFortnightlySettlement` adquire advisory lock por profissional + `FOR UPDATE` determinístico em todas as tabelas envolvidas, valida `idempotencyKey`, revalida o `previewDigest` (bloqueando com `409 Conflict` se qualquer item/consumo/adiantamento mudou), grava `commission_payouts` + `professional_settlement_deductions` itemizados e audita.
- **Estorno compensatório de acerto confirmado:** preserva o registro original (`status = 'reversed'`, com motivo obrigatório e auditoria), restaura comissões/gorjetas para `due` e reabre exatamente os saldos amortizados de consumos/adiantamentos.
- **Sem simulação bancária:** baixa estritamente gerencial/manual com referência opcional sanitizada.

---

## 6. Proteção do histórico legado e corte 16/12

- Comissões anteriores a 16/12 já marcadas como quitadas por declaração (`settled` + `DECLARED_SETTLED_REASON`) permanecem 100% intactas.
- Comissões legadas de 16–31/12 (`is_legacy_import = true`, `status = 'due'`, `payout_id IS NULL`) permanecem protegidas e bloqueadas contra repasse ou ajuste operacional até reconciliação separada e expressamente autorizada dos consumos legados por IDs oficiais.
- Nenhuma rotina desta entrega altera dados legados existentes nem desbloqueia o período protegido automaticamente.

---

## 7. Decisões/pendências mapeadas para validação futura

1. **Auto-atendimento (profissional consumidor = executor):** bloqueado por padrão (opção segura). Definir se poderá existir sem comissão ou se permanece bloqueado.
2. **Produtos e gorjetas em consumo profissional / condição 04K:** bloqueados para não inferir desconto/abatimento não definido.
3. **Prioridade de amortização quando o saldo de comissão é insuficiente:** implementada em ordem determinística FIFO (consumos primeiro, depois parcelas vencidas de adiantamentos). Confirmar se gestão deseja manter essa ordem ou permitir inversão manual na prévia.
4. **Uso de gorjetas na base de abatimento:** incluídas na fórmula conforme especificação (`comissão + gorjetas − consumos − adiantamentos = líquido`); confirmar se alguma unidade deseja excluir gorjetas do abatimento.
5. **Política fiscal para consumo profissional e `Somente comissão`:** mantida desligada/suprimida até homologação tributária.
6. **Reconciliação de consumos legados (16–31/12) por IDs oficiais:** mantida em etapa separada, sujeita a autorização explícita.
