# 05C — Preservação dos pacotes e combos (saldo de abertura)

## Entrega e limites
A importação é **somente saldo de abertura**. O catálogo original (pacotes e combos) é referência; não comprova quais serviços compõem cada oferta, nem regras de abatimento. A ficha de cliente consulta as sessões contratadas, utilizadas até o corte, restantes, crédito original informado e validade. A ausência de validade não significa crédito vitalício; datas anômalas como anos fora de 2020–2050 ficam expressamente em revisão, conservando a data informada. Valores originais não são rateados a partir de preços, não são somados ao caixa e não são contas a receber. Não há botões ou API de venda, resgate, desconto, comissão ou emissão fiscal nesta etapa.

A UI está disponível em **Pacotes e combos** para quem tem acesso de serviços; **Clientes → ficha do cliente → Pacotes e sessões**, com permissão de consulta de clientes. A unidade e organização vêm da sessão/autorização contextual, nunca de dados arbitrários no navegador. A tela não exibe payload fonte, IDs originais ou dados pessoais de terceiros.

## Ensaio local
Sem dados reais ou acesso à produção neste desenvolvimento. A migration Drizzle `0020_saldos_pacotes_legado` é aditiva, com FKs e constraints de organização/unidade e invariantes das sessões; não altera a migração 0019 ou outras tabelas de negócio.

O CLI lê três JSONs canônicos, cada um com `records`:
- pacotes: `legacyPackageId`, `description`, `salePriceRaw`, `totalPriceRaw`, `registeredAt`, `availabilityFlag`, `notes`, `commissionRaw`, `expiryRaw`, `pointsFlag`, `onlinePaymentFlag`, `maxInstallments`, `appAvailability`.
- combos: `legacyComboId`, `description`, `priceRaw`, `durationRaw`, `presentationFlag`, `appFlag`.
- vendas: `legacySaleId`, `legacyClientId`, `legacyPackageId`, `packageDescription`, `totalSessions`, `usedSessions`, `remainingSessions`, `soldAt`, `packageRegisteredAt`, `creditRaw`, `saleValueRaw`, `expiryRaw`, `legacyPaymentReference`, `legacyPaymentValue`, `paymentMethod`, `cardBrand`, `clientFound`, `catalogFound`.

Os campos operacionais são verificados pelos IDs oficiais e pela igualdade contratadas = usadas + restantes. Flags `clientFound/catalogFound` são referência, não substituem a validação na base atual. IDs distintos nunca são unidos por nome. Duplicatas ou falta de correspondência bloqueiam toda a carga. Não inventar pacote ausente. Cada registro fonte normalizado fica em JSONB privado e nunca na UI. Campos opcionais vazios permanecem ausentes/nulos. O checksum normalizado não depende da ordem das linhas.

1. Rodar somente análise offline, com caminhos locais, em diretório sem versão:
   ```bash
   npm run migrate:packages -- --org SALAO --location UNIDADE \
     --packages <catalogo.json> --combos <combos.json> --sales <vendas.json> --offline
   ```
2. Conferir contagens com fonte: cenário informado pelo responsável nesta fase: 8 pacotes, 4 combos, 11 vendas; 109 sessões contratadas, 92 usadas, 17 restantes; crédito informado R$ 1.256,00 (conferir com exportação final; não recalcular proporcionalmente). Conferir nulidades e validades em revisão. Nunca copiar arquivos privados para Git ou logs.
3. Preparar banco PostgreSQL descartável com cadeia de migrações e IDs de clientes da 05A sintéticos. Definir `PACKAGE_IMPORT_DATABASE_URL` **local**, explicitamente, diferente de `DATABASE_URL` de produção. O CLI bloqueia hosts remotos e não lê .env. Executar o comando sem `--offline` para preflight conectado, sem escrita.
4. Com checksum do preflight, executar a mesma linha com `--apply --confirm <manifestChecksum>`. A aplicação é uma transação, com serialização por organização. O mesmo manifesto reaplicado retorna `already_applied`; manifesto diferente em saldo já existente é bloqueado. Nenhuma cobrança, comandas, pagamentos, estoque, comissões ou notas são gerados. Uma origem oficial previamente staged na 05A é vinculada ao novo registro sem apagar seus metadados.
5. Conferir relatório agregado e abrir catálogo/fichas. Para desfazer, informar o lote e motivo: `npm run migrate:packages -- --org SALAO --location UNIDADE --rollback <batchId> --confirm <batchId> --reason 'Motivo de rollback'`. Remove somente saldo/catálogo daquele lote e restaura o estágio do mapeamento anterior. O lote permanece auditável. Se o mapeamento mudou, bloqueia rollback.
6. **Produção requer nova revisão e autorização após reconciliação dos arquivos reais.** Esta ferramenta local não executa importação remota. Não liberar resgate/checkout antes da fase seguinte. Não transportar dados reais por comandos de QA.

## Próxima etapa operacional — vender e resgatar sem receita duplicada
1. Reconciliar com dono/gestão o catálogo completo e vincular cada pacote/combinação a UUIDs de serviços elegíveis, quantidade por serviço, unidades autorizadas, vigência, regras de cortesia/transferência e expiração. Registrar confirmação humana auditável, tanto para os contratos de abertura quanto para novas vendas. Bloquear regras ausentes/anômalas e clientes divergentes.
2. Distinguir catálogo publicado e contrato adquirido, criar snapshot das regras por contrato. Para combos, comprovar composição e duração antes de disponibilizar na agenda ou cobrança.
3. Criar ledger **append-only** de sessões por contrato/serviço, com evento de consumo e estorno; opening balances imutáveis, não sobrescrever `usedSessions`. Resgate deve usar ID de cliente, ID de contrato, ID de serviço validado, unidade e item da comanda; idempotência por item+evento; validação por permissões de gestão/recepção; locks transacionais e limite de saldo sob concorrência.
4. Validar precificação de novas vendas, distinguir consumo de contrato pré-pago de venda nova, e tratar comissão e fiscal conforme regras confirmadas. O valor do serviço resgatado não pode gerar receita em duplicidade, mas o serviço deve ser registrado, com base de comissão/fiscal explicitamente acordada. Pacote errado, saldo negativo, pacote de outro cliente, expirado/inconsistente e duplo resgate precisam ser rejeitados; cancelamento restaura sessão exatamente uma vez.
5. Integrar checkout em transação única (consumo, fechamento, auditoria e eventual saldo a pagar por outros itens); preservar pagamentos do passado e evitar baixa de estoque duplicada. Homologar cenários de pacote, combo, venda nova e resgate legado em banco descartável e navegador (desktop/mobile) antes de publicar. Só depois liberar fluxo de consumo.
6. Até implementar 1–5, a recepção pode consultar o saldo na ficha e a gestão deve validar manualmente cada atendimento legado; não representar o saldo consultado como meio de pagamento nem conceder desconto automático. Este checkpoint não habilita resgate no sistema e não se considera virada 100% concluída.

## Evidência de homologação desta entrega
- Testes unitários e PostgreSQL descartável: 5 aprovados, incluindo fixture com 8 pacotes, 4 combos, 11 vendas, 109/92/17 sessões, crédito de R$ 1.256,00, validade anômala, isolamento, concorrência/idempotência e rollback sem novos lançamentos.
- `next typegen`, `npm run typecheck`, `npm run lint` e `npm run build`: aprovados (39 páginas).
- CLI sintética real: offline, preflight, aplicação com checksum e reaplicação idempotente confirmadas.
- Smoke HTTP em build local: acesso anônimo redirecionado (307); login fictício, catálogo e ficha do cliente (200), com textos e saldo renderizados. Homologação visual interativa desktop/mobile e reconciliação de dados reais ainda pendentes.
