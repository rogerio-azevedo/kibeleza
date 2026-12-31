# Vínculo de conta profissional

O cadastro operacional de uma pessoa no salão é independente de sua conta de login. O portal profissional nunca associa automaticamente por nome, telefone ou e-mail cadastral.

## Onboarding pelo proprietário
1. Em **Acessos e convites → Novo convite**, informe o e-mail da conta que será utilizada e escolha o papel **Profissional**. Use apenas um endereço autorizado pelo destinatário.
2. Selecione obrigatoriamente o profissional ativo da unidade. A lista exclui quem já possui uma conta ou convite pendente válido. O convite registra o ID do profissional, não seu nome como identificador.
3. Compartilhe o convite pelo canal autorizado. Após o aceite, a conta é criada (ou a conta existente e autenticada é usada), o vínculo operacional e o papel são concedidos e a pessoa é associada **na mesma transação**. O login leva diretamente ao portal, sem segunda etapa.
4. O profissional pode utilizar a agenda, agendamento próprio e comissões próprias nas unidades em que possui autorização explícita e o profissional mantém vínculo operacional ativo.

Não há mudança de nome/e-mail cadastral, alteração de serviços ou agenda, criação de pessoa operacional nem duplicação de histórico. A conta precisa estar ativa, verificada, sem outro papel/perfil adicional no salão e sem papel global de superadmin. O profissional deve continuar ativo, vinculado à unidade e sem outra conta no momento do aceite. O proprietário responsável também deve manter autorização ativa. Falha de validação reverte inclusive a criação da conta e a concessão de acesso.

Um convite pendente reserva a associação profissional; revogá-lo ou deixá-lo expirar libera a seleção. Reenviar gira o token do convite pendente exato, mantendo profissional, papel, e-mail e validade; o token anterior não funciona. Convite expirado, aceito ou revogado não pode ser reenviado. Para renovar emita um novo convite. Gestores não podem emitir ou reenviar convites com vínculo de identidade; isso permanece restrito ao proprietário.

## Convites emitidos antes da atualização
Os convites antigos sem associação continuam válidos até o prazo original; o eventual aceite não tenta inferir uma pessoa. Na linha da conta aceita, escolha o profissional e confirme **Vincular profissional**. Para reenviar um convite profissional antigo sem associação, emita um novo selecionando o profissional. O convite antigo do mesmo e-mail/unidade será revogado. Os demais papéis seguem o fluxo normal sem associação profissional.

## Revogar
- **Desvincular profissional** retira a associação à pessoa em todo o salão, revoga as sessões atuais da conta (inclusive acessos autorizados em outros salões) e mantém a conta, permissões, ficha, agenda, serviços, comandas e comissões. Depois de entrar novamente, a conta não vê os dados daquele profissional. A confirmação é explícita e há evento de auditoria.
- **Revogar acesso** mantém sua função anterior: revoga a autorização naquela unidade. Para retirar definitivamente a associação profissional no salão, desvincule também a conta.
- Revogar somente o convite pendente não modifica o cadastro nem cria uma conta.

A associação é por organização; nenhuma outra unidade é concedida automaticamente. Para um teste temporário, crie uma conta de papel Profissional exclusiva com e-mail/alias controlado pela pessoa autorizada. Não reutilize a conta de proprietário nem altere o e-mail do profissional real. Após o teste, desvincule e revogue o acesso temporário.

## Release e migração
A coluna opcional `invitations.professional_profile_id` exige migration antes do deploy da versão nova. A reserva é `0027_professional_invitation_link`, **após a cadeia 0025/0026 de 04JK**. A DDL gerada na worktree de ensaio sobre a base 0024 aparece como 0025 apenas para testes locais; não integrar esse snapshot/journal. Gere novamente a migration contra o snapshot final 04JK e valide a cadeia inteira. A DDL é aditiva e preserva convites anteriores nulos. A aplicação anterior continua compatível com a coluna adicional; em rollback de código, preferir preservar o schema. O down é permitido apenas enquanto nenhuma associação explícita de convite tiver sido gravada, evitando perder a associação de um convite.

Não executar DDL remota nem modificar a conta existente de um profissional sem autorização de publicação e de operação correspondentes.
