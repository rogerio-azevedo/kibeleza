# Virada 05C — habilitação de agenda de produção (execução assistida)

As flags `professional_profiles.accepts_bookings` e `services.bookable` estão
desligadas após importação por decisão de segurança. O quadro mostra os
eventos existentes em leitura, mas não permite agendar, arrastar ou redimensionar.
Não é necessário importar novamente ou mexer em dados históricos.

## Pré-condições

- Homologar **cada profissional e cada serviço** com o salão (não marcar todos
  como atendimento por inferência). Ativos, vínculo na unidade, jornadas e
  expediente confirmados, preço/duração efetivos, ao menos um par compatível.
- Serviços internos, removidos, sem classificação ou pendentes ficam OFF.
- Flags têm escopo global de organização; o executor recusa qualquer organização
  com mais de uma unidade cadastrada, inclusive unidade inativa. Para multiunidade
  desenvolver autorização própria por unidade; não usar este executor.
- Publicar antes a proteção de remarcação de agendamentos já associados a
  comanda/pacote ou referência comercial legada. Não abrir autorização de
  remarcação histórica para contornar um aviso.
- Confirme host **direto** Neon (sem pooler), banco, projeto e UUIDs exatos de
  organização/unidade no painel. Use conexão de produção controlada,
  `sslmode=verify-full`, fornecida via ambiente (não no comando, arquivo ou chat).
  O executor verifica também a migração 0019 exata e lotes 05B/05C aplicados.
- `--activation-date` revisa a janela de sete dias a partir dessa data; **não
  agenda uma execução futura**. O apply ativa imediatamente. Para habilitar o
  dia 31/12 revisar a partir de 31/12; para a virada 04/01 revisar 04/01.
- Após aprovação preparar backup restaurável recente, verificar integridade e
  restauração/listagem em ambiente isolado, calcular SHA-256 e registrar referência
  do procedimento. O executor verifica hash/recência do arquivo, mas não restaura
  ou verifica por conta própria que o backup é realmente restaurável.
- Planejar breve janela sem outras alterações administrativas, com operador
  disponível. Nenhum movimento de caixa, estoque, notas, comanda ou comissão
  deve ser criado.

## 1. Catálogo privado — somente leitura

```bash
npm run activate:05c:prod -- --mode catalog \
  --org <slug> --location <slug> --org-id <uuid> --location-id <uuid> \
  --expected-db-host <hostname-direto> --expected-db-name <banco> \
  --neon-project-id <projeto-confirmado> --activation-date 2027-01-04 \
  --output-file <novo-arquivo-privado.json>
```

Só agregados saem no terminal. O JSON privado 0600 (sem sobrescrever; fora do
Git) inclui UUIDs, nomes operacionais, status, cargo, preço/duração, candidatos
e pares viáveis. Todos os serviços começam `hold`; todo profissional começa
`selected:false`. Revisar explicitamente os UUIDs com Rogério/gestão.

```json
{
  "professionalIds": ["<uuid-profissional-confirmado>"],
  "reviewedServices": [
    {"id": "<uuid-servico-cliente>", "classification": "customer_service"},
    {"id": "<uuid-servico-interno>", "classification": "internal"},
    {"id": "<uuid-pendente>", "classification": "hold"}
  ]
}
```

Escopo da revisão: profissionais efetivamente atendentes (não administrativos,
sem jornada/vínculo, inativos), serviços de clientes reais (não consumo interno,
produtos ou serviços removidos), cada par serviço/profissional com duração
compatível com intervalos e exceções da unidade. Ausência de horário ou link
deve ser tratada na configuração de disponibilidade, não ativada no escuro.
O relatório considera intervalos potenciais, não vagas livres; o motor normal
ainda verifica reservas concorrentes.

## 2. Preflight — somente leitura + aprovação

Repita identidade/data, troque `--mode catalog --output-file` por:

```
--mode preflight --selection <revisao.json> --approval-file <novo-preflight.json> \
--backup-file <arquivo> --backup-sha256 <sha256> \
--backup-ref <referencia-procedimento> --backup-verified-at <UTC-ISO>
```

Saída: selecionados, excluídos/hold, pares viáveis, flags a atualizar,
bloqueadores e checksum. Requer **zero bloqueadores** e autorização expressa do
usuário vinculada ao checksum. Flags já ON fora da seleção bloqueiam (não
desativamos automaticamente). O relatório vincula o estado consultado,
identidade, data, backup, seleção, versão e timestamp de geração. Nenhuma
escrita no banco em catalog/preflight.

## 3. Aplicação, somente após autorização específica

Repita os mesmos parâmetros do preflight e use `--mode apply
--confirm-prod-write --approve-checksum <checksum-aprovado>`. O artefato e o
backup devem estar verificados há menos de 24h; mudanças no catálogo, jornadas,
vínculos, preços, versão, seleção ou destino resultam em NO-GO e nova aprovação.
Executa em transação serializável com locks curtos das tabelas de configuração,
conferência de versões/flags por UUID e auditoria de cada alteração. Verifica
hash/contagem dos dados protegidos antes/depois dentro da transação. Em qualquer
falha tudo reverte; não repetir automaticamente.

Apenas duas flags/versões/timestamps e auditoria são alterados. Nenhuma mudança
de horário, agendamento, cliente ou financeiro acontece neste executor. Não
desativa quem estava ON. Caso seja necessário voltar as flags, avaliar
agendamentos criados desde o apply e usar correção supervisionada na UI (nunca
rollback destrutivo de reservas).

Após aplicar: conferir contagens e auditoria, confirmar que apenas selecionados
estão ON, testar agenda local e produção com usuário autorizado em atendimento
não vinculado, nunca com atendimento comercial legado protegido. O motor normal
continua exigindo jornada, habilitação, profissional/serviço agendável e
conflitos. Revalidar a agenda 04/01 e a integração de comanda antes da abertura.
