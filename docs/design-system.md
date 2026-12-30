# Que Beleza — Design System v0

**Status:** proposta inicial, 30/12/2026. **Referência:** Face2Go Platform, adaptada ao salão. Não é cópia do AppBeleza nem da marca Face2Go.

## Direção visual
Um sistema de operação diário eficiente, elegante e acolhedor. Aproveitar a consistência da Face2Go: Tailwind v4, componentes reutilizáveis, tokens semânticos, hierarquia de títulos, navegação por contexto, estados de listas e formulários. Não trazer código de dispositivos, intercom, permissões físicas ou marcas de terceiros.

Referências locais consultadas no projeto Face2Go Platform: `docs/ui-ux-face2go.md`, `apps/web/src/app/globals.css`, `apps/web/src/app/brand-theme.css`, `apps/web/src/components/ui/`, `apps/web/src/components/workspace/`, `apps/web/src/app/app/layout.tsx`. O documento aqui é a versão adaptada, não depende de copiar arquivos privados do outro produto.

## Tokens propostos (validar contraste antes de consolidar)
| Token | Tema claro proposto | Uso |
|---|---|---|
| background | #F9F6F2 | área de trabalho |
| foreground | #2A211D | texto principal |
| card / popover | #FFFFFF | superfícies |
| primary | #594136 | ação principal e marca |
| primary-foreground | #FFFFFF | texto da ação |
| secondary | #EDE5DD | ação secundária |
| muted | #F4EEE8 | fundo sutil |
| muted-foreground | #675950 | texto secundário |
| accent | #D9B69A | seleção/destaque, texto escuro |
| border / input | #DBD1C8 / #B9ADA1 | separação e controle |
| ring | #594136 | foco visível |
| destructive | #A62D32 | erro/ação destrutiva |
| success / warning / info | #23634A / #89570B / #255D82 | feedback sem depender só de cor |

Raio base 10px; espaçamentos de 4/8/12/16/24/32px; sombras discretas; tipografia Geist ou sans legível para operação (títulos 24–28px, texto 14–16px); eventual serifada só em marca/marketing. Tema escuro opcional posterior; manter tokens semânticos agora. Não usar texto claro em cores claras sem contraste medido.

## Estrutura e componentes
- Login desktop com apresentação de marca à esquerda e formulário curto à direita; celular em uma coluna. Sem carrossel ou cadastro público fictício.
- Área autenticada: sidebar recolhível com grupos de tarefas, topo com nome da organização/unidade e seletor de contexto, conta e saída. Sheet para navegação móvel; contexto visível sempre. Não mostrar menu sem permissão, mas servidor é a autoridade.
- Base sugerida: Tailwind 4, Base UI/shadcn e Lucide conforme compatibilidade com Next instalado; `Button`, `Input`, `Field`, `Label`, `Card`, `Badge`, `Dialog`, `Sheet`, `DropdownMenu`, `SearchableSelect`, `Switch`, `Skeleton`, `Alert`, `Toast`, `DataTable`, paginação, filtros, empty state e confirmação destrutiva. Adotar sob demanda, sem importar dependências do Face2Go indiscriminadamente.
- Formulário de cliente rápido na recepção; seções opcionais expansíveis. Profissional com abas ou etapas de dados, vínculo, serviços, horários e acesso (quando necessário). Rótulos persistentes, erro junto ao campo, pesquisa por nome/telefone normalizado, status legível.
- Ações principais visíveis; foco/restauração em diálogo; teclado, leitores de tela, alvos de toque adequados; tamanho 16px nos inputs mobile. Loading, vazio, erro, acesso negado e resultado real distintos. Não usar toasts como única confirmação de erro ou sucesso.

## Gate visual
Testar login e listas/formulários em 320/390, 768 e 1280/1440px; navegação por teclado, foco/contraste, sem overflow, dados fictícios, mensagens de erro e estado vazio. Catálogo local de componentes ou página interna de referência, nunca exposta com dados reais. Validar marca e aparência com Rogério antes de expansão. Sem telas de BI nesta etapa.
