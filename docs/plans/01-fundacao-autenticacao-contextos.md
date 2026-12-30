# 01 — Fundação: autenticação, organização e contextos

**Status:** proposta inicial. **Dependência:** design system para a UI; não exige todos os componentes prontos para modelar o domínio.

## Objetivo
Primeira entrega: operador entra, escolhe um contexto permitido se houver mais de um, vê a unidade ativa e os destinos reais permitidos. Sem BI, agenda, pagamentos ou integrações neste plano. Um único salão inicialmente, preparado para múltiplas unidades sem reescrever a identidade.

## Arquitetura proposta
Next App Router já instalado, TypeScript e Tailwind. Começar como monólito modular (server-only domain services, validação de entradas, repositories, API/server actions), PostgreSQL com migrations versionadas e ORM escolhido antes do código. Separar UI, autorização, domínio e persistência para permitir API/MCP futuro sem copiar lógica. Avaliar biblioteca madura de auth compatível com a versão local; não implementar criptografia/sessão por conta própria. Nenhum acesso a credenciais de Face2Go ou AppBeleza. Consultar documentação da versão Next instalada e AGENTS.md antes de implementar.

| Entidade | Papel |
|---|---|
| Account | credencial e identidade de login única, e-mail canônico, estado, recuperação |
| Organization | empresa/salão operador, raiz do tenant |
| Location | unidade física do salão, timezone e status, pertencente a uma organização |
| Membership | vínculo de account a organização/unidade, ativo/pendente/revogado |
| Role/Permission/Assignment | atribuição contextual de capacidades, sem papéis globais implícitos |
| Invitation | convite de acesso, escopo, papel, validade, uso único, revogável |
| AuditEvent | quem fez o quê, em qual escopo, quando e resultado; sem senha/token/PII desnecessária |

Pessoa operacional e cliente não exigem Account. Conta pode vincular-se a mais de um contexto; acesso é negado por padrão. Organização e unidade não são sinônimos. Permissões devem ser verificadas no servidor em cada leitura/escrita, inclusive acesso direto por ID/slug; nunca confiar no menu ou no contexto enviado pelo cliente. Chaves e índices com isolamento por tenant. Revogação efetiva na próxima requisição/sessão conforme política. Evitar permissões autoatribuídas ou convite que concede mais do que o emissor pode delegar.

## MVP de papéis (ajustar com Rogério)
- Proprietário: administração da organização e suas unidades explicitamente concedidas; convida gestores.
- Gestor: opera unidade(s), cadastros e equipe dentro da delegação. Não assume proprietário automaticamente.
- Recepcionista: clientes e agenda operacional futura; não administra permissões, nem vê remuneração sem concessão.
- Profissional: acesso opcional à própria agenda e cadastro operacional quando liberados, sem ver outros profissionais/financeiro indiscriminadamente.
- Cliente: registro de CRM, não membro operacional; portal/app futuro separado e opt-in.

## Fluxos e aceite
1. Bootstrap local de uma organização/unidade e proprietário sintético (não criar cadastro irrestrito público). Login/logout, erros genéricos, e-mail trim/lowercase, rate limit, recuperação segura sem vazamento de existência de conta, sessão segura HttpOnly/SameSite/Secure em produção. Senhas hashadas pela biblioteca; sem senha aberta em logs; convite expirado/reutilizado negado.
2. Se 0 contextos: tela sem vínculo; se 1: entra direto; se >1: seletor com nome e unidade. Exemplo de rota `/app/o/[organizationSlug]/u/[locationSlug]`, rota de visão organizacional só se autorizado. Troca por navegação, não transporta IDs de outra unidade. Contexto visível até mobile. Não redirecionar login autenticado sem vínculos para onboarding de cliente.
3. Shell do DS: conta, menu por capacidade, página inicial simples de operações/cadastros; placeholders não oferecem ações falsas.
4. Testes: login inválido, sessões expiradas e revogadas, convite aceito por conta existente, e-mail duplicado, 0/1/N contextos, gestor A negado na unidade B por URL/API, leitura/escrita cruzada negadas, sem ampliação de papéis. Simular duas organizações e três unidades. Migrations e rollback em PG descartável. TSC/lint/build; Chrome 320/390/1280 teclado, foco e navegação.

**Fora de escopo:** cadastro de cliente público, pagamento, agenda, BI, CRM, MCP, provisionamento real. Não copiar arquitetura física da Face2Go; adaptar princípios de identidade global e autorização contextual.
