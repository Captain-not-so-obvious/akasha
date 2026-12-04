import { useState, useCallback } from 'react';
import type { BookRecommendationItem } from '../types/book';
import { apiFetch } from '../lib/api';
import { getClientCache, setClientCache } from '../lib/clientCache';

const CLIENT_RECS_TTL_MS = 1000 * 60 * 30; // 30 minutos

export function useBookRecommendations() {
  const [recommendations, setRecommendations] = useState<BookRecommendationItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchRecommendations = useCallback(async (limit = 10) => {
    const cacheKey = `rec:book:${limit}`;
    const cached = getClientCache<BookRecommendationItem[]>(cacheKey);

    if (cached && cached.length > 0) {
      setRecommendations(cached);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/books/recommendations?limit=${limit}`);
      if (!res.ok) {
        throw new Error('Erro ao buscar recomendações de livros');
      }

      const data = await res.json();
      const items: BookRecommendationItem[] = data.recommendations || [];
      setRecommendations(items);
      if (items.length > 0) {
        setClientCache(cacheKey, items, CLIENT_RECS_TTL_MS);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro ao carregar recomendações de livros';
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  return { recommendations, isLoading, error, fetchRecommendations };
}
