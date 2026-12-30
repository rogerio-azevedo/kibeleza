# 01B — Administração da plataforma e provisionamento de salões

**Decisão de produto (Rogério, 30/12/2026):** Ki Beleza é um SaaS multi-tenant comercializável; Escovato será o primeiro tenant real. O superadmin da plataforma (Rogério) cadastra novos salões e convida o proprietário inicial; cada empresa gerencia os próprios usuários e unidades. Complemento do plano 01, dependente da autenticação Better Auth e dos vínculos contextuais.

## Domínio e limites de acesso
- Autoridade administrativa da plataforma distinta do papel proprietário/gestor: vínculo de superadmin global explícito, concedido somente através de bootstrap administrativo controlado, sem cadastro público, autoelevação nem campos de papel global editáveis por clientes. Não pressupor acesso aos clientes, agenda, finanças ou registros privados dos salões; eventual atuação de suporte deve ser separada, autorizada, temporária e auditada.
- Área de Administração da Plataforma, com menu próprio, protegida no servidor. Listar empresas, nome/slug, estado e unidades; criar o salão com unidade inicial, convidar o proprietário por e-mail, ver estado do convite, reenviar/revogar de forma explícita. Não duplicar identidade se o proprietário já possui conta. Não enviar convites reais durante teste.
- Provisionamento transacional e idempotente: organização, unidade, identificação de convite e auditoria; evitar empresas órfãs e duplicadas. Proprietário aceita convite válido e passa a administrar os usuários/papéis do seu tenant, criando unidades quando autorizado. Nunca concede acesso administrativo da plataforma.
- Separar status da empresa (ativa/suspensa) de status da conta; suspensão impede operação de tenant sem impedir conta com outros acessos válidos. Não apagar dados automaticamente nem implantar cobrança/planos comerciais na fundação.
- Login com Better Auth, sessão e permissões verificadas server-side; MFA para a administração da plataforma antes de abertura comercial. Não confiar em cookies de contexto, route params ou atributos enviados pelo cliente para conceder privilégios. Registrar concessão e revogação, criação e alteração de empresa e convites sem segredos ou PII excessiva.

## Bootstrap inicial
- Variáveis já preparadas pelo Rogério no .env local: `SUPERADMIN_NAME`, `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD`. O comando explícito de bootstrap usa Better Auth para hash/credencial e concede o papel global em transação com auditoria, sem cadastro público. Idempotência: conta existente não tem senha/papel alterados silenciosamente; não persistir a senha fora do hash. Não exibir valores, não executar contra produção em homologação, não incluir segredos em commit ou Vercel runtime; após o seed autorizado, remover somente a senha de bootstrap do ambiente.

## Aceite
1. Bootstrap sintético de superadmin, cadastro de dois salões independentes com unidades iniciais e convite de dois proprietários distintos. Sem senha padrão em produção. Testar aceitação de convite, expiração/revogação/idempotência e conta já existente.
2. Proprietário A gerencia trabalhadores, gestores e unidades somente de A, não vê nem opera B, nem acessa painel global por URL/API. Um usuário com papéis em A e B escolhe contexto e não herda permissões de um para o outro. Testes negativos para elevação e vínculos entre tenants.
3. Superadmin pode operar metadados de tenant e convites conforme escopo, não recebe por padrão acesso a dados operacionais. Testes revogação, suspensão, sessão/reload/logout e auditoria.
4. UI desktop/mobile conforme design system; validação, mensagens em pt-BR, busca e estados; testes com PostgreSQL descartável, lint, typecheck, build e navegador. Não criar usuário privilegiado real, migrar produção ou enviar e-mail sem autorização específica.

**Fora de escopo:** cobrança SaaS, suporte com impersonation, cadastro público de novos salões, CRM/agenda/relatórios/MCP.
