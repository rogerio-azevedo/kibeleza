# 04F — Produtos, estoque e integração com a comanda

**Status:** Planejado em 30/12/2026.
**Dependências:** 04A (comanda e catálogo mínimo), 04B (pagamentos), 04C (fechamento e caixa). Integrar após 04D/E, sem interromper o checkpoint financeiro em execução. Antes da migração definitiva do AppBeleza.

## Objetivo

Completar o fluxo de atendimento: a recepcionista vende um shampoo na comanda, o sistema registra o faturamento e dá baixa no estoque; o profissional registra material usado no serviço sem cobrar novamente do cliente. O gestor acompanha saldo, custo, movimentações e itens abaixo do mínimo. Reaproveitar o catálogo mínimo já implementado no 04A, sem criar dois cadastros do mesmo produto.

## 1. Cadastro de produtos

- Nome, SKU/código interno, código de barras opcional, marca, categoria, descrição, unidade de medida, custo de referência e preço de venda em centavos, situação ativa/inativa.
- Finalidade: revenda, consumo interno ou ambas. Categoria e finalidade não equivalem a permissão.
- Unidade de estoque e de consumo (unidade, ml, g etc.) com fator de conversão definido; precisão fixa, nunca ponto flutuante. Não permitir conversão entre dimensões incompatíveis.
- Estoque independente por salão/unidade e, se necessário, depósito. Mínimo por unidade, saldo disponível, saldo reservado (somente se reserva realmente implementada). Desativar produto preserva histórico e vendas; não excluir produto movimentado.
- Busca por nome, SKU, código de barras; filtro ativo e finalidade. Separar permissão de venda, visualização de custo e administração de estoque.

## 2. Movimentação de estoque

- Saldo inicial autorizado, entrada por compra/recebimento, transferência entre unidades autorizadas, saída por venda, consumo interno, devolução física, perda/descarte e ajuste de inventário. Autor, data, motivo, documento de referência opcional e trilha imutável de movimentos.
- Não editar saldo diretamente nem apagar movimentos; correções geram lançamento compensatório vinculado ao original. Recontagem registra quantidade observada, diferença e aprovação.
- Impossibilitar saída acima do saldo disponível por padrão, sem transformar saldo negativo em processo normal. Caso futuro de exceção exige política/permite explícitos e auditados; sem sobrescrever contagem.
- Custo médio ponderado como proposta inicial, com snapshots de custo na baixa; conferir regra com gestor antes de expandir valuation. Entradas não representam pagamento ao fornecedor por si; registro de compra/contas a pagar fica vinculado a documento no financeiro sem duplicar despesa. Compras, pedidos, notas fiscais e fornecedor completos podem ser fase seguinte.
- Relatórios simples: saldo, baixo estoque, histórico por produto/unidade/motivo, entradas e saídas, custo estimado de consumo interno. Sem notificação externa ou pedido automático.

## 3. Integração com atendimento e financeiro

- Adicionar produto de revenda na comanda pela busca, com preço e quantidade capturados; só baixa definitiva no fechamento 04C, em transação atômica compartilhada com os registros financeiros. Validar saldo no fechamento. Reserva provisória é opcional; se não houver reserva, avisar sobre disponibilidade e revalidar concorrência.
- Material utilizado em atendimento é consumo não faturável, associado a serviço/profissional/comanda para rastreabilidade. Permitir lançamento real manual em quantidade fracionada e data/usuário autorizados; não criar receita, desconto ou comissão pela saída de material. Uma regra de ficha técnica por serviço pode sugerir quantidade sem assumir consumo real. Definir momento de baixa (confirmação de consumo ou fechamento) sem duplicar baixas e sem devolver material já consumido ao cancelar atendimento.
- Comanda cancelada aberta não movimenta venda ainda não realizada. Estorno financeiro não implica devolução física automática: só reentrada quando produto devolvido e conferido em condição apropriada, com motivo e vínculo.
- ID de origem e unicidade por evento; fechamento idempotente, concorrência sob transação; uma venda de duas unidades gera uma única baixa de duas, mesmo com recarga/retry. Em falta de estoque falhar atomicamente, não receber no caixa e deixar item inconsistente. Financeiro e estoque reconciliáveis por comanda.
- 04D/E continuam regras por serviço/profissional; comissão de venda de produtos é decisão de negócio independente, desligada por padrão até regras do salão serem confirmadas.

## 4. UX e homologação

- Menus Produtos e Estoque, com cadastro, entradas, movimentos, inventário e indicadores simples, seguindo o design system e permissões do tenant. Custo e margem visíveis somente a perfis autorizados; recepção vê preço e disponibilidade da própria unidade.
- No demo isolado, popular produtos de revenda e consumíveis com estoque fictício. Testar cliente agenda serviço, comanda dois profissionais, vende produto, consumo de material, pagamento dividido, caixa, comissões e conferência de estoque antes/depois; cancelar, estornar sem devolução e devolver fato físico.
- Cobrir isolamento multiempresa/unidade, permissões, concorrência de duas comandas para último item, retry, estoque insuficiente, unidade fracionada, transferências, ajuste auditado, cancelamento e reconciliação financeira. Testes PostgreSQL descartável, unitários, lint/tsc/build, Chrome desktop/mobile e demo persistente isolado. Nada de dados reais, pagamento externo, migração ou deploy de produção sem autorização específica.

## 5. Limites deste checkpoint

Cadastro, estoque e fluxo operacional da comanda. Compras complexas, integração fiscal, lote/validade avançados e automações de reposição são extensões posteriores; produtos sujeitos a validade podem ter campos opcionais e controle manual inicial, sem prometer rastreabilidade por lote até implementá-la. Migração do legado só volta após 04A–04F estáveis e homologados.

