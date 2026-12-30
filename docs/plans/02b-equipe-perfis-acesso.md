# 02B — Equipe, profissionais e perfis de acesso

**Checkpoint operacional 1:** aprovado por Rogério em 30/12/2026. Dependências: 01/01B e 02A, publicados. Esta fatia precede 03 e 03B.

## Resultado
- Reutilizar Person de 02A, sem duplicar a pessoa ao combinar cliente, funcionário e profissional. Separar vínculo operacional da conta Better Auth. Profissional ativo sem login pode atender; recepcionista sem perfil profissional não entra na agenda.
- Cadastro, busca, detalhe, edição, inativação e reativação de equipe e profissionais; vínculo explícito às unidades, nome de exibição, contato, status, auditoria e convites pelo fluxo existente.
- Permissões por organização/unidade: manter catálogo de permissões e papéis base (proprietário, gestor, recepcionista, profissional). Adicionar perfis personalizáveis pertencentes ao tenant; proprietário gerencia perfis e atribuições dentro do tenant, com permissões agrupadas e descrições legíveis. Não misturar papel global de plataforma com acesso operacional. Papéis padrão continuam funcionando; superadmin não ganha acesso operacional implícito.
- Não permitir edição de papéis reservados, alteração de outros tenants, escalada por convite ou autoatribuição, remoção do último proprietário, ampliação de escopo ou acesso financeiro indireto. Validar no servidor e registrar mudanças em auditoria. Se perfil desativado, impedir novas atribuições e preservar histórico; revogação efetiva conforme decisão explícita e visível.
- Módulos futuros agregam permissões ao catálogo quando implementados; não habilitar ações sem suporte. Princípio de menor privilégio. Gestor só delega dentro dos limites autorizados; recepcionista pode operar clientes e agenda, não usuários/perfis, remuneração ou configurações sensíveis.

## Aceite
Dois salões sintéticos e duas unidades, mesma identidade com permissões distintas por unidade, profissional sem login na lista, colaborador com múltiplos papéis sem duplicidade, vínculo/inativação e convite já existente, perfil personalizado com permissões mínimas e revogação. Testar autorização no servidor, não apenas menu. PG descartável, testes, lint, typecheck, build e homologação desktop/mobile. Nenhum dado real e nenhum deploy/migração de produção sem aprovação específica.
