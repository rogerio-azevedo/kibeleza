# Pacotes: próxima etapa — venda pela comanda

**Escopo futuro; não implementado pelo redesign de consulta.** A tela Pacotes dos clientes acompanha compras, saldo e movimentos. Não cria vendas, não recebe pagamento, não cria novo fluxo de migração.

## Requisitos confirmados
- Venda de um pacote somente como item de uma comanda, no mesmo fluxo de serviço/produto e pagamento. A compra nasce somente no fechamento autorizado e idempotente.
- Vender um pacote não é executar um serviço. Não exigir profissional executor na venda; vendedor é um vínculo separado (ex.: recepção), opcional conforme política.
- Comissão de venda opcional e configurável, atribuída a vendedor quando política aplicável. Não confundir com comissão de execução, reconhecida por sessão realizada; o mesmo pacote jamais deve contabilizar novamente valor já recebido como faturamento.
- Composição contratada por serviço, com quantidades independentes, preço alocado, validade, brindes e política de comissão explícita. Preservar snapshot de cada compra; diferentes compras do mesmo cliente permanecem independentes.
- Pagamento, estorno, cancelamento, emissão fiscal quando aplicável, consumo e reversão seguem operações autorizadas e atômicas. Não ressuscitar saldo histórico nem alterar origem importada.
- Homologar comanda contendo pacote puro e venda mista, múltiplas formas de pagamento, sem executor obrigatório, vendedor com/sem comissão, idempotência, cancelamento antes do fechamento e estorno com sessões já usadas. Validar isolamento tenant/unidade e permissões.

A gestão diária atual permanece somente consultiva para a recepção e mantém configuração existente sob autorização da gestão; nenhum botão de nova venda é oferecido até a implementação desse motor.
