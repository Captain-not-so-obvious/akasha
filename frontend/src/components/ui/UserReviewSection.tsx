import { MessageSquareQuote } from 'lucide-react';
import { RatingStars } from './RatingStars';
import type { WishlistStatus } from '../../types/wishlist';

export interface UserReviewSectionProps {
  rating?: number | null;
  notes?: string | null;
  status?: WishlistStatus | null;
  onEdit?: () => void;
}

/**
 * Seção reutilizável para exibição da nota pessoal e resenha do usuário dentro dos modais de detalhes.
 *
 * Compatibilidade Universal:
 * - Android TV (D-Pad): Quando não há resenha escrita, exibe um botão de convite com `tabIndex={0}` e `.tv-focus-glow`.
 * - Mobile (Touch): Botão de convite com altura mínima de 44px (`min-h-[44px]`).
 * - Desktop: Texto com quebra de linha segura e tipografia editorial Liquid Glass.
 */
export function UserReviewSection({
  rating,
  notes,
  status,
  onEdit,
}: UserReviewSectionProps) {
  const trimmedNotes = notes?.trim() ?? '';
  const hasReview = trimmedNotes.length > 0;
  const hasRating = typeof rating === 'number' && rating > 0;
  const isCompleted = status === 'completed';

  if (!hasReview && !hasRating && !(isCompleted && onEdit)) {
    return null;
  }

  const headerLabel =
    hasReview && hasRating
      ? 'Sua Avaliação e Resenha'
      : hasReview
        ? 'Sua Resenha'
        : 'Sua Avaliação';

  return (
    <div className="w-full rounded-xl bg-black/30 backdrop-blur-md border border-[var(--color-caramelo-claro)]/25 p-3.5 flex flex-col gap-2.5">
      {(hasReview || hasRating) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <MessageSquareQuote
              size={15}
              className="text-[var(--color-caramelo-claro)] shrink-0"
            />
            <span className="font-cinzel text-xs font-semibold uppercase tracking-wider text-[var(--color-caramelo-claro)]">
              {headerLabel}
            </span>
          </div>

          {hasRating && (
            <div className="flex items-center gap-1.5">
              <RatingStars rating={rating} size={13} />
              <span className="text-xs font-outfit font-bold text-[var(--color-caramelo-claro)]">
                {rating}/5
              </span>
            </div>
          )}
        </div>
      )}

      {hasReview ? (
        <blockquote className="border-l-2 border-[var(--color-caramelo-claro)]/60 pl-3 py-0.5 text-sm font-outfit italic text-[var(--color-seda-milharal)]/90 leading-relaxed whitespace-pre-line break-words">
          <span className="text-[var(--color-caramelo-claro)] font-serif font-bold mr-1">
            “
          </span>
          <span>{trimmedNotes}</span>
          <span className="text-[var(--color-caramelo-claro)] font-serif font-bold ml-1">
            ”
          </span>
        </blockquote>
      ) : (
        (hasRating || isCompleted) &&
        onEdit && (
          <button
            type="button"
            tabIndex={0}
            onClick={onEdit}
            className="tv-focus-glow min-h-[44px] w-full flex items-center justify-center sm:justify-start gap-2 px-3 py-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] border border-dashed border-white/15 hover:border-[var(--color-caramelo-claro)]/50 text-xs sm:text-sm font-outfit text-stone-300 hover:text-[var(--color-caramelo-claro)] transition-all cursor-pointer text-left"
          >
            <MessageSquareQuote
              size={15}
              className="text-[var(--color-caramelo-claro)] shrink-0"
            />
            <span>Nenhuma resenha ainda — Adicionar opinião</span>
          </button>
        )
      )}
    </div>
  );
}
