# 04K — Motor de condições comerciais especiais por pessoa

**Status:** implementação isolada em branch/worktree (`feat/04jk-condicoes-consumo-acerto`), base `origin/main` (`f4e6509`). Não aplicar migrações em produção, não publicar nem configurar benefícios reais sem autorização expressa.

**Dependências:** 02A/02B (pessoas, clientes e equipe), 04A (comandas), 04C (fechamento atômico), 04D/04E (regras versionadas e apuração de comissões).

**Coordenação de migrações:** base `0000`–`0024` verificada em todas as branches locais e `origin/main`. Esta etapa reserva **`0025_commercial_conditions_04k.sql`** (com rollback `0025_commercial_conditions_04k_down.sql`); coordenar antes do merge caso outra branch paralela reserve `0025+`.

---

## 1. Objetivo e escopo

Permitir que a gestão configure, no contexto do salão (`organization_id`), condições comerciais permanentes por pessoa (`persons`), desligadas por padrão e editáveis exclusivamente por quem possui `commercial_conditions:manage` (`proprietario` e `gestor`), com versionamento otimista, histórico imutável de revisões e auditoria completa:

1. **Desconto permanente (%)** — armazenado em pontos-base inteiros (`0..9999`, ex.: `2000` = `20%`, `5000` = `50%`). Desligado por padrão (`0`).
2. **Somente comissão** — toggle independente (`boolean`, padrão `false`).

A identidade permanece única em `persons` por organização: não há duplicação de cadastro nem hardcode de salão, nomes ou percentuais globais. O mesmo motor serve tanto a clientes (04K) quanto a profissionais consumidores (04J).

---

## 2. Regra matemática determinística (centavos inteiros)

Todas as contas usam aritmética inteira com arredondamento `half-up` via `BigInt` (`calculateBpsCents`), garantindo conservação exata de centavos:
- `catalogGrossCents = catalogUnitPriceCents * quantity`
- `finalChargeCents + commercialDiscountCents = catalogGrossCents`
- `executorCommissionCents + salonShareCents = finalChargeCents` (antes de taxas de pagamento e tributos)

### Os quatro casos canônicos

Exemplo sintético: serviço de tabela **R$ 100,00**, comissão original vigente **50%**, desconto permanente **20%**:

| Caso | Desconto permanente | Somente comissão | Cliente paga | Executor recebe | Salão (antes taxas/tributos) | Regra original no snapshot | Comissão efetiva sobre cobrado |
|---|---|---|---|---|---|---|---|
| 1. Normal | 0% (OFF) | OFF | R$ 100,00 | R$ 50,00 | R$ 50,00 | 50% | 50% |
| 2. Desconto somente | 20% | OFF | R$ 80,00 | R$ 40,00 | R$ 40,00 | 50% | 50% |
| 3. Somente comissão | 0% | ON | R$ 50,00 | R$ 50,00 | R$ 0,00 | 50% | 100% |
| 4. Ambas | 20% | ON | R$ 40,00 | R$ 40,00 | R$ 0,00 | 50% | 100% |

**Ordem obrigatória no Caso 4 (Ambas):**
1. Calcula primeiro a **comissão original** sobre o preço de tabela: `50% de R$ 100,00 = R$ 50,00`.
2. Aplica depois o **desconto permanente** sobre a comissão original: `20% de R$ 50,00 = R$ 10,00` → cobrança final `R$ 40,00`.
3. O profissional executor leva **100% do valor cobrado** (`R$ 40,00`), e o salão fica com `R$ 0,00` antes de taxas/tributos.

**Invariantes absolutas:**
- Jamais aplicar o percentual normal de comissão uma segunda vez sobre o valor de cobrança especial.
- Jamais sobrescrever `rate_bps_snapshot` da regra original (50%) com 100%: a taxa efetiva sobre o cobrado é persistida separadamente em `commercial_effective_commission_bps` (`10000` nos casos 3 e 4).
- Regras específicas (`professional_service`, preço customizado `professional_services.custom_price_cents`, unidade específica) têm precedência normal sem acúmulo.

---

## 3. Bloqueios obrigatórios (casos sem regra definida ou incompatíveis)

Para não inferir nem duplicar regras comerciais, o servidor bloqueia explicitamente e exige decisão da gestão nos casos abaixo:

1. **Sem regra de comissão vigente** para o par serviço/executor na data de referência quando há condição comercial especial ativa (`permanentDiscountBps > 0` ou `commissionOnly = true`).
2. **Somente comissão com comissão original zero** (`none`, `0%` ou `R$ 0,00` fixo) ou **desconto permanente de 100%** (cortesia integral): bloqueados até política explícita.
3. **Regra fixa + Desconto permanente sem Somente comissão** (Caso 2 com `rule_kind = 'fixed'`): bloqueado porque não está definido se o valor fixo do executor permanece intacto ou reduz proporcionalmente. Nos Casos 3 e 4 (`commissionOnly = true`), a regra fixa é aplicada de forma determinística (`origComm = fixedCents * qty`, bloqueando se `origComm <= 0` ou `origComm > catalogGrossCents`).
4. **Base de cálculo diferente de `net_service`** (`gross_service` ou `net_after_fees`) com condição comercial especial ativa: bloqueada para evitar conflito sobre incidência de desconto e repasse de taxa de adquirente.
5. **Descontos manuais adicionais, override de preço ou desconto global** em comanda/item com condição comercial especial ativa: bloqueados para impedir acúmulo/duplicação não definida.
6. **Produtos de revenda** em comanda cujo consumidor possui condição comercial especial ativa: bloqueados (não inferir se desconto/condição se aplica a produtos; lançar em comanda separada ou definir regra específica).
7. **Pacotes pré-pagos** combinados com condição comercial especial no mesmo item: bloqueados no checkout para não duplicar benefícios ou distorcer o ledger de sessões.
8. **Fiscal em itens `Somente comissão`**: emissão fiscal automática suprimida/retida quando houver item `commission_only`, evitando inferência tributária sobre partilha 0% salão antes de homologação fiscal específica.

---

## 4. Snapshots, versionamento, revalidação e auditoria

- `person_commercial_conditions`: condição ativa por `(organization_id, person_id)`, com `version` otimista e FK composta multi-tenant.
- `person_commercial_condition_revisions`: trilha append-only imutável de cada alteração (versão, valores, motivo obrigatório, autor, data).
- `command_items`: armazena preço de tabela (`catalog_unit_price_cents`), modo comercial, ID/revisão/versão da condição, regra original + versão, comissão original, comissão do executor, taxa efetiva, parcela do salão e breakdown JSONB.
- `commission_entries`: preserva a regra original (`rate_bps_snapshot`) e os campos comerciais (`commercial_condition_mode`, `commercial_original_commission_cents`, `commercial_effective_commission_bps`, `commercial_salon_share_cents`), protegida contra recálculo em massa genérico.
- **Revalidação obrigatória**: ao alterar serviço, executor ou quantidade na comanda, o servidor recalcula automaticamente; no fechamento (`closeCommandCheckout`), o servidor revalida sob lock se condição comercial, regra de comissão vigente, versão ou preço divergiram. Em caso de divergência, bloqueia com `409 Conflict` e oferece ação explícita de revalidação antes do fechamento. Comandas encerradas permanecem 100% imutáveis.

---

## 5. UX e permissões

- **Gestão (`commercial_conditions:manage`)**: edita na Ficha do Cliente e na Ficha da Equipe/Profissional com motivo obrigatório, visualização de histórico de revisões e simulação sintética (exemplo R$ 100 / 50%).
- **Recepção**: não pode editar condições comerciais, não calcula descontos manualmente e vê uma apresentação compacta na comanda informando a condição aplicada e o preço de tabela → valor final automático (sem expor relatórios de remuneração da equipe).
- **Profissional**: sem acesso a configurações comerciais de terceiros.
