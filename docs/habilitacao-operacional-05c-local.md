# Habilitação operacional pós-05C — homologação exclusivamente local

A 05C importa jornadas, habilitações e referências, mas preserva `accepts_bookings = false` e `bookable = false`. Isto é deliberado. Para habilitar o salão na virada, o responsável precisa revisar pessoas e serviços reais. Não existe classificação estrutural de "serviço interno" no catálogo atual. Não presumir que todo cadastro ativo seja serviço de atendimento.

## Alternativas existentes

- **Equipe → detalhe → Aceita agendamentos** (switch individual, auditado).
- **Serviços → editar → Agendável** (switch individual, auditado).
- **Serviços → disponibilidade/profissionais** permite ajustar as habilitações e horários.

Esses fluxos são suficientes para corrigir casos pontuais, mas não têm seleção em massa nem validação conjunta dos pares. Para ~17 profissionais e ~125 serviços, prefiro revisão única do catálogo e preparação de uma seleção explícita, com relatório e confirmação. A ferramenta abaixo é **somente para ensaio local**; não autoriza habilitação em produção. Uma futura UI em lote deve reutilizar as verificações e exigir permissões de Equipe e Serviços do operador autenticado, com relatório por unidade e auditoria de ator.

## Preparar e ensaiar

Pré-requisitos: cópia descartável do catálogo 05A/05C, expediente da unidade **configurado/confirmado**, jornadas e vínculos carregados; banco em 127.0.0.1 cujo nome contém test, ensaio ou disposable. Não usar túnel ou URL de produção; nenhuma conexão remota é aceita. A seleção é limitada a organização ativa com uma única unidade ativa: os switches atuais são globais da organização, não por unidade. Para multiunidade, usar procedimento supervisionado ou desenvolver escopo próprio.

Catalogar (privado; arquivo local 0600 sem sobrescrever, stdout só agregados):

```bash
npm run activate:05c:local -- --mode catalog --org <slug> --location <slug> \
  --org-id <uuid> --location-id <uuid> --activation-date 2027-01-04 \
  --output-file <novo-catalogo-privado.json>
```

O catálogo lista UUIDs, nomes operacionais, cargo, status, pares com jornada/habilitação compatíveis e **todos os serviços inicialmente como hold**. Revise com a gestão; não marque como atendimento por mera heurística. Rótulos explicitamente internos são veto conservador adicional, mas ausência de rótulo não significa que seja atendimento. Construa um JSON de seleção com IDs reais do **ambiente local**, por exemplo:

```json
{
  "professionalIds": ["11111111-1111-4111-8111-111111111111"],
  "reviewedServices": [
    {"id": "22222222-2222-4222-8222-222222222222", "classification": "customer_service"},
    {"id": "33333333-3333-4333-8333-333333333333", "classification": "internal"},
    {"id": "44444444-4444-4444-8444-444444444444", "classification": "hold"}
  ]
}
```

Somente IDs explicitamente selecionados de profissionais e serviços classificados `customer_service` poderão ser ativados. Ausentes, internos e hold nunca recebem ativação automática. A classificação humana é necessária justamente porque não há campo de domínio para distinguir serviços internos; o operador deve usar os dados de origem e a validação da gestão. Não escolher "todos" e não inferir pela quantidade 125/126. A estrutura também rejeita selecionado inativo, profissional sem vínculo/agenda e serviço sem par viável, mesmo que a seleção o tenha aprovado.

```bash
npm run activate:05c:local -- --mode preview --org <slug> --location <slug> \
  --org-id <uuid> --location-id <uuid> --activation-date 2027-01-04 \
  --selection <selecao-revisada.json> --output-file <novo-relatorio-privado.json>
```

A prévia é read-only. Verifica os próximos sete dias da data de virada: vigência da jornada, interseção com horários da unidade, bloqueios e duração efetiva específica do vínculo ativo. Não promete horário desocupado e não altera validação de agendamento; slots e reservas continuam passando pelo motor normal (incluindo conflitos). Nenhuma flag fora da seleção é modificada. Se houver flags previamente ativas fora da seleção, revisar manualmente; o comando não desativa ou reclassifica ninguém. Qualquer erro é NO-GO.

Após conferir o resumo, executar apenas no banco descartável, repetir os mesmos parâmetros (exceto output-file) e alterar modo:

```bash
npm run activate:05c:local -- --mode apply --org <slug> --location <slug> \
  --org-id <uuid> --location-id <uuid> --activation-date 2027-01-04 \
  --selection <selecao-revisada.json> --confirm-local-write --approve-checksum <checksum>
```

O checksum vincula seleção, data, destino e estado dos dados; drift bloqueia. O apply valida tudo novamente em transação serializável e locks breves. Alterações restringem-se às duas flags, versões/timestamps e auditoria por UUID alterado com checksum, sem ator autenticado (CLI local de homologação). Nenhum outro registro, comissão, comanda, pagamento ou estoque é criado. Confirmar agendamento válido com profissional selecionado e rejeição normal de não selecionado.

**Próximo passo de produção:** após revisão real do catálogo de origem e confirmação explícita dos IDs do tenant real, planejar a ativação por meio da UI autenticada ou executor dedicado com o mesmo nível de segurança da 05C de produção. Não reutilizar os UUIDs de desenvolvimento, não adaptar o guard local e não promover a prévia como uma execução em produção.
