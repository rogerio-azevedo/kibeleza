# 04 — Migração assistida do AppBeleza (depois dos cadastros)

**Status:** preparação de exportação autorizada por Rogério em 30/12/2026 às 22h25, em paralelo aos planos 04F/04G. A importação real e o cutover permanecem adiados até homologação operacional e autorização específica. O nome original do arquivo permanece para preservar referências.

A UI do legado oferece Excel na listagem de clientes. Confirmar formatos e disponibilidade de exportação para profissionais, serviços e horários pela interface oficial, sem engenharia reversa, scraping não autorizado, credenciais ou acesso por trás do sistema. Se algum dado não tiver exportação, negociar meio oficial ou captura manual controlada de metadados necessários; não presumir que histórico completo está disponível.

## Fluxo de importação
1. Exportação explícita autorizada do arquivo, armazenamento temporário protegido, cabeçalhos e tipos verificados, sem enviar dados pessoais a terceiros. Usar amostra fictícia/anonimizada para desenvolver. Definir mapeamento origem→destino por versão; preservar `legacyExternalId` quando presente e origem do registro.
2. Staging isolado por organização/unidade, preview de colunas, total, válidos/inválidos, duplicidades e conflitos. Normalizar celular/e-mail e datas com fuso/formato; CPF/telefone como texto para não perder zeros; rejeitar valores inválidos sem descartar silenciosamente. Não inferir um login para cada cliente. Nunca combinar registros de clientes apenas pelo nome.
3. Revisão de conflitos: decidir criar, vincular ou ignorar; importação idempotente com hash/lote/ID do registro, transação por lote, logs de erros, rollback definido e sem alterar origem. Exigir confirmação humana antes de gravação real, testar reprocessamento e encerramento de lote. Backup e relatório de reconciliação pré/pós; preservar dados de outros tenants.
4. Sequência: profissionais/equipe e clientes; categorias/serviços; relações profissional-serviço; horários/exceções se exportáveis. Contas de acesso são convites novos, nunca importação de senha. Histórico de atendimentos/comandas, pagamentos e demais movimentos faz parte do escopo de preservação integral abaixo; transição operacional só após reconciliação e homologação.

## Aceite
CSV/XLSX representativos sintéticos (acentos, telefone compartilhado, vazios, datas e IDs duplicados), preview sem escrita, conflito revisado, repetição zero duplicação, falha parcial recuperável, exclusão de staging/resto de dados conforme política de retenção; controles de acesso e auditoria. PG descartável, contagem reconciliada, rollback, controles de arquivo/tamanho, lint/typecheck/build. Solicitar autorização específica antes de qualquer importação real ou cutover.

## Preservação integral do histórico — decisão de 30/12/2026

Objetivo: manter a história desde o primeiro cliente e a primeira comanda, não apenas o cadastro atual. Antecipar o levantamento e as exportações oficiais do AppBeleza; não alterar o sistema em uso, nem carregar dados reais no banco de desenvolvimento, produção ou serviços de terceiros nesta etapa.

### Inventário e captura
- Clientes ativos/inativos, datas de criação, IDs legados, contatos e histórico autorizado; profissionais atuais/antigos, serviços, categorias, preços, horários e vínculos. Sem senhas, tokens ou segredos.
- Agendamentos passados e futuros (inclusive cancelados/no-show), comandas abertas/fechadas/canceladas, itens de serviço/produto, responsáveis, descontos, acréscimos, valores históricos, recebimentos parcelados e estornos.
- Produtos e estoque, entradas/saídas e ajustes, contas a pagar/receber, caixa, saldos, formas de pagamento, comissões históricas/pagas/pendentes, pacotes/créditos/saldos e documentos fiscais emitidos (quando exportáveis). Preservar vínculos e referências sem reemitir notas, repetir pagamentos, baixar estoques ou reapurar comissões.
- Examinar filtros/relatórios da interface; exportar em intervalos consecutivos não sobrepostos quando necessário, incluindo inativos/cancelados. Registrar limites de datas, paginação, filtros, formato, contagem e totais por período/status. Não presumir que exportação de resumo contém linhas detalhadas; listar lacunas e buscar exportação oficial completa junto ao fornecedor se necessário (sem contato externo sem aprovação).

### Organização local e segurança
- `data/raw/`: arquivo original intacto, nome de entidade + intervalo + data da extração, SHA-256, manifesto de origem, formato e filtros. Nunca sobrescrever uma captura anterior.
- `data/staging/`: transformação local reversível, ID legado preservado, data e timezone normalizados, valores em centavos/decimal exato, campos ausentes explicitamente nulos e registro de conflitos. Não inventar IDs de origem.
- `data/reports/`: catálogo de arquivos, contagens, datas mínima/máxima, totais em centavos, registros órfãos, conflitos, reconciliação; não incluir PII desnecessária em relatórios.
- `data/` fora do Git e de qualquer pacote de deploy, diretórios privados e arquivos com acesso restrito; nenhuma publicação ou upload de dados reais. Não expor no diretório público do Next nem usar em fixtures. Manter cópia de segurança protegida sob controle do salão; analisar dados reais localmente e desenvolver com amostras sintéticas.

### Validação e corte futuro
1. Construir catálogo de cobertura por entidade/ano, verificar primeiro e último registro, IDs únicos, lacunas, cardinalidade e chaves de relacionamento. Confrontar totais mensais de comandas, pagamentos, descontos, estornos, comissões e movimentos com relatórios do legado. Conservar cada original mesmo que o destino ainda não suporte um campo.
2. Implementar staging e importador idempotente após estabilização das entidades 04A–04G. Histórico fechado entra como fato histórico, não como novas operações comerciais/fiscais. Comandas e recebíveis abertos têm fluxo específico e regras verificadas; nunca recalcular valores históricos pelas tabelas atuais.
3. Fazer ensaio com dados sintéticos, depois dry-run local e reconciliação mediante aprovação do uso dos dados reais. Só considerar o histórico integral quando todas as fontes e lacunas estiverem explicitamente reconciliadas.
4. O salão continua operando no legado. Captura inicial não é definitiva: efetuar delta final por ID/data ou reexportar e conciliar antes de cutover com janela de transição; preservar backup e plano de retorno.
