# SPEC-026: Leitura de Resenha, Nota Pessoal Universal nos Modais e Consistência de Ações

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | Implementado |
| **Versão** | 1.0.0 |
| **Data** | 2026-12-17 |
| **Autor** | Engenharia de Software & Arquitetura Akasha |
| **Alvos** | `frontend` (`components/ui`, `tests/components/ui`), `specs`, `docs` |

---

## 1. Visão Geral e Motivação

Embora o Akasha já persistisse a resenha do usuário (`wishlist.notes`, até 300 caracteres) e a exibisse truncada em uma única linha no `LibraryItemCard` (`line-clamp-1`), ao abrir o modal de detalhes de uma obra concluída ou avaliada não havia espaço para reler o texto completo da opinião deixada — e os módulos de Jogos e Livros sequer exibiam a nota pessoal (`userRating`) dentro do modal.

Além disso, o `MediaDetailsModal` mantinha visíveis botões redundantes de alteração de status (ex.: `Concluir` em obras já `completed`, ou `Começar a Assistir` em obras já `watching`), diferentemente dos modais de Jogos, Livros e Quadrinhos.

Esta especificação estabelece:
1. **Leitura Completa da Resenha e Nota Universal:** Exibição da nota pessoal (`RatingStars` + `{rating}/5`) e da resenha completa em todos os 4 modais de domínio (`MediaDetailsModal`, `GameDetailsModal`, `BookDetailsModal`, `ComicDetailsModal`) por meio do componente reutilizável `UserReviewSection`.
2. **Convite Discreto para Opinião Ausente (Opção B):** Quando uma obra já foi avaliada ou marcada como concluída sem texto de resenha, exibe um botão discreto `"Nenhuma resenha ainda — Adicionar opinião"` que abre o `RatingModal` diretamente para preenchimento.
3. **Consistência de Ações em Todos os Domínios:** Ocultação de botões redundantes de mudança de status (`watching` oculta botão de iniciar; `completed` oculta botão de concluir) e padronização do rótulo `"Reavaliar"` quando já existe `userRating`.
4. **Zero Alterações no Backend:** Todo o fluxo reutiliza os campos `userRating` e `notes` (limite de 300 caracteres mantido) já presentes em `LibraryItem`.

---

## 2. Arquitetura do Componente `UserReviewSection`

**Localização:** `frontend/src/components/ui/UserReviewSection.tsx`

### 2.1 Contrato de Props
```typescript
export interface UserReviewSectionProps {
  rating?: number | null;
  notes?: string | null;
  status?: WishlistStatus | null;
  onEdit?: () => void;
}
```

### 2.2 Regras de Renderização
- **Itens sem avaliação e não concluídos** (`plan_to_watch` ou `watching` sem `userRating` e sem `notes` preenchido): retorna `null`, mantendo o modal limpo.
- **Cabeçalho:** Exibe ícone `MessageSquareQuote`, título contextual (`"Sua Avaliação e Resenha"`, `"Sua Resenha"` ou `"Sua Avaliação"`) e, quando há nota, `<RatingStars />` + `{rating}/5`.
- **Corpo da resenha (`notes.trim().length > 0`):** Bloco *Liquid Glass* com borda lateral caramelo, tipografia `font-outfit` em itálico, `whitespace-pre-line break-words` e aspas tipográficas em `var(--color-caramelo-claro)`.
- **Estado vazio clicável (sem `notes`, com `rating > 0` ou `status === 'completed'`, e `onEdit` definido):** Renderiza botão tracejado `"Nenhuma resenha ainda — Adicionar opinião"` com `tabIndex={0}`, classe `.tv-focus-glow` e altura mínima `44px`.

---

## 3. Integração nos 4 Modais Especialistas

| Modal | Nota Pessoal | Resenha + CTA | Ocultação de Ação Redundante | Rótulo `Reavaliar` |
|---|---|---|---|---|
| `MediaDetailsModal` | Via `UserReviewSection` (removida duplicação no topo) | Sim | Oculta `Começar` em `watching` e `Concluir` em `completed` | Sim |
| `GameDetailsModal` | Via `UserReviewSection` | Sim | Oculta `Começar a Jogar` em `watching` e `Marcar como Zerado` em `completed` | Sim |
| `BookDetailsModal` | Via `UserReviewSection` | Sim | Oculta `Lendo` em `watching` e `Marcar como Lido` em `completed`; exibe `Ler Novamente` em `completed` | Sim |
| `ComicDetailsModal` | Via `UserReviewSection` (removida duplicação sob a capa) | Sim | Oculta `Começar a Ler` em `watching` e `Marcar como Lido` em `completed` | Sim |

---

## 4. Compatibilidade Multiplataforma (TV, Mobile e Desktop)

- **Android TV (D-Pad):** Mantém o `LibraryItemCard` atômico (sem botões extras). A resenha é texto puro de leitura sem botão duplicado de edição (evitando foco redundante antes de `Reavaliar`); quando não há resenha, o botão de convite possui `tabIndex={0}` e `.tv-focus-glow` para navegação fluida por setas.
- **Mobile (Touch):** Área de toque do botão de convite e de todos os botões de ação padronizada com `min-h-[44px]` e espaçamento confortável.
- **Desktop:** Container *Liquid Glass* responsivo com `break-words` e `whitespace-pre-line` preservando parágrafos sem quebrar o layout.

---

## 5. Cobertura de Testes Automatizados

- `frontend/tests/components/ui/UserReviewSection.test.tsx`: Ocultação em estados vazios, exibição combinada de nota + resenha, exibição somente de resenha, convite clicável com acessibilidade TV (`tabIndex="0"` e `tv-focus-glow`) e ausência de CTA sem `onEdit`.
- `frontend/tests/components/ui/MediaDetailsModal.test.tsx`: Leitura de nota e resenha, CTA sem resenha, ocultação de `Concluir` em `completed` e de `Começar a Assistir` em `watching`.
- `frontend/tests/components/ui/GameDetailsModal.test.tsx`: Exibição de nota, resenha, `Reavaliar`, ocultação de `Marcar como Zerado` e CTA sem resenha.
- `frontend/tests/components/ui/BookDetailsModal.test.tsx`: Exibição de nota, resenha, `Reavaliar`, `Ler Novamente`, ocultação de `Marcar como Lido` e CTA sem resenha.
- `frontend/tests/components/ui/ComicDetailsModal.test.tsx`: Exibição de nota, resenha, `Reavaliar`, ocultação de `Marcar como Lido` e CTA sem resenha.
