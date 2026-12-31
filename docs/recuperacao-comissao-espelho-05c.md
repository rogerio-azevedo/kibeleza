# Correção de realização automática e recuperação pontual de comissão (05C)

Regra confirmada: marcar a realização antecipadamente é opcional. O fechamento bem-sucedido da comanda confirma a execução de todos os serviços ativos faturados, inclusive avulsos e os vinculados à agenda. A flag `service_performed` é promovida na mesma transação antes dos hooks de comissão/estoque; pagamentos inválidos e falhas revertam todas as alterações. Itens removidos, produtos e gorjetas não recebem a flag. Serviços vinculados a agendamento cancelado ou ausente bloqueiam fechamento até revisão, sem inferência. O fechamento idempotente retorna sem repetir auditoria, caixa, comissão, estoque ou fiscal. Não altera agendamentos históricos.

## Recuperação restrita de fechamento anterior com flag false

**Retirada da operação diária por decisão do proprietário.** A ação em Comandas e a rota POST pontual foram removidas; a correção de realização no fechamento, recálculo geral de comissões, lançamentos e auditoria permanecem. O serviço abaixo fica exclusivamente como núcleo administrativo interno testado, sem entrada HTTP/UI e sem uso em lote. Caso extraordinário exige revisão/autorizações específicas.

Prévia sem escrita:

```json
{"operation":"preview","expectedLegacyCommandCode":"123","expectedLegacyItemCode":"456","expectedDate":"2026-12-31","expectedCents":37500}
```

Confirmação explícita (preencher digest exato da prévia):

```json
{"operation":"apply","expectedLegacyCommandCode":"123","expectedLegacyItemCode":"456","expectedDate":"2026-12-31","expectedCents":37500,"previewDigest":"<digest>","confirmation":"RECUPERAR_COMISSAO","reason":"Motivo documentado e aprovado"}
```

Permissões obrigatórias `commissions:adjust`, `commissions:view_all`, `commands:manage` na mesma unidade. Escopo propositadamente estreito: 1 comanda operacional espelhada fechada e não estornada, 1 serviço ativo flag false, agenda concluída e IDs/tenant/serviço/profissional/cliente consistentes, sem pacote, mapeamentos de corte aprovados, nenhum lançamento de comissão ou gorjeta existente, pagamentos confirmados cobrindo total. Data da regra = fechamento real na unidade, política on_close e regra pertinente sem alteração posterior ao fechamento; valor calculado precisa coincidir exatamente com valor esperado. Caso contrário, reter para revisão; nunca recomputar automaticamente regras atuais ou histórico pago.

A transação serializável bloqueia os registros de evidência, compara hash de prévia, corrige apenas a flag do item e gera o original ausente usando o hook de comissão (exclusivamente). Reconfere valor, regra e status due antes do commit, regista auditoria com item, IDs legados, regra/versão, data, valor, motivo e ator; nova chamada com o mesmo digest retorna já aplicado. Não usa checkout, não muda estado da comanda, não repete pagamentos/parcelas/recebíveis nem estoque/fiscal, não libera saldo de pacote, não altera legado. Não habilitar reparos em série; requer decisão individual e verificação pós-operação.

## Verificação da retirada
QA local descartável: regressão 29/29 em 10 suítes (comandas, financeiro, comissões, migrações), typecheck, lint e build. Chrome headless, perfil e dados sintéticos: login e detalhe protegido de duas comandas fechadas (uma candidata à antiga ação, outra com comissão existente), desktop 1280px e mobile 390px. A ação não existe em nenhuma; POST autenticado anterior responde 404, página geral de Comissões continua acessível. Banco pós-navegação preservou comissão existente de R$5, dois pagamentos/recebimentos e a flag da comanda histórica sem reparo (nenhuma mutação de comissões/estoque/fiscal). Nenhum dado real ou publicação.
