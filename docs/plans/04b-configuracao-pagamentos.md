# 04B — Configuração e lançamento dos pagamentos

**Objetivo:** configurar os meios aceitos na unidade e preparar recebimento de uma comanda com vários meios, sem processar transações financeiras reais. Depende do contrato 04A; integra fechamento definitivo junto de 04C.

## Cadastro e fluxo
- Configurações por tenant/unidade: dinheiro, PIX, débito, crédito, transferência, outros e pagamento a prazo quando autorizado; ativação, nome de exibição, tipo estrutural, conta de destino/caixa, bandeiras quando aplicável, limites de parcelas, regras de taxa/recebimento por meio e faixa de parcelas, validade/vigência. Não assumir taxas reais; exemplos fictícios no demo. Inativação preserva histórico.
- Comanda: escolher um ou mais meios, valores, bandeira (só cartões), quantidade de parcelas, datas previstas de liquidação, valor recebido em espécie, troco calculado apenas sobre dinheiro, restante a pagar, diferença/alerta; não permitir sobrepagamento exceto troco legítimo. Permitir recebimento parcial ou saldo a prazo apenas com permissão e identificação explícita de conta a receber, nunca confundir com pago integral. Pagamentos externos são registros de operação efetivamente realizada pelo operador; não alegar autorização automática de cartão/PIX. Recibo interno discriminado.
- Para o primeiro checkpoint não integrar adquirente, banco/PIX, boleto real ou fiscal. Sem PAN/CVV, credenciais de banco ou envio de cobrança. Referência externa opcional e não sensível para conciliação.
- Separar valor bruto da venda, descontos, gorjetas, valor recebido, taxa prevista, líquido, parcela e data prevista. Dados históricos recebem snapshots da configuração; não recalcular passado após mudar taxa/bandeira. Arredondar centavos de parcelas determinística (última parcela absorve diferença) com total invariável. 

## Integridade e interface
- `PaymentMethod`, `PaymentMethodRule`, `Payment`, `PaymentInstallment` (nomes ilustrativos): tenant/unidade/conta, comando, valor em centavos, status real/previsto, autor, vigência e idempotência. Validar somente meios ativos e permitidos; impedir acesso cruzado. A configuração é gerencial; recepção opera sem editar taxas ou contas. Separar permissão registrar/estornar/consultar configuração e financeiro.
- Checkout tem resumo fixo, campos condicionais e fechamento indisponível quando saldo sem destinação. Pagamento não vira movimento no caixa até validação atômica do plano 04C. Nunca usar checkbox de "inserir caixa" para esconder receita; registrar destino coerente e auditável.

## Gate de aceite
Comanda de R$ 190: R$ 90 PIX + R$ 100 cartão (2 parcelas); total, previsão, taxa e saldo corretos. Dinheiro com troco, rejeitar troco em cartão, taxa sem dados, parcelamento fora do limite, duplicidade, pagamento parcial autorizado e estorno, troca de método/conta e isolamento de tenants. PG descartável, testes, lint/tsc/build e Chrome desktop/mobile.
