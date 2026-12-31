# 04J — Consumo profissional e acerto quinzenal

**Estado:** regras aprovadas para desenvolvimento após [04K](04k-condicoes-comerciais-cliente.md), sob coordenação [04JK](04jk-condicoes-comerciais-consumo-profissional.md). Sem alteração real, migração reservada, pagamento ou publicação sem aprovação específica.

## Base e objetivo

A migração 05B já prevê `professional_consumption` e `consumerProfessionalProfileId` (sem cliente associado). O fluxo atual de agenda e criação/checkout de comanda foi desenhado para cliente. O repasse manual registra comissões/gorjetas com seleção, versão e proteção contra duplicação; não possui conta-corrente de consumo e adiantamentos. Não simular consumo via cliente fictício, desconto genérico de comissão, PIX fictício ou mudança retroativa de remuneração.

## Agenda, comanda e preço interno

- Usar **mesma tela/fluxo** de agenda e comanda da recepção: seletor **Cliente | Profissional**, Cliente padrão. Ao alternar, listar equipe profissional ativa/habilitada da unidade. Identificar consumidor e executor separadamente, sem duplicar cadastro/pessoa. Sinalizar consumo profissional na agenda e na comanda. Agendamento sem execução não gera débito ou comissão.
- Selecionar serviço e executor qualificado, quantidade; preço normal por serviço/executor e reaproveitar condições comerciais da 04K: desconto permanente configurável pelo perfil do profissional consumidor no tenant. Default OFF, ativação explícita. Exemplo de configuração de salão: desconto 50%; não hardcode. **Somente comissão OFF** para profissionais.
- Executor recebe comissão normal sobre valor interno descontado, conforme regra aprovada. Exemplo sintético: serviço R$100, desconto 50% → consumidor paga R$50; comissão normal 50% → executor recebe R$25; salão R$25 antes de taxas/tributos. Outro exemplo: dois serviços de R$150 e R$37,50 já com preço interno somam R$187,50 de consumo, se ainda não quitados. Não calcular remuneração do consumidor por consumir.
- Snapshot de preço original, condição/versão, desconto, valor final, executor, regra e valor de comissão por item. Validar servidor, realizar serviço efetivo, reconciliar alterações e preservar histórico. Preço futuro não modifica itens fechados. Produto/gorjeta/pacote/ajuste extra/consumo próprio só sob regra explícita aplicável.

## Modalidades de pagamento no fechamento

Na mesma UI, profissional pode pagar por **PIX/cartão/dinheiro reais** ou **Descontar da comissão**:

- Pagamento efetivo pelas formas vigentes gera movimento real e recebíveis conforme meio; não gera débito de abatimento daquela parcela. Separar do faturamento gerencial de clientes. Não lançar pagamento duplo ou cobrar de novo o que foi efetivamente recebido.
- Descontar da comissão gera débito vinculado à origem de consumo e consumidor, e não recebimento bancário, entrada fictícia no caixa ou receível de cliente. Liquidar individualmente ou no acerto quinzenal, nunca ambos sobre mesmo valor. Combinação de modalidades requer imputação explícita e rastreável, sem mistura silenciosa.
- A comissão do executor segue regra normal sobre valor efetivamente descontado e política de reconhecimento vigente; registrar uma única vez, sem presumir taxa de adquirente na modalidade de abatimento/duplicar comissão legada. Se reconhecimento depende da quitação, modelar transição explícita. Cancelamento antes do fechamento zero efeito; estorno fechado compensatório com 04I.
- Separação gerencial não é isenção tributária. Tratamento fiscal depende de configuração e homologação pelo responsável fiscal/contábil; não disparar documento fiscal automaticamente por suposição.

## Conta-corrente, adiantamento e acerto

Ledger segregado por organização/unidade/profissional, origens imutáveis de consumo, adiantamento realmente pago, compensação parcial/total, reversão e ajuste autorizado. Identificador único da origem, data, competência, valor, saldo e trilha. Saldo em centavos = débitos válidos menos amortizações/reversões, nunca duplicar, sem confundir dívida, remuneração e caixa.

**Adiantamento parcelado por quinzena:** valor total, quantidade de parcelas, primeira quinzena, responsável e referência do pagamento real. Uma única saída efetiva (vincular movimento existente se já lançado), não nova saída a cada parcela. Parcelas em centavos, total conservado, última absorve diferença, atravessa mês/ano; ex.: R$600/3 = R$200 por quinzena. Rastrear saldo amortizado por parcela: R$200 previstos, R$120 abatidos, R$80 carregados sem recriar os R$200 da parcela seguinte. Antecipação/alteração autorizada com motivo e trilha. Nenhum desembolso fictício ou extrato inventado.

Tela Comissões → Acerto do profissional, quinzena 1–15 / 16–último dia do mês, no fuso da unidade. Prévia itemizada:

| Componente | Critério |
| --- | --- |
| Comissões devidas + gorjetas elegíveis | Excluir quitadas, apenas previstas e pendentes de conciliação |
| Ajustes autorizados | Separar dos débitos de consumo/adiantamento |
| Consumos em aberto | Referência, saldo e abatimento desta quinzena |
| Parcelas de adiantamentos | Cronograma, vencidas/atuais, amortizadas e abatimento |
| Líquido a repassar | Remuneração elegível − abatimentos aplicados, mínimo R$0 |
| Saldo restante | Carregar para próximo acerto, sem repasse negativo |

Exemplo sintético: R$500 elegíveis − consumo R$187,50 − parcela R$100 = R$212,50. Remuneração R$100, dívida R$187,50 → abater R$100, carregar R$87,50. Líquido zero é acerto sem pagamento, não transferência. Sem remuneração elegível, não criar repasse fictício nem dar baixa em dívida. Imputação/prioridade entre consumos/adiantamentos e elegibilidade de gorjetas explicitadas conforme regra aprovada, sem alterar salário/contratos por presunção.

Prévia no servidor com IDs, valor, versão/hash, saldo, competência; confirmar por gestor autorizado, referência do pagamento efetivo quando houver. Transação com locks determinísticos, validação tenant/unidade/profissional/versão/saldo, idempotência de cada origem e acerto. Conservar repasses originais; evoluir igualdade bruto/ajustes/abatimentos/líquido de forma retrocompatível e vínculos itemizados. Não reservar número de migration antes de integrar frentes paralelas. Se pagamento externo ocorreu e registro falhar, reconciliar referência antes de retry; nunca enviar pagamento automático. Reversão posterior apenas por compensador autorizado. Recepção lança consumo conforme permissão sem visualizar valores/remuneração de terceiros; gestão autoriza preço e acerto, profissional vê apenas próprio extrato se permitido. Auditoria de origem, operador, valores, motivos e referências sanitizadas.

## Conciliação histórica

Critério informado para o corte: até 15/12 inclusive quitado; 16–31/12 quinzena atual ainda não paga. Confirmar competência/contexto no procedimento de conciliação. Não é comprovante bancário. Preservar ID oficial de comanda/item, preço, consumidor e executor. `closed` não comprova quitação; `Pago` de comissão do executor não comprova abatimento do consumidor. Registros cancelados não debitam. Anteriores ao corte permanecem históricos, não gerar dívida ativa/novo repasse. Na atual, apenas consumos realizados, confirmados e ainda não descontados entram em saldo; abertos/divergentes ficam pendentes de revisão. Cruzar acertos reais, consumo, parcelas e adiantamentos, sem repetir débito ou promover `legacy_pending_reconciliation` automaticamente. Relatório somente leitura + mapeamento por IDs + ensaio idempotente antes de carga real aprovada. **Conciliação e extrato bancário histórico são frente posterior**, sem simular movimentos ou baixar banco.

## Checkpoints/QA

1. 04K núcleo de condições/versões/permissões, revisão schema atual da agenda/comanda/ciclos e consulta histórica.
2. 04J fluxo operacional: Cliente padrão, alternância segura, identidade única, consumidor/executor distintos, desconto configurado (ex. 50%) e remuneração no líquido; pagamento direto vs abatimento, baixa individual, cancelamento/estorno, não incrementar faturamento de clientes, nenhum caixa/recebível fictício.
3. Saldos/acerto: parcelas atravessando mês/ano, centavos não divisíveis, insuficiência/parcial, zero, saldo carregado, origens quitadas, conciliação e concorrência/retry/versionamento/rollback. Sem repasse negativo e dupla dedução. Histórico imutável.
4. Conciliação sintética de corte, origens pendentes/canceladas, idempotência 2×, nenhum efeito bancário artificial. Carga real só aprovação específica.
5. Homologação PG descartável + desktop/mobile (gestão, recepção, profissional), isolamento tenant/unidade e dados de terceiros, regressão cliente normal, typecheck/lint/build. Fiscal e pagamentos reais sob homologação apropriada. Feature OFF até publicação aprovada; nenhum teste com nota/pagamento/dados reais.
