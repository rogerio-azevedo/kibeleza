# Ki Beleza — planos e ordem de execução

**Status inicial:** projeto Next 16.5.3 + React 19.3.1 + Tailwind 4.3.3, sem domínio de negócio implementado (30/12/2026). Pasta de desenvolvimento `kibeleza`. Nome exibido: Ki Beleza, grafia confirmada pelo Rogério: Ki Beleza.

**Meta:** primeiro a fundação cadastral e a experiência operacional. BI, CRM inteligente, campanhas e MCP serão fases posteriores, sobre fatos confiáveis. Decisão de Rogério (30/12/2026, 19h52): adiar migração até concluir atendimento, comanda, pagamentos, caixa/contas e comissões; usar dados de demonstração.

## Evidência observada no AppBeleza (somente leitura)
- Clientes: nome e celular obrigatórios; e-mail, CPF/documento, nascimento, origem, telefone secundário, RG, sexo, foto, observações, endereço opcional. Indicação por profissional e adicional de comissão aparecem como vínculo separado. Lista com ativos/removidos, busca, exportação Excel/PDF e indicação de login/pontos. Não foram exportados registros nem copiados dados pessoais nesta descoberta.
- Profissionais: dados pessoais, gestor como atributo no legado, nome/e-mail/celular, apelido, foto e disponibilidade no app/apresentação. Abas de serviços, horário de trabalho, dados do usuário e endereço; login separado no formulário legado. Nossa solução não fará todo profissional ser automaticamente usuário nem gestor.
- Agenda: dia/semana/mês, profissionais em colunas, grade de quinze minutos, expedientes de cada profissional, pausas, bloqueios e encaixes; serviços vinculados a horários. Há lista de espera e horários disponíveis. Comandas são etapa futura.
- Face2Go: identidade e autorização contextual, sidebar, contexto na URL e UI semântica foram referências. Não importar regras de acesso físico, clientes de outro produto ou configurações de produção.

## Sequência e gates

Referência mandatória para todas as etapas: [Stack e diretrizes técnicas](../stack-tecnologica.md).
| Etapa | Documento | Dependência | Entrega |
|---|---|---|---|
| 0 | [Design System](../design-system.md) | nenhuma | tokens, shell e componentes base |
| 1 | [Fundação: autenticação e contexto](01-fundacao-autenticacao-contextos.md) | 0 (pode começar em paralelo no domínio) | sessão, fluxo de convite, organização/unidade, vínculos e autorização |
| 1B | [Administração da plataforma e provisionamento](01b-superadmin-provisionamento-saloes.md) | 1 | superadmin cria salões e convida proprietários, gestão delegada por tenant |
| 2 | [Cadastros de pessoas](02-cadastros-pessoas.md) | 1 | equipe, profissionais, clientes e vínculo contextual |
| 2B | [Equipe, profissionais e perfis de acesso](02b-equipe-perfis-acesso.md) | 2A | cadastro operacional e perfis personalizáveis por salão |
| 3 | [Serviços e disponibilidade](03-servicos-disponibilidade.md) | 2B | serviço, habilitação por profissional, agenda de trabalho e exceções |
| 3B | [Agendamento e primeiro checkpoint operacional](03b-agendamento-checkpoint-operacional.md) | 2B e 3 | agenda funcional, seed fictício e recepcionista de teste em desenvolvimento |
| 4A | [Comandas e atendimento](04a-comandas-atendimento.md) | 3B | abertura pela agenda ou avulsa, itens, descontos, gorjetas e histórico |
| 4B | [Configuração de pagamentos](04b-configuracao-pagamentos.md) | contrato 4A | meios, bandeiras, parcelas, troco, lançamento dividido |
| 4C | [Caixa e contas](04c-caixa-contas.md) | 4A, 4B | checkout transacional, caixa diário, contas a receber/pagar e conciliação manual |
| 4D | [Comissão padrão por serviço](04d-comissoes-servicos.md) | 4A, 4C | regras e apuração por item realizado |
| 4E | [Segmentação de comissão](04e-segmentacao-comissoes.md) | 4D | exceções por profissional e serviço, homologação do ciclo completo |
| 4F | [Produtos, estoque e integração com a comanda](04f-produtos-estoque.md) | 4A–4E (integração após checkpoint financeiro) | cadastro, entradas/saídas, venda/consumo, baixa e reconciliação |
| 4G | [Emissores e faturamento fiscal](04g-emissores-faturamento-fiscal.md) | 4A–4F | certificado A1, NFS-e, NFC-e/NF-e conforme operação, fila fiscal e retorno em tempo real |
| 4K | [Motor de condições comerciais especiais](04k-condicoes-comerciais-especiais.md) | 2A/2B, 4A–4E | desconto permanente (%) e somente comissão por pessoa com snapshots imutáveis e revalidação |
| 4J | [Consumo profissional e acerto quinzenal](04j-consumo-profissional-acerto-quinzenal.md) | 4K, 3B, 4A–4E | toggle Cliente/Profissional na agenda/comanda, quitação normal ou abatimento, adiantamentos parcelados e acerto quinzenal |
| 5 | [Preservação integral e migração assistida (antigo Plano 04)](04-migracao-legado.md) | preparação antecipada; importação real após homologação | exportações, preview, reconciliação e auditoria |
| 5A | [Migração dos dados base](05a-migracao-dados-base.md) | preparação paralela aos planos 4F/4G | clientes, profissionais e serviços; staging seguro e ensaio sintético |
| 5B (a detalhar) | Histórico integral | 5A + exportações detalhadas | agendamentos, comandas, itens, pagamentos, estoque, comissões, fiscal e delta final |
| 5C | [Virada operacional 04/01/2027](05c-virada-operacional-2027.md) | operação homologada e dados operacionais reconciliados | corte controlado, histórico fechado preservado para migração posterior |

Cada plano deve ser implementado em fatias revisáveis, testes unitários e de integração, PostgreSQL descartável, lint, typecheck, build e teste real desktop/mobile. Marcar concluído só após homologação da entrada real. Nada de publicar, migrar banco real, exportar planilhas pessoais ou criar contas reais sem autorização específica. Um aceite de plano não é aceite de produção.

## Decisões a confirmar antes do código
- Logotipo final e paleta proposta no design system.
- Driver compatível; Better Auth, PostgreSQL/Neon, Drizzle e Vercel já decididos. Não presumir credenciais do Face2Go.
- Definir se gestores do Escovato podem operar mais de uma unidade e quais funções precisam ver remuneração/comissão; o modelo deve suportar expansão sem criar permissões desnecessárias.
- Regras realistas de agendamento (encaixes autorizados, intervalos e serviços simultâneos), a confirmar na próxima fase, não antecipar a implementação.
