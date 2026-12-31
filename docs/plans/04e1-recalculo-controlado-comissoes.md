# 04E.1 — Recálculo controlado de comissões

**Objetivo:** quando a gestão modifica uma regra, recalcular valores elegíveis de um período escolhido (com possibilidade de filtrar por profissional ou serviço) sem reabrir fechamentos, produzir nova receita ou pagar comissões de novo. A alteração de regra isolada continua sem efeito retroativo.

## Fase entregue (candidato local)

- Menu Comissões → Recalcular comissões; escolha do intervalo de até 31 dias e do profissional/serviço (ou todos da unidade), além da **data de vigência da regra**, obrigatória e independente da data em que o serviço foi realizado. Datas futuras e mais de 1.000 lançamentos exigem outro filtro.
- Prévia exata, sem gravação, com a regra anterior/proposta, valores e diferença por lançamento; listagem também das retenções, contando resultados elegíveis, inalterados e protegidos. Total comparativo soma somente alterações. O usuário deve escrever RECALCULAR e informar motivo.
- Somente `operations:view` + `commissions:view_all` + `commissions:adjust` no contexto da organização/unidade. IDs são filtros, jamais concedem contexto. O POST exige sessão e as permissões novamente tanto na prévia quanto na confirmação.
- Usa o motor de precedência vigente: profissional+serviço, serviço, profissional, organização; nenhuma soma de taxas. Base original do atendimento conservada (quantidade, valor bruto, descontos, rateios de desconto e taxas); política de base segue regra vigente na data explicitamente escolhida. Centavos inteiros.
- Modifica exclusivamente o original não repassado, `due`, totalmente reconhecido, política original `on_close`, de comanda cliente fechada e serviço executado, com base consistente, sem ajuste/estorno. Sem regra vigente não vira zero. Zero explícito mantém o comportamento do motor. Valores iguais não são regravados.
- Legado (inclusive marcado como quitado), pendente de conciliação, previsão/recebimento, comanda interna, estorno, repasse, ajustes e inconsistências não mudam. As retenções têm motivo. Não cria dívida a partir de histórico. Gorjetas separadas intactas.
- Antes de atualizar um original aberto, conserva todos os campos de cálculo anteriores e posteriores, regra/versão, data, motivo, responsável e identificador de lote em evento de auditoria transacional. Campos de origem não são regravados. Não se usa ajuste avulso separado porque hoje o motor de estorno opera sobre o original e o repasse pode escolher lançamentos separadamente; um delta solto seria risco contábil. Nenhuma migração/esquema necessário.
- Confirmação calcula de novo em transação serializável, bloqueia comandas e lançamentos, regras/configurações; checksum vincula filtros, usuário, unidade e valores/snapshots. Qualquer divergência exige nova prévia (409), inclusive repasse concorrente. Auditoria do lote permite retry sem duplicar efeitos. Auditar antes/depois e gravar resultado são atômicos. Erro reverte lote inteiro.
- Não gera movimento financeiro, caixa, faturamento, estoque, fiscal nem integrações. O fluxo de estorno posterior usa o valor operacional efetivamente recalculado.

## Gate de operação concorrente

O repasse exige para cada ID selecionado o valor em centavos e a versão opaca exibida no relatório. O formulário congela os dados exibidos ao abrir a folha; no servidor, os registros são bloqueados e todos os IDs/valores/versões são comparados antes de criar a baixa. Alteração ou recálculo concorrente retorna 409 e requer atualizar e selecionar novamente. Clientes antigos sem prova recebem 409 amigável (nunca a baixa com valores inesperados); clientes da API devem ler o relatório atualizado e enviar `expectedEntries` / `expectedTips` com `id`, `amountCents` e `version` (do campo `payoutVersion`). Um conjunto não selecionado pode omitir sua lista ou enviá-la vazia. Baixas pagas não mudam.

## Fase futura — conciliação e ajuste

- Diagnóstico separado de comissões legadas e liquidadas com base histórica certificada e, se desejado, estimativa de diferença apenas informativa (não altera status). Nunca interpretar flag antiga como dívida.
- Para corrigir uma folha paga, exigir folha/repasse de referência, motivo, autorização e ajuste compensatório independente; registrar crédito/débito específico, não editar lançamento quitado. Validar reflexo no repasse, estorno, reconhecimento e reconciliação antes de ativar.
- Cobrir reconhecimento por recebimento parcial com cálculo proporcional explícito e congelamento de valor esperado. A primeira fase retém esses casos mesmo que inteiramente recebidos; validação de todas as transições antes de expandir.
- Interface de consulta aos lotes/auditoria detalhada e eventual reversão controlada com nova prévia, nunca remoção de registros de auditoria.

## Validação

Testar rota real com sessão e funções da unidade, prévia read-only, mudança 40→60% com descontos, filtro profissional/serviço, regra alterada depois da prévia, duas confirmações concorrentes, repetição idempotente, repasse concorrente, ajustes/legado/previsão/estorno preservados, estorno posterior e comparação de gorjetas/repasses intactos. Dados e banco descartáveis; nenhuma publicação ou operação real.
