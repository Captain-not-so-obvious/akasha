import { useState, useCallback } from 'react';
import type { ComicRecommendationItem } from '../types/comic';
import { apiFetch } from '../lib/api';
import { getClientCache, setClientCache } from '../lib/clientCache';

const CLIENT_RECS_TTL_MS = 1000 * 60 * 30; // 30 minutos

export function useComicRecommendations() {
  const [recommendations, setRecommendations] = useState<ComicRecommendationItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchRecommendations = useCallback(
    async (options?: { limit?: number; type?: 'all' | 'comic' | 'manga' } | number) => {
      const limit = typeof options === 'number' ? options : options?.limit ?? 12;
      const type = typeof options === 'object' ? options?.type ?? 'all' : 'all';
      const cacheKey = `rec:comic:${type}:${limit}`;
      const cached = getClientCache<ComicRecommendationItem[]>(cacheKey);

      if (cached && cached.length > 0) {
        setRecommendations(cached);
        setError(null);
        return;
      }

      setIsLoading(true);
      setError(null);
      try {
        const queryParams = new URLSearchParams({ limit: String(limit) });
        if (type && type !== 'all') {
          queryParams.set('type', type);
        }

        const res = await apiFetch(`/comics/recommendations?${queryParams.toString()}`);
        if (!res.ok) {
          throw new Error('Erro ao buscar recomendações de quadrinhos');
        }

        const data = await res.json();
        const items: ComicRecommendationItem[] = data.recommendations || [];
        setRecommendations(items);
        if (items.length > 0) {
          setClientCache(cacheKey, items, CLIENT_RECS_TTL_MS);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Erro ao carregar recomendações de quadrinhos';
        setError(msg);
      } finally {
        setIsLoading(false);
      }
    },
    []
  );

  return { recommendations, isLoading, error, fetchRecommendations };
}
