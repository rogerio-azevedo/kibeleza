# Declaração do proprietário: folha legada Escovato 31/12/2026

Escopo exclusivo: salão Escovato / Matriz. Declaração: comissões anteriores a 16/12/2026 quitadas; apenas 16–31/12/2026 não pagas. Isto **não é conciliação de extrato** e não cria repasse bancário, recebível, caixa ou emissão fiscal.

- Preservar valor e snapshot, Pago=0 original, data, referências, mapeamento e regras. Histórico declarado quitado recebe `settled`, zero devido; quinzena recebe `due` no valor original, não recálculo. Já liquidados, nativos, reversões/ajustes e datas fora da declaração não são modificados. Conflito de Pago/estado impede o lote.
- Motivo explícito no lançamento e auditoria individual com valores/status anterior/posterior, fingerprint da origem, lote e referência da declaração; autoria de execução CLI identificada como operador autorizado, não simulação da sessão do proprietário.
- A quinzena migrada continua **bloqueada para repasse** até conferir consumo interno/descontos, sem reduzir a comissão bruta. A UI continua mostrando devida, mas não permite repasse/ajuste indevido. A conciliação bancária será posterior.

## Operação segura

No checkout isolado, use o executável `tsx` e o script `scripts/reconcile-legacy-commissions-cutoff.ts`. A URL deve existir no ambiente privado `DATABASE_URL`. Nenhum segredo deve entrar nos argumentos do shell ou nos registros.

Prévia: `--mode preview --organization-id UUID --location-id UUID --db-host HOST_DIRETO --db-name BANCO`. Os UUIDs, host e banco devem corresponder ao preflight anterior verificado. O CLI aceita somente Neon TLS verify-full e os slugs Escovato/matriz. Data fixa do pedido. Preview é transação repeatable read read only, agrega sem nomes/PII e fornece digest de cada linha/versão/fingerprint, conflito e valores preservados.

Apply (apenas após autorização ulterior, revisão de prévia e backup real verificado): mesmos argumentos, `--mode apply --digest DIGEST --declaration-ref REFERENCIA_DA_APROVACAO --confirmation CLASSIFICAR_COMISSOES_LEGADAS --backup-file CAMINHO_PRIVADO --backup-sha256 SHA256 --backup-ref REF --backup-verified-at ISO_UTC`. Arquivo precisa existir, ter bytes e checksum correto, verificado há menos de 24h. Backup deve ter origem/restore verificados previamente pelo operador; o script não declara que um checksum prova restaurabilidade. Nenhum apply automático.

Transação serializável com lock, inspeção de estado, rejeição de drift, reconciliação valores/quantidades, audit row por lançamento e lote. Repetir digest concluído retorna already_applied, sem novos lançamentos. Sem DDL. Não usar o modo local antigo `promote-commissions` em produção.
