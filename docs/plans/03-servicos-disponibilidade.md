# 03 — Serviços e disponibilidade de profissionais

**Status:** proposta inicial; depois do modelo de pessoas/contexto. Não implementar agenda completa nesta etapa.

## Catálogo de serviços
`ServiceCategory`, `Service` (nome, categoria, descrição, duração base em minutos, preço base opcional decimal/centavos, ativo, disponível para agendamento, histórico de alterações), `ProfessionalService` (profissional, unidade, serviço, ativo, duração/preço personalizados se autorizado). Habilitação N:N com unicidade e isolamento contextual. Um serviço pode ser executado por vários profissionais e durar tempo diferente por profissional. Não confundir recurso físico, profissional e serviço. Preservar preço/tempo do atendimento futuro por snapshot, não recalcular histórico a cada edição. Comissões, pacotes, estoque e regras de repasse têm planos posteriores; registrar necessidades não significa calcular agora.

## Disponibilidade
- Horário comercial da unidade: timezone IANA (`America/Cuiaba` no Escovato, configurável), dias e intervalos. Disponibilidade semanal do profissional: 0..N intervalos por dia (ex. 08–12 e 13–19); data de validade, evitar sobreposição e intervalos invertidos. Um profissional pode trabalhar em distintas unidades sem dupla alocação.
- Exceções em datas específicas: almoço variável, folga, férias, feriados, indisponibilidade temporária ou extensão/plantão autorizada. Separar horário recorrente de bloqueio/ausência; permitir vários intervalos, editar futuro sem reescrever passado. Bloqueio prevalece por padrão; encaixe futuro exige permissão, motivo e aviso explícito; nunca agendar em dois locais ao mesmo tempo sem regra aprovada.
- Uma função de disponibilidade recebe unidade, profissional, serviço(s), data e duração, intersecta horários/serviços e subtrai exceções; agenda futura subtrairá reservas confirmadas, com concorrência transacional. Armazenar instantes em UTC quando houver eventos por data; recorrência interpretada no fuso local. Não fixar grade de 15 minutos no dado: grade UI configurável, resolução em minutos para duração real.
- UI: editor semanal legível, copiar dia, remover intervalo, disponibilidade e exceções por profissional; preview por dia, sem criar atendimento real. Lista de profissionais por serviço e unidade. Validação no backend, não só no calendário.

## Aceite
Teste 08–12 e 13–19: pausa não disponível; serviço com 60 min não inicia às 11:30; bloqueio parcial, folga inteira, profissional indisponível ou serviço não habilitado; profissional em outra unidade, autorização de edição, histórico e timezone. Validação de preço/duração, inativação segura, filtros, concorrência e estado vazio. Playwright/Chrome desktop/mobile com dados fictícios, PG descartável, TSC/lint/build. A agenda futura pode usar grade por profissional, dia/semana/mês, encaixe e lista de espera; sem implementar nessa fatia.
