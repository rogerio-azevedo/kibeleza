# Ki Beleza — planos e ordem de execução

**Status inicial:** projeto Next 16.5.3 + React 19.3.1 + Tailwind 4.3.3, sem domínio de negócio implementado (30/12/2026). Pasta de desenvolvimento `kibeleza`. Nome exibido: Ki Beleza, grafia confirmada pelo Rogério: Ki Beleza.

**Meta:** primeiro a fundação cadastral e a experiência operacional. BI, CRM inteligente, campanhas e MCP serão fases posteriores, sobre fatos confiáveis.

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
| 4 | [Migração assistida](04-migracao-legado.md) | 2, 3 e 3B estáveis | importação controlada, preview e auditoria |

Cada plano deve ser implementado em fatias revisáveis, testes unitários e de integração, PostgreSQL descartável, lint, typecheck, build e teste real desktop/mobile. Marcar concluído só após homologação da entrada real. Nada de publicar, migrar banco real, exportar planilhas pessoais ou criar contas reais sem autorização específica. Um aceite de plano não é aceite de produção.

## Decisões a confirmar antes do código
- Logotipo final e paleta proposta no design system.
- Driver compatível; Better Auth, PostgreSQL/Neon, Drizzle e Vercel já decididos. Não presumir credenciais do Face2Go.
- Definir se gestores do Escovato podem operar mais de uma unidade e quais funções precisam ver remuneração/comissão; o modelo deve suportar expansão sem criar permissões desnecessárias.
- Regras realistas de agendamento (encaixes autorizados, intervalos e serviços simultâneos), a confirmar na próxima fase, não antecipar a implementação.
