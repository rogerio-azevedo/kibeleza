# 01 — Fundação: autenticação, organização e contextos

**Status:** proposta inicial. **Dependência:** design system para a UI; não exige todos os componentes prontos para modelar o domínio.

## Objetivo
Primeira entrega: operador entra, escolhe um contexto permitido se houver mais de um, vê a unidade ativa e os destinos reais permitidos. Sem BI, agenda, pagamentos ou integrações neste plano. Um único salão inicialmente, preparado para múltiplas unidades sem reescrever a identidade.

## Arquitetura proposta
Next App Router já instalado, TypeScript e Tailwind. Começar como monólito modular (server-only domain services, validação de entradas, repositories, API/server actions), PostgreSQL no Neon, Drizzle ORM/Drizzle Kit com migrações versionadas, Zod para validação e hospedagem na Vercel. Aplicar as [diretrizes técnicas](../stack-tecnologica.md). Separar UI, autorização, domínio e persistência para permitir API/MCP futuro sem copiar lógica. Better Auth confirmado: integração oficial Next.js, adaptador Drizzle, login e-mail/senha e sessões persistidas/revogáveis. Fixar versão estável compatível e gerar schema auth com Drizzle revisado; usar recuperação de senha e verificação por e-mail da biblioteca quando configurado o envio. Não implementar criptografia/sessão por conta própria. Desabilitar cadastro público irrestrito; bootstrap e convite controlados. Better Auth autentica a conta; serviços próprios verificam vínculos e permissões em cada operação. Nenhum acesso a credenciais de Face2Go ou AppBeleza. Consultar documentação da versão Next instalada e AGENTS.md antes de implementar.

| Entidade | Papel |
|---|---|
| Account | identidade única de login (mapear User/Account do Better Auth sem duplicar identidade), e-mail canônico, estado, recuperação |
| Organization | empresa/salão operador, raiz do tenant |
| Location | unidade física do salão, timezone e status, pertencente a uma organização |
| Membership | vínculo de account a organização/unidade, ativo/pendente/revogado |
| Role/Permission/Assignment | atribuição contextual de capacidades, sem papéis globais implícitos |
| Invitation | convite de acesso, escopo, papel, validade, uso único, revogável |
| AuditEvent | quem fez o quê, em qual escopo, quando e resultado; sem senha/token/PII desnecessária |

Pessoa operacional e cliente não exigem Account. Conta pode vincular-se a mais de um contexto; acesso é negado por padrão. Organização e unidade não são sinônimos. Permissões devem ser verificadas no servidor em cada leitura/escrita, inclusive acesso direto por ID/slug; nunca confiar no menu ou no contexto enviado pelo cliente. Chaves e índices com isolamento por tenant. Revogação efetiva na próxima requisição/sessão conforme política. Evitar permissões autoatribuídas ou convite que concede mais do que o emissor pode delegar.

## MVP de papéis (ajustar com Rogério)
- Superadmin da plataforma: papel global distinto dos vínculos de salão; operacionalizar no [Plano 01B](01b-superadmin-provisionamento-saloes.md). Não conceder acesso operacional de tenant por padrão.
- Proprietário: administração da organização e suas unidades explicitamente concedidas; convida gestores.
- Gestor: opera unidade(s), cadastros e equipe dentro da delegação. Não assume proprietário automaticamente.
- Recepcionista: clientes e agenda operacional futura; não administra permissões, nem vê remuneração sem concessão.
- Profissional: acesso opcional à própria agenda e cadastro operacional quando liberados, sem ver outros profissionais/financeiro indiscriminadamente.
- Cliente: registro de CRM, não membro operacional; portal/app futuro separado e opt-in.

## Fluxos e aceite
1. Bootstrap local de uma organização/unidade e proprietário sintético (não criar cadastro irrestrito público). Login/logout, erros genéricos, e-mail trim/lowercase, rate limit, recuperação segura sem vazamento de existência de conta, sessão segura HttpOnly/SameSite/Secure em produção. Senha de no mínimo 8 caracteres com ao menos uma letra e um número, hashada pela biblioteca; sem senha aberta em logs; convite expirado/reutilizado negado.
2. Se 0 contextos: tela sem vínculo; se 1: entra direto; se >1: seletor com nome e unidade. Exemplo de rota `/app/o/[organizationSlug]/u/[locationSlug]`, rota de visão organizacional só se autorizado. Troca por navegação, não transporta IDs de outra unidade. Contexto visível até mobile. Não redirecionar login autenticado sem vínculos para onboarding de cliente.
3. Shell do DS: conta, menu por capacidade, página inicial simples de operações/cadastros; placeholders não oferecem ações falsas.
4. Testes: login inválido, sessões expiradas e revogadas, convite aceito por conta existente, e-mail duplicado, 0/1/N contextos, gestor A negado na unidade B por URL/API, leitura/escrita cruzada negadas, sem ampliação de papéis. Simular duas organizações e três unidades. Migrations e rollback em PG descartável. TSC/lint/build; Chrome 320/390/1280 teclado, foco e navegação.

**Fora de escopo:** cadastro de cliente público, pagamento, agenda, BI, CRM, MCP, provisionamento real. Não copiar arquitetura física da Face2Go; adaptar princípios de identidade global e autorização contextual.
