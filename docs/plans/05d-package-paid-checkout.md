# 05D.2 — Sessões pré-pagas e checkout (candidato sob piloto OFF)

Decisão de 31/12/2026 do Rogério: não pagar comissão na venda de pacote; reconhecer **na utilização**, para o profissional que realmente executou cada serviço. Base é o valor líquido efetivamente pago pelo pacote (desconto incluído), nunca o preço avulso nem o crédito monetário genérico. Para os quatro pacotes atualmente em revisão (10 ESCOVAS LISAS, PACOTE 30 ESCOVA LISA, CRONOGRAMA PERSONALIZADO, CRONOGRAMA PREMIUM), comissão definida em 50%. Outros pacotes precisam de taxa específica aprovada. Não inferir por descrição/nome e não usar fallback da comissão avulsa. Exemplo: 10 sessões por R$690 = R$69 por sessão, R$34,50 de comissão por utilização; profissional A e B recebem pelas suas próprias sessões, mesmo que a taxa avulsa de A seja 60%.

## Implementado

- Migration 0021 (núcleo), 0022 (alocação financeira): `package_paid_allocations`, versão imutável por venda, quantidade, histórico de sessões, líquido pago, saldo monetário informado e linhas explícitas por serviço e taxa de comissão aprovada (bps). Alteração da alocação permite nova versão apenas antes de qualquer consumo. `package_session_value_snapshots` vincula a versão, ordinais de sessões consumidas, base líquida em centavos, crédito de origem não mutado, item/comanda e lançamento original de comissão. FK e trigger validam identidade, base, ordinais e comissão; não fazer DDL destrutiva após dados.
- `approvePackagePaidAllocationTx`, função interna [gestor, piloto e evidência]. Exige elegibilidade de cada serviço do saldo e valor pago efetivamente confirmado exatamente igual à origem. Líquido total rateado em centavos com resto distribuído aos primeiros slots; histórico homogêneo usa primeiras N sessões conforme aprovação. Para heterogêneo, total e histórico usados por serviço mais valor líquido pago de cada linha precisam ser explicitamente comprovados e somar quantidades/valores da venda. Se crédito informado não corresponder à alocação restante, expiração estiver em revisão, ou composição/taxa/quantidades faltarem, **reter**. Não usar média global, não corrigir silenciosamente o crédito, não inventar taxa. Reversão devolve os ordinais exatos; uma utilização futura usa os slots livres em ordem determinística.
- Checkout servidor (dentro de `closeCommandCheckout`) aceita seleção explícita com chave de idempotência, total avulso esperado e quantidade por item. Requer piloto habilitado para UUID exato; opcional por padrão e ausência de seleção preserva checkout pré-existente. Core bloqueia item errado, venda errada, cliente/serviço divergente, revogado, expiração inconsistente, quantidade/checkout alterado e concorrência. Não permite desconto/acréscimo global em comanda de pacote neste piloto, nem desconto genérico no item coberto.
- Item efetivamente coberto recebe preço cobrável zero (não desconto 100%, catálogo continua como snapshot). Comanda só de sessões pode fechar com total zero e **zero meios de pagamento**, sem caixa, recebível ou lançamento de receita. Comanda mista recalcula apenas linhas avulsas e exige pagamentos staged exatamente iguais ao novo total. Linha avulsa e split existentes permanecem intactos. Fechamento, session ledger, alocação de valores, comissão e demais hooks existentes integram a mesma transação: erro em qualquer etapa reverte tudo; retry idempotente verifica as mesmas seleções e trilha antes de retornar. Se outra comanda consumir a última sessão, apenas uma vence.
- Comissão original vinculada ao executor do item, `ruleScopeSnapshot=package_paid_session`, percentual explicitamente aprovado na linha, base líquida alocada por sessão, arredondamento em centavos por sessão. Não usa regra de serviço/profissional avulsa. Reconhecimento due na utilização (pré-pago), independentemente do meio pagamento do restante avulso. Comissão liquidada preservada; estorno cria compensatório, nunca reescreve original liquidado. Recálculo em massa mantém snapshots de pacote retidos, não recalcula com item R$0.
- Fiscal: filtra linhas cobertas do planejamento. Pure zero não gera nota de venda nova; misto só encaminha itens novos cobrados segundo emissor/homologação e guard de virada existente (comanda/agenda histórica continua sem emissão automática). Não libera emissor, não emite nota e não cria venda histórica nova. Hook de estoque operacional existente continua representando serviço efetivamente realizado; sem inventar consumo prévio. Estorno de material exige fluxo de conciliação de estoque existente/supervisionado.
- Estorno: financeiro genérico de comanda com pacote exige gestor afirmar explicitamente **não realização** de todos os serviços cobertos (IDs dos resgates). Protege visita já realizada; devolução de dinheiro avulso sem desfazer uso realizado precisa de fluxo parcial separado ainda não implementado. Estorno autorizado em mesma transação financeira, resgate original permanece e apenas novo evento compensatório restaura sessões e base disponível. Repetir estorno não duplica. Item marcado não realizado e comissão reversa auditados.

## Contrato de integração futura com a interface

Consulta de pacotes e marker de agenda existentes permanecem consultivos; não está aprovado publicar/ativar 0021/0022. A tela gerencial ainda precisa expor aprovação de composição/elegibilidade/alocação completa, com evidência e taxa confirmada; seleção de saldo específico por item na tela de comanda e revisão prévia de total. A associação de agenda com referência legado específica exige mapeamento de tipo de ID comprovado; o marcador genérico `pacote_legado` pode ser confirmado na seleção, mas o guard atual para abrir comandas legadas protegidas **não foi removido**. Não declarar fluxo recepção pronto sem resolver essa abertura, preparar dados e testar UI real. Aprovação de taxa não autoriza composição, validade ou saldo sem evidência.

API interna do checkout após autenticação/permissão e piloto:

```json
{
  "expectedCommandVersion": 1,
  "checkoutIdempotencyKey": "<chave-unica>",
  "expectedPayableCents": 0,
  "packageSelections": [
    {"commandItemId":"<UUID>","eligibilityId":"<UUID>","expectedItemQuantity":1,
     "expectedLegacyPackageRef":"pacote_legado","reason":"Sessão selecionada e conferida"}
  ]
}
```

Valores são exemplos fictícios. Na comanda mista, o operador lança os pagamentos apenas sobre `expectedPayableCents`; caso difira do cálculo ou staged payments, o servidor bloqueia. No estorno com autorização explícita, `packageReversals: [{redemptionId:"<UUID>",confirmServiceNotPerformed:true}]` deve incluir todos os resgates.

## Gates de lançamento

1. Obter composição/quantidade/uso histórico de cada venda via exportação oficial/comprovação, taxa 5000 aprovada e validade; não usar nomes como chave. As vendas com crédito inconsistente não são habilitadas. Conciliação assinada pelo gestor e itens reais em revisão antes do piloto.
2. Rodar testes em dev/auth/Chrome com aprovação do gestor, recepção, abertura de agenda protegida, seleção, comanda pura/mista, pagamento split, concorrência, falha de checkout, reexecução, estorno autorizado e visualização de comissão de pacote. Atualizar listagens de saldo para mostrar consumo/estorno, evitando posição importada desatualizada; UI não deve habilitar resgate enquanto interna/consultiva.
3. Aplicar migrations aditivas somente após backup/autorização; código novo consulta tabelas 0021/0022 também para verificar invariantes de checkout/estorno/fiscal, portanto DDL antes do deploy. Atualizar snapshots protegidos e backup dos importadores de delta para novas tabelas antes da ativação. Não fazer rollback DDL com movimentos/versões de alocação; usar reconciliação.
4. Aguardar confirmação de fluxo fiscal (tratamento prestação de serviço pré-paga e estoque), abertura de agenda legado e UX, além de aprovação específica de ativação. `KB_PACKAGE_REDEMPTION_PILOT` e `KB_PACKAGE_REDEMPTION_SCOPE` ausentes/fora da unidade mantêm o piloto OFF; nenhuma variável de produção foi alterada. Não fazer emissão fiscal real no teste.

Testes sintéticos exercem serviço real do fechamento (zero, misto split, taxa avulsa 60% mas comissão pacote 50%, executor A/B, heterogêneo e retenção por crédito, concorrência, rollback e estorno liquidada), além de regressão financeira, fiscal e comissões. Não foram utilizados dados reais, não houve deploy, DDL ou resgate de produção.
