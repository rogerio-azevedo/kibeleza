# 04K — Condições comerciais por cliente

**Estado:** contrato funcional aprovado; implementação/homologação isolada conforme [04JK](04jk-condicoes-comerciais-consumo-profissional.md). Sem ativação de condições reais, alteração retroativa, execução fiscal ou publicação sem autorização específica.

## Regras funcionais

Duas condições independentes, desativadas por padrão, configuradas por cliente no contexto do tenant:

- **Desconto permanente**: percentual obrigatório ao habilitar; reduz automaticamente preço normal efetivo do serviço. Comissão do executor segue regra normal sobre o valor descontado, conforme a política vigente.
- **Somente comissão**: calcular a parcela correspondente à comissão normal efetiva do executor sobre o preço de serviço inicial. Cobrar essa parcela e atribuir **100% do valor cobrado** ao executor, sem reaplicar a taxa normal. O salão mantém R$0 da divisão do preço do serviço, antes de taxas/tributos.
- **Ambas**: calcular primeiro a comissão normal sobre o preço inicial, depois aplicar o desconto permanente sobre a parcela. Executor recebe 100% do valor final.

Exemplo sintético: preço R$100, comissão normal percentual 50%, desconto permanente 20%.

| Condição | Cliente paga | Executor | Salão antes de taxas/tributos |
| --- | ---: | ---: | ---: |
| Normal | R$100 | R$50 | R$50 |
| Só desconto | R$80 | R$40 | R$40 |
| Só comissão | R$50 | R$50 | R$0 |
| Ambas | R$40 | R$40 | R$0 |

Não hardcode 50% nem preços. Resolver preço comercial efetivo e regra normal existente por cliente, serviço, executor, vigência e quantidade, incluindo exceções e regras fixas/percentuais suportadas. Sem condição, manter fluxo existente. Para somente comissão, regra desconhecida, zero, inválida ou base indeterminada (p.ex. taxa futura ainda desconhecida) bloqueia o cálculo com mensagem explícita, sem fallback para preço público, 100% arbitrário ou zero. Valor final zero após desconto também bloqueia até existir regra aprovada para zero; não usar resgate de pacote para isso. Não prometer margem líquida zero.

## Modelagem, interface e autorização

- Ficha do cliente: dois controles independentes e percentual obrigatório quando ativo; preview claro. Configuração versionada por cliente/tenant, não pela identidade global. Default OFF também para cadastros existentes/migrados; sem concessão automática de benefícios. Permissão gerencial específica, escopo, versão, motivo e trilha de auditoria. Recepção consulta efeito, não altera condições sem permissão.
- Reutilizar componente de desconto no cadastro do profissional consumidor da 04J, sem duplicar pessoa como cliente. Condição somente comissão permanece OFF nesse fluxo.
- Motor único server-side reutilizável na agenda/comanda/checkout. Não confiar no preço/taxa do frontend. Usar resolvedor de comissão existente, com centavos inteiros, bps, conservação de totais e arredondamento canônico. Para somente comissão, guardar regra normal de referência e remuneração especial efetiva separadas; jamais mudar a regra global do profissional.
- Snapshot por item: preço normal efetivo, quantidade, executor, condição/versão, desconto percentual/monetário, regra/base/valor normal, ordem do cálculo, preço final e comissão final. Serviços mistos calculados individualmente por executor; mudanças de profissional/preço/condição revalidam o cálculo.
- Preview na agenda e comanda; ao fechar, revalidar no servidor dentro da transação. Diferenças exigem nova confirmação e conciliação explícita se houver pagamento lançado; não alterar valor já recebido em silêncio. Snapshot do fechamento e lançamento de comissão uma única vez por item/ciclo, com status prevista/devida conforme política aprovada; não efetuar pagamento. Histórico financeiro/fiscal/remuneratório passado imutável.
- Diferenciar desconto automático permanente e descontos manuais/globais, impedir reaplicação ou combinação não homologada. Em comanda mista, demonstrar itens elegíveis e não elegíveis. Produtos, pacotes/combos, gorjetas, taxas/tributos, descontos adicionais e tratamento fiscal não recebem efeito implícito; se combinação alterar base sem regra conhecida, bloquear antes de cobrar. Fiscal depende de configuração homologada; não presumir isenção ou emissão.

## Aceitação

1. Testes unitários das quatro combinações da tabela; percentuais inválidos, regra ausente/zero, resultado final zero, diferentes vigências/rateios, regras fixas, troca de executor, centavos não divisíveis.
2. Testes PG descartável/API: condições por tenant/cliente, perfil sem permissão rejeitado, flags OFF, múltiplos serviços com executores distintos, produto/pacote/gorjeta/taxa sem generalização; mudança após preview exige reconfirmação, desconto uma vez, checkout/pagamentos coerentes, retry/concorrrência sem comissão duplicada, snapshots passados intactos.
3. Homologação da ficha, agenda, comanda, checkout e visão de comissão em desktop/mobile. Cliente normal continua funcionando; regressão 04J. TypeScript/lint/build/regressões. Migrações versionadas e aprovação particular antes de configuração ou publicação real.

Não implementar tratamento de taxas/tributos por suposição, nem alterar benefícios ou comissões dos clientes reais.
