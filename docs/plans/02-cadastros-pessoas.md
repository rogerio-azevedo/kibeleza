# 02 — Cadastros: equipe, profissionais e clientes

**Status:** proposta inicial; depende do plano 01.

## Modelo
A experiência do AppBeleza confirma que recepção precisa cadastrar cliente rapidamente e profissional precisa de dados operacionais distintos. Uma pessoa pode acumular funções sem duplicar login. `Person` representa a pessoa; recomendação: identidade operacional escopada por organização, associável a Account somente com vínculo explícito (evitar resolver identidade de clientes de tenants distintos por telefone). `StaffMembership` relaciona pessoa à unidade com função operacional e estado; `ProfessionalProfile` possui nome de exibição, foto opcional, status de atendimento/agendamento e vínculo(s) à unidade; `CustomerProfile` pertence à organização, podendo atender em múltiplas unidades permitidas, sem conta obrigatória. Uma pessoa pode ser cliente e profissional; isso não concede permissões. Documentos/contatos são opcionais conforme finalidade, salvo os dados mínimos definidos. Histórico/auditoria de mudança de atributos e inativação, sem excluir vínculos com atendimentos antigos.

### Clientes (recepção)
- Criação rápida: nome e celular (validação e normalização E.164, país); e-mail opcional canonizado; CPF/documento, aniversário, origem/indicação, contato alternativo, foto, observações e endereço opcionais. Não exigir RG, sexo ou endereço sem razão operacional; manter apenas os campos úteis e autorizados. Consentimentos de comunicação e preferências separados do cadastro; opt-out e origem da coleta rastreáveis.
- Pesquisa por nome/celular/identificador; aviso de duplicidade com revisão humana, nunca mesclar automaticamente por telefone compartilhado nem expor contas de outras organizações. Inativar e restaurar; lista paginada com status, filtros e acessibilidade. Histórico de atendimentos/serviços/posts futuros ainda não inventado.
- Indicação por profissional é relação opcional: registrar origem/data/profissional com histórico; adicional de comissão será regra no módulo financeiro futuro, não valor calculado fictício agora. Fidelidade/pontos futuros.

### Equipe e profissionais
- Dados de pessoa, nome de exibição/apelido, contatos, endereço quando necessário, status e relação com unidade. Distinção entre gestor/recepcionista, profissional atendente e profissional que também gerencia. Não criar senha de terceiros manualmente: convite próprio de acesso do plano 01. Profissional que não tem login continua elegível à agenda quando ativo.
- Campos de disponibilidade pública/agendamento e apresentação podem ser opt-ins separados, não substituir vínculo/role. Serviços e horários do plano 03. Remuneração/comissão com visibilidade restrita e mecanismo próprio futuro; não misturar com autorização técnica.
- Listas de clientes, equipe e profissionais com busca, filtros, ações claras, detalhes em seções e cards responsivos. Edição evita duplicar pessoa ou sobrescrever alterações concorrentes. Audit trail com dados mínimos.

## Testes e critérios
Cadastro rápido em menos etapas, validação de nome/telefone, telefone formatado/normalizado, e-mail/documento opcionais válidos, duplicidade/mesclagem com revisão, edição concorrente, inativação preservando história, zero exposição entre organizações. Recepcionista cadastra cliente sem conta; profissional sem login aparece na lista; gestor também atende sem duplicação; convite para login existente vincula somente escopo permitido. Verificar SSR, API, formulários desktop/mobile, acessibilidade/foco/erro, TSC/lint/build, PG descartável. Nenhum dado real ou migração de legado ainda.
