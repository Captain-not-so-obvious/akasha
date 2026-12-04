import { useState, useCallback } from 'react';
import type { CreateWishlistItemInput, LibraryItem, UpdateWishlistItemInput, WishlistItem } from '../types/wishlist';
import type { MediaDetails } from '../types/media';
import { apiFetch } from '../lib/api';
import { invalidateClientCacheByPrefix } from '../lib/clientCache';

const MAX_LEGACY_HYDRATIONS_PER_LOAD = 24;
const LEGACY_HYDRATION_CONCURRENCY = 2;

function invalidateRecommendationCacheForDomain(domain?: string): void {
  if (!domain) {
    invalidateClientCacheByPrefix('rec:');
    return;
  }
  const normalized = domain === 'tv' ? 'movie' : domain;
  invalidateClientCacheByPrefix(`rec:${normalized}:`);
  invalidateClientCacheByPrefix('rec:transmedia:');
}

export function useWishlist() {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchWishlist = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/wishlist');
      if (res.status === 401) throw new Error('Não autenticado');
      if (!res.ok) throw new Error('Erro ao buscar biblioteca');
      
      const wishlistItems: WishlistItem[] = await res.json();

      // Hidrata metadados sem rajada N+1: itens com título salvo montam localmente; legados limitados a 6 por carga com concorrência 2 e auto-cura
      const statusPriority: Record<string, number> = {
        watching: 0,
        plan_to_watch: 1,
        completed: 2,
        dropped: 3,
      };

      const legacyCandidates = wishlistItems
        .filter(
          (item) =>
            item.domain !== 'comic' &&
            item.domain !== 'book' &&
            item.domain !== 'game' &&
            !(item.title && item.title !== 'Sem título') &&
            Boolean(item.tmdbId && item.mediaType)
        )
        .sort((a, b) => (statusPriority[a.status] ?? 9) - (statusPriority[b.status] ?? 9));

      const legacyHydrationTargets = new Set(
        legacyCandidates.slice(0, MAX_LEGACY_HYDRATIONS_PER_LOAD).map((item) => item.id)
      );
      const hydratedMediaByItemId = new Map<number, MediaDetails>();

      const toHydrate = legacyCandidates.slice(0, MAX_LEGACY_HYDRATIONS_PER_LOAD);
      for (let i = 0; i < toHydrate.length; i += LEGACY_HYDRATION_CONCURRENCY) {
        const batch = toHydrate.slice(i, i + LEGACY_HYDRATION_CONCURRENCY);
        await Promise.all(
          batch.map(async (item) => {
            if (!item.tmdbId || !item.mediaType) return;
            try {
              const mediaRes = await apiFetch(`/tmdb/${item.mediaType}/${item.tmdbId}`);
              if (mediaRes && mediaRes.ok) {
                const media: MediaDetails = await mediaRes.json();
                hydratedMediaByItemId.set(item.id, media);
                // Auto-cura em segundo plano para eliminar futuras chamadas ao TMDB
                apiFetch(`/wishlist/${item.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({
                    title: media.title,
                    coverUrl: media.posterUrl || undefined,
                    releaseYear: media.releaseDate ? Number(media.releaseDate.slice(0, 4)) || undefined : undefined,
                    extraMeta: {
                      overview: media.overview,
                      backdropUrl: media.backdropUrl,
                      voteAverage: media.voteAverage,
                    },
                  }),
                }).catch(() => {});
              }
            } catch {
              // fallback em caso de erro no TMDB
            }
          })
        );
      }

      const libraryItems: LibraryItem[] = wishlistItems.map((item) => {
        if (item.domain === 'comic') {
          const meta = item.extraMeta as Record<string, unknown> | null | undefined;
          const comicMedia: MediaDetails = {
            id: Number(item.externalId) || item.id,
            title: item.title || 'Quadrinho sem título',
            overview: typeof meta?.description === 'string' ? meta.description : '',
            posterUrl: item.coverUrl || '',
            backdropUrl: '',
            mediaType: 'movie',
            releaseDate: item.releaseYear ? `${item.releaseYear}-01-01` : '',
            voteAverage: typeof meta?.rating === 'number' ? (meta.rating as number) / 10 : 0,
          };
          return { ...item, media: comicMedia };
        }

        if (item.domain === 'book') {
          const meta = item.extraMeta as Record<string, unknown> | null | undefined;
          const bookMedia: MediaDetails = {
            id: Number(item.externalId) || item.id,
            title: item.title || 'Livro sem título',
            overview: typeof meta?.description === 'string' ? meta.description : '',
            posterUrl: item.coverUrl || '',
            backdropUrl: '',
            mediaType: 'movie',
            releaseDate: item.releaseYear ? `${item.releaseYear}-01-01` : '',
            voteAverage: 0,
          };
          return { ...item, media: bookMedia };
        }

        if (item.domain === 'game' || (!item.tmdbId && item.externalId)) {
          const meta = item.extraMeta as Record<string, unknown> | null | undefined;
          const gameMedia: MediaDetails = {
            id: Number(item.externalId) || item.id,
            title: item.title || 'Jogo sem título',
            overview: typeof meta?.summary === 'string' ? meta.summary : '',
            posterUrl: item.coverUrl || '',
            backdropUrl: typeof meta?.backdropUrl === 'string' ? meta.backdropUrl : '',
            mediaType: 'movie',
            releaseDate: item.releaseYear ? `${item.releaseYear}-01-01` : '',
            voteAverage: typeof meta?.rating === 'number' ? (meta.rating as number) / 10 : 0,
          };
          return { ...item, media: gameMedia };
        }

        // Para Cinema e Séries: se os metadados já estiverem persistidos no banco, constrói a mídia diretamente
        if (item.title && item.title !== 'Sem título') {
          const meta = item.extraMeta as Record<string, unknown> | null | undefined;
          const movieMedia: MediaDetails = {
            id: item.tmdbId || Number(item.externalId) || item.id,
            title: item.title,
            overview: typeof meta?.overview === 'string' ? meta.overview : '',
            posterUrl: item.coverUrl || '',
            backdropUrl: typeof meta?.backdropUrl === 'string' ? meta.backdropUrl : '',
            mediaType: (item.mediaType as 'movie' | 'tv') || 'movie',
            releaseDate: item.releaseYear ? `${item.releaseYear}-01-01` : '',
            voteAverage: typeof meta?.voteAverage === 'number' ? meta.voteAverage : 0,
          };
          return { ...item, media: movieMedia };
        }

        if (legacyHydrationTargets.has(item.id)) {
          const hydrated = hydratedMediaByItemId.get(item.id);
          if (hydrated) {
            return { ...item, media: hydrated };
          }
        }

        const fallbackMedia: MediaDetails = {
          id: Number(item.externalId) || item.tmdbId || item.id,
          title: item.title || 'Sem título',
          overview: '',
          posterUrl: item.coverUrl || '',
          backdropUrl: '',
          mediaType: (item.mediaType as 'movie' | 'tv') || 'movie',
          releaseDate: item.releaseYear ? `${item.releaseYear}-01-01` : '',
          voteAverage: 0,
        };
        return { ...item, media: fallbackMedia };
      });

      setItems(libraryItems);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro desconhecido';
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const addToList = useCallback(async (data: CreateWishlistItemInput) => {
    try {
      const res = await apiFetch('/wishlist', {
        method: 'POST',
        body: JSON.stringify(data),
      });

      if (!res.ok) throw new Error('Erro ao adicionar à biblioteca');

      const createdItem: WishlistItem = await res.json();

      // Atualização imediata do state para que a tag 'Na Biblioteca' apareça no mesmo instante
      const meta = createdItem.extraMeta as Record<string, unknown> | null | undefined;
      const mediaOverview =
        typeof meta?.description === 'string'
          ? meta.description
          : typeof meta?.summary === 'string'
          ? meta.summary
          : '';

      const newLibItem: LibraryItem = {
        ...createdItem,
        media: {
          id: Number(createdItem.externalId) || createdItem.id,
          title: createdItem.title || 'Sem título',
          overview: mediaOverview,
          posterUrl: createdItem.coverUrl || '',
          backdropUrl: typeof meta?.backdropUrl === 'string' ? meta.backdropUrl : '',
          mediaType: 'movie',
          releaseDate: createdItem.releaseYear ? `${createdItem.releaseYear}-01-01` : '',
          voteAverage: typeof meta?.rating === 'number' ? (meta.rating as number) / 10 : 0,
        },
      };

      setItems((prev) => {
        const filtered = prev.filter(
          (p) => !(p.domain === createdItem.domain && p.externalId === createdItem.externalId)
        );
        return [newLibItem, ...filtered];
      });

      invalidateRecommendationCacheForDomain(createdItem.domain || data.domain || data.mediaType);
      // Recarrega em background para sincronizar eventuais enriquecimentos
      fetchWishlist().catch(() => {});
    } catch (err: unknown) {
      console.error('Erro em addToList:', err);
      throw err;
    }
  }, [fetchWishlist]);

  const updateListItem = useCallback(async (id: number, data: UpdateWishlistItemInput) => {
    try {
      const res = await apiFetch(`/wishlist/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });

      if (!res.ok) throw new Error('Erro ao atualizar item');
      
      // Atualiza o state local otimisticamente
      const updatedItem: WishlistItem = await res.json();
      setItems((prev) => prev.map(item => item.id === id ? { ...item, ...updatedItem } : item));
      invalidateRecommendationCacheForDomain(updatedItem.domain);
    } catch (err: unknown) {
      console.error('Erro em updateListItem:', err);
      throw err;
    }
  }, []);

  const removeFromList = useCallback(async (id: number) => {
    try {
      const res = await apiFetch(`/wishlist/${id}`, {
        method: 'DELETE',
      });

      if (!res.ok) throw new Error('Erro ao remover item');
      
      const removedDomain = items.find((item) => item.id === id)?.domain;
      setItems((prev) => prev.filter(item => item.id !== id));
      invalidateRecommendationCacheForDomain(removedDomain);
    } catch (err: unknown) {
      console.error('Erro em removeFromList:', err);
      throw err;
    }
  }, []);

  return { items, isLoading, error, fetchWishlist, addToList, updateListItem, removeFromList };
}
