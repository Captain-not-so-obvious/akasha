import { useState, useEffect, useCallback } from 'react';
import type { MediaType, SearchResult, MediaDetails } from '../types/media';
import { apiFetch } from '../lib/api';
import { getClientCache, setClientCache } from '../lib/clientCache';

const DEBOUNCE_DELAY_MS = 400;
const CLIENT_SEARCH_TTL_MS = 1000 * 60 * 3; // 3 minutos

interface UseSearchReturn {
  results: MediaDetails[];
  totalResults: number;
  totalPages: number;
  isLoading: boolean;
  error: string | null;
  /** Função para forçar uma nova busca com os parâmetros atuais */
  refetch: () => void;
}

/**
 * Hook responsável por buscar mídias no backend com debounce automático,
 * cache local em sessão e cancelamento via AbortController.
 *
 * Comportamento de plataforma:
 * - TV/D-Pad: O debounce evita excesso de requisições ao navegar letra por letra com o controle remoto.
 * - Mobile/Desktop: Proporciona busca em tempo real sem travar a UI.
 *
 * @param query - Termo de busca (mínimo 2 caracteres para disparar a request).
 * @param mediaType - 'movie' para filmes, 'tv' para séries.
 */
export function useSearch(query: string, mediaType: MediaType): UseSearchReturn {
  const [results, setResults] = useState<MediaDetails[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchTrigger, setFetchTrigger] = useState(0);

  const refetch = useCallback(() => {
    setFetchTrigger((n) => n + 1);
  }, []);

  useEffect(() => {
    const trimmedQuery = query.trim();
    // Limpa os resultados ao trocar de tipo ou ao query ser curto demais
    if (trimmedQuery.length < 2) {
      setResults([]);
      setTotalResults(0);
      setTotalPages(0);
      setError(null);
      return;
    }

    const cacheKey = `search:tmdb:${mediaType}:${trimmedQuery.toLowerCase()}`;
    if (fetchTrigger === 0) {
      const cached = getClientCache<SearchResult>(cacheKey);
      if (cached) {
        setResults(cached.results);
        setTotalResults(cached.totalResults);
        setTotalPages(cached.totalPages);
        setError(null);
        setIsLoading(false);
        return;
      }
    }

    let cancelled = false;
    const controller = new AbortController();

    const timerId = setTimeout(async () => {
      setIsLoading(true);
      setError(null);

      try {
        const response = await apiFetch(
          `/tmdb/search?q=${encodeURIComponent(trimmedQuery)}&type=${mediaType}`,
          { signal: controller.signal }
        );

        if (!response.ok) {
          const body = await response.json() as { error?: string };
          throw new Error(body.error ?? `Erro HTTP ${response.status}`);
        }

        const data: SearchResult = await response.json() as SearchResult;

        if (!cancelled) {
          setResults(data.results);
          setTotalResults(data.totalResults);
          setTotalPages(data.totalPages);
          setClientCache(cacheKey, data, CLIENT_SEARCH_TTL_MS);
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        if (!cancelled) {
          const message = err instanceof Error ? err.message : 'Erro desconhecido na busca.';
          setError(message);
          setResults([]);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }, DEBOUNCE_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timerId);
      controller.abort();
    };
  }, [query, mediaType, fetchTrigger]);

  return { results, totalResults, totalPages, isLoading, error, refetch };
}
