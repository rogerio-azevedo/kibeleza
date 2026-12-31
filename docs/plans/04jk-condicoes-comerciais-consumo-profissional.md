# 04JK — Condições comerciais, consumo profissional e acerto quinzenal

**Contrato de negócio aprovado para desenvolvimento e homologação isolada.** Este documento unifica as frentes 04K e 04J. Não constitui aprovação de migração ou publicação em produção, lançamento financeiro, ajuste de dados reais ou habilitação de benefícios. A frente 04I (reabertura de comanda fechada) é separada.

## Ordem obrigatória de execução

1. [04K — Condições comerciais por cliente](04k-condicoes-comerciais-cliente.md): primeiro o contrato de preços e comissão, versão/snapshot, autorização, cálculo e revalidação do checkout, com flags OFF por padrão. Reutilizar esse motor; não implementar descontos duas vezes.
2. [04J — Consumo profissional e acerto quinzenal](04j-consumo-profissional-acerto-quinzena.md): após estabilizar o núcleo 04K, integrar Cliente | Profissional na agenda/comanda, desconto do consumidor profissional, comissão normal do executor, pagamento real ou débito a descontar e, por último, conta-corrente, adiantamentos parcelados e acerto quinzenal.
3. Conciliação histórica somente por procedimento próprio aprovado, sem inventar movimentações financeiras ou presumir quitações. Conciliação bancária permanece uma frente posterior.
4. QA integrado, desktop/mobile, PostgreSQL descartável e regressões completas. Manter recursos desativados para dados reais até aprovação específica; documentar limitações honestamente.

## Checkpoints para o agente responsável

- A: revisar a base atual, contratos de agenda/comanda/checkout, preço e comissões; planejar modelo versionado e dependências com 04H/04I/portal. Não reservar migration sem conferir a sequência atual e evitar conflito com outros agentes.
- B: entregar 04K (testes de quatro combinações e bloqueios de regra indeterminada); revisão de UI e motor por item, sem alterar comportamento padrão.
- C: entregar 04J operacional (agenda, comanda, pagamento/débito), depois conta-corrente e parcelas; demonstrativos e amortizações idempotentes.
- D: integração e regressões, relatório de testes, riscos/decisões, plano de migração e autorização antes de publicar. Nunca testar com clientes, pagamentos ou notas reais.

**Prioridade:** uma implementação coordenada em worktree isolada, com commits revisáveis e o mesmo resolvedor para condições comerciais. Preservar trabalho paralelo e histórico; não misturar operação e migração.
