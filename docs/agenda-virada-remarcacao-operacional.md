# Remarcações da agenda durante a virada

Após habilitar profissionais/serviços, um agendamento importado ainda pode ficar
protegido por uma referência comercial do AppBeleza. Isso não é falha do drag.
O card continua clicável e o cadeado informa que a remarcação está bloqueada.

Na operação de virada, uma exceção estreita permite ajustar um agendamento em
aberto/confirmado **no mesmo dia da origem**, somente quando:

- O código e o status **open** aparecem no snapshot atual autorizado
  `KB_CUTOVER_LEGACY_APPROVAL`, de organização/data/unidade exatas.
- O grupo passa a inspeção de adoção 05B/05C: IDs oficiais de todos os itens,
  preços válidos, cliente e unidade coerentes; nenhum pacote, comanda histórica
  ou operacional, vínculo anterior com item, mapeamento comercial ou documento
  fiscal associado.
- O operador tem permissão de gerenciar agenda e comandas. Profissional/serviço
  continuam sujeitos às flags agendáveis, vínculos e horários normais.
- Transferência exige preço efetivo igual ao valor original; ajuste no mesmo
  profissional conserva o preço original. O ajuste no legado não serve para
  transformar atendimento em encaixe nem alterar observações de origem.
- Os IDs de origem, código/item, cliente, serviço, preço, notas e classificação
  de encaixe não são reescritos. Somente o horário/duração, profissional e
  metadados de atualização mudam. A auditoria registra o slot e profissional
  anteriores e novos, o preço e a referência ao checksum do snapshot.

O servidor repete a inspeção dentro da transação, com o mesmo lock de importação
05B/abertura de comanda de corte antes de bloquear a linha do agendamento.
Mudança de data, preço divergente de outro profissional, conflito de horários,
origem closed/cancelled/indefinida, pacote ou vínculo comercial bloqueiam.

**O Ki Beleza não altera o AppBeleza.** Usar apenas se a gestão confirmou que
a comanda continua aberta de fato, com snapshot recente. Se o AppBeleza foi
alterado/fechado após a captura, suspenda a correção e atualize a aprovação antes
de voltar a operar. O histórico e os valores legados não são recalculados. Se
mais tarde a comanda for aberta no Ki Beleza, a adoção ainda exige todos os itens
do grupo e usará o executor operacional corrigido, com preço original, sem
emissão fiscal automática da origem legada.

Agendamentos locais e importados sem referência comercial seguem o fluxo normal
de remarcação. Agendamentos já vinculados a comanda não são liberados por esta
exceção; nem atendimentos completos, cancelados ou ausências.
