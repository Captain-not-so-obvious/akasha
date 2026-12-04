import { useState, useCallback } from 'react';
import type { RecommendedItem, RecommendationQueryOptions } from '../types/recommendation';
import { apiFetch } from '../lib/api';
import { getClientCache, setClientCache } from '../lib/clientCache';

const CLIENT_RECS_TTL_MS = 1000 * 60 * 30; // 30 minutos

export function useRecommendations() {
  const [recommendations, setRecommendations] = useState<RecommendedItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchRecommendations = useCallback(async (options: RecommendationQueryOptions = {}) => {
    const limit = options.limit ?? 10;
    const mediaType = options.mediaType ?? 'all';
    const cacheKey = `rec:movie:${mediaType}:${limit}`;
    const cached = getClientCache<RecommendedItem[]>(cacheKey);

    if (cached && cached.length > 0) {
      setRecommendations(cached);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/recommendations?limit=${limit}&mediaType=${mediaType}`);

      if (!res.ok) {
        throw new Error('Erro ao buscar recomendações inteligentes');
      }

      const data: RecommendedItem[] = await res.json();
      setRecommendations(data);
      if (Array.isArray(data) && data.length > 0) {
        setClientCache(cacheKey, data, CLIENT_RECS_TTL_MS);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro ao carregar recomendações';
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  return { recommendations, isLoading, error, fetchRecommendations };
}
