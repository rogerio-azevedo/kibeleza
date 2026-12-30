# Que Beleza — Stack e diretrizes técnicas

**Decisões de 30/12/2026.** Referência: `AGENTS.md`, `docs/skills.md`, `docs/ui-ux-face2go.md` e manifestos da Face2Go Platform. Adaptamos os princípios, não o domínio de controle de acesso físico.

## Stack obrigatória
| Camada | Padrão |
|---|---|
| Aplicação | Next.js App Router, React, TypeScript estrito; monólito modular inicialmente |
| Hospedagem | Vercel, repositório GitHub do Que Beleza, ambientes separados |
| Banco | PostgreSQL gerenciado no Neon, integração com Vercel; Drizzle ORM e Drizzle Kit para esquema/migrações |
| Autenticação | Better Auth (self-hosted), integração oficial Next.js + adaptador Drizzle/PostgreSQL, login e-mail/senha, sessões revogáveis |
| Validação | Zod nos limites de entrada, contratos tipados e regras de negócio no servidor |
| UI | Tailwind CSS v4, Base UI/componentes shadcn, Lucide React, CVA, clsx e tailwind-merge; seguir [Design System](design-system.md) |
| Idioma e região | Exclusivamente pt-BR, BRL, CPF/CNPJ e telefone brasileiro conforme o caso. Não implementar i18n nem catálogos multilíngues. Datas e moedas via Intl pt-BR; timezone por unidade (inicial America/Cuiaba). |

Usar as versões compatíveis com o projeto instalado; não copiar números de versões da Face2Go nem instalar dependências sem necessidade. O projeto já tem package-lock.json; manter npm nesta base até decisão explícita de padronizar pnpm, que é usado no Face2Go. Um único gerenciador e lockfile por projeto. Não introduzir NestJS/Turborepo nesta fase, salvo decisão arquitetural futura. Better Auth confirmado como biblioteca de autenticação; não criar criptografia própria. Driver PostgreSQL compatível com Neon/Vercel e transações necessárias deve ser validado antes da instalação.

## Regras de engenharia
- Serviços de domínio e autorização server-only, separados de rotas e UI; módulos por funcionalidade com schemas Zod, serviços, repositórios Drizzle e testes próximos ao código. Usar server actions ou route handlers como adaptadores, nunca duplicar regras neles. Futuras ferramentas MCP devem reutilizar os mesmos serviços autorizados.
- Identidade de login única, pessoa e vínculos operacionais separados. Toda consulta/mutação valida organização e unidade no servidor, inclusive acesso por ID direto, permissões e revogação. Negar por padrão; contexto enviado pelo navegador não concede autorização.
- Schema Drizzle versionado em módulos de domínio e migrações SQL revisadas, com snapshots/journal. Definir constraints, índices e FKs que preservem a relação com tenant. Nunca usar push/reset no banco real; testar migração em PostgreSQL isolado com fixtures sintéticas e revisar impacto antes de aplicar. Não executar migrações de produção automaticamente durante build.
- Neon/Vercel: separar configuração de desenvolvimento, preview e produção; tratar conexões e pooling segundo a execução serverless e as transações necessárias. Usar variáveis de ambiente no servidor; .env.example só chaves/valores fictícios. Não expor URL do banco ao cliente, segredos ou dados pessoais em logs, commits ou fixtures. Não provisionar ou alterar banco real sem autorização.
- UI em português claro, sem jargão de engenharia, segredos, identificadores internos ou opções não implementadas. Componentes acessíveis, formulários em Sheet quando adequados, teclado/foco e mobile. Não depender de cor como único sinal. Valores monetários com precisão decimal ou centavos; nunca ponto flutuante para cálculo financeiro.
- Qualidade: definir scripts lint, typecheck, test e build na fundação. Cobrir regras, autorização multi-tenant e dados reais apenas em ambiente isolado sintético; smoke do navegador desktop/mobile para login inválido, login, troca de contexto, recarga e logout. Vercel Preview antes de qualquer publicação. Fixar dependências no lockfile e revisar mudanças.

## Próxima decisão
Better Auth definido; selecionar versão estável e driver Neon compatíveis com o Next. GitHub, Vercel e Neon de produção já provisionados pelo Rogério, com configuração local de ambiente. Isolar testes em banco de desenvolvimento/descartável, sem usar a conexão de produção. Usar [integração Next.js](https://better-auth.com/docs/integrations/next), [adaptador Drizzle](https://better-auth.com/docs/adapters/drizzle) e [e-mail e senha](https://better-auth.com/docs/authentication/email-password). Não antecipar credenciais, schema real, agenda, BI ou MCP.
