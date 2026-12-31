# 04 — Migração assistida do AppBeleza (depois dos cadastros)

**Status:** adiado por decisão de Rogério em 30/12/2026. Nenhuma exportação ou importação executada. Executar como próxima fase (5) somente após homologar o ciclo operacional dos planos 04A–04E e nova autorização de migração real. O nome original do arquivo permanece para preservar referências.

A UI do legado oferece Excel na listagem de clientes. Confirmar formatos e disponibilidade de exportação para profissionais, serviços e horários pela interface oficial, sem engenharia reversa, scraping não autorizado, credenciais ou acesso por trás do sistema. Se algum dado não tiver exportação, negociar meio oficial ou captura manual controlada de metadados necessários; não presumir que histórico completo está disponível.

## Fluxo de importação
1. Exportação explícita autorizada do arquivo, armazenamento temporário protegido, cabeçalhos e tipos verificados, sem enviar dados pessoais a terceiros. Usar amostra fictícia/anonimizada para desenvolver. Definir mapeamento origem→destino por versão; preservar `legacyExternalId` quando presente e origem do registro.
2. Staging isolado por organização/unidade, preview de colunas, total, válidos/inválidos, duplicidades e conflitos. Normalizar celular/e-mail e datas com fuso/formato; CPF/telefone como texto para não perder zeros; rejeitar valores inválidos sem descartar silenciosamente. Não inferir um login para cada cliente. Nunca combinar registros de clientes apenas pelo nome.
3. Revisão de conflitos: decidir criar, vincular ou ignorar; importação idempotente com hash/lote/ID do registro, transação por lote, logs de erros, rollback definido e sem alterar origem. Exigir confirmação humana antes de gravação real, testar reprocessamento e encerramento de lote. Backup e relatório de reconciliação pré/pós; preservar dados de outros tenants.
4. Sequência: profissionais/equipe e clientes; categorias/serviços; relações profissional-serviço; horários/exceções se exportáveis. Contas de acesso são convites novos, nunca importação de senha. Histórico de atendimentos/comandas e pagamentos ficam para planejamento posterior; transição operacional só após reconciliação e homologação.

## Aceite
CSV/XLSX representativos sintéticos (acentos, telefone compartilhado, vazios, datas e IDs duplicados), preview sem escrita, conflito revisado, repetição zero duplicação, falha parcial recuperável, exclusão de staging/resto de dados conforme política de retenção; controles de acesso e auditoria. PG descartável, contagem reconciliada, rollback, controles de arquivo/tamanho, lint/typecheck/build. Solicitar autorização específica antes de qualquer importação real ou cutover.
