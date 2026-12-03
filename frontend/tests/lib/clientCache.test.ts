import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getClientCache,
  setClientCache,
  invalidateClientCacheByPrefix,
  clearClientCache,
} from '../../src/lib/clientCache';

describe('lib/clientCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    clearClientCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
    clearClientCache();
  });

  it('deve armazenar e recuperar valores dentro do TTL e expirar após o prazo', () => {
    setClientCache('rec:movie:all:12', [{ id: 1 }], 5000);
    expect(getClientCache<Array<{ id: number }>>('rec:movie:all:12')).toEqual([{ id: 1 }]);

    vi.advanceTimersByTime(5001);
    expect(getClientCache('rec:movie:all:12')).toBeNull();
  });

  it('deve persistir no sessionStorage para sobreviver a recarregamentos', () => {
    setClientCache('search:tmdb:movie:dune', { results: ['Duna'] }, 60_000);
    const raw = sessionStorage.getItem('akasha_cache:search:tmdb:movie:dune');
    expect(raw).toContain('Duna');
  });

  it('deve invalidar entradas por prefixo tanto na memória quanto no sessionStorage', () => {
    setClientCache('rec:movie:all:12', ['m1'], 60_000);
    setClientCache('rec:game:12', ['g1'], 60_000);
    setClientCache('search:tmdb:movie:batman', ['s1'], 60_000);

    invalidateClientCacheByPrefix('rec:');

    expect(getClientCache('rec:movie:all:12')).toBeNull();
    expect(getClientCache('rec:game:12')).toBeNull();
    expect(getClientCache('search:tmdb:movie:batman')).toEqual(['s1']);
  });

  it('deve limpar todas as chaves do Akasha no clearClientCache sem apagar outras chaves do sessionStorage', () => {
    sessionStorage.setItem('other_app_key', 'preserve-me');
    setClientCache('rec:movie:all:12', ['m1'], 60_000);

    clearClientCache();

    expect(getClientCache('rec:movie:all:12')).toBeNull();
    expect(sessionStorage.getItem('other_app_key')).toBe('preserve-me');
  });
});
