import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TtlCache, apiCache, invalidateUserCaches } from '../../src/lib/cache.js';

describe('lib/cache: TtlCache & Single-Flight Deduplication', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiCache.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('deve armazenar e recuperar valores dentro do TTL e expirar após o prazo', () => {
    const cache = new TtlCache(10);
    cache.set('k1', { title: 'Matrix' }, 5000);

    expect(cache.get<{ title: string }>('k1')).toEqual({ title: 'Matrix' });

    vi.advanceTimersByTime(5001);
    expect(cache.get('k1')).toBeNull();
  });

  it('deve aplicar evicção FIFO quando atingir capacidade máxima', () => {
    const cache = new TtlCache(2);
    cache.set('a', 1, 10000);
    cache.set('b', 2, 10000);
    cache.set('c', 3, 10000);

    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).toBe(2);
    expect(cache.get('c')).toBe(3);
  });

  it('deve deduplicar chamadas concorrentes in-flight (single-flight) para a mesma chave', async () => {
    const cache = new TtlCache(10);
    let resolveLoader!: (value: string) => void;
    const loader = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const p1 = cache.getOrLoad('tmdb:search:batman', 60000, loader);
    const p2 = cache.getOrLoad('tmdb:search:batman', 60000, loader);
    const p3 = cache.getOrLoad('tmdb:search:batman', 60000, loader);

    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoader('resultado-unico');
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toBe('resultado-unico');
    expect(r2).toBe('resultado-unico');
    expect(r3).toBe('resultado-unico');

    // Chamada subsequente deve vir do cache sem chamar loader
    const r4 = await cache.getOrLoad('tmdb:search:batman', 60000, loader);
    expect(r4).toBe('resultado-unico');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('não deve cachear valores rejeitados pelo predicado shouldCache (ex: falhas transitórias)', async () => {
    const cache = new TtlCache(10);
    const loader = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('ok');

    const first = await cache.getOrLoad('key', 60000, loader, (v) => v !== null);
    expect(first).toBeNull();

    const second = await cache.getOrLoad('key', 60000, loader, (v) => v !== null);
    expect(second).toBe('ok');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('invalidateUserCaches deve remover todos os caches de recomendação e checagem de episódios do usuário', () => {
    apiCache.set('rec:movie:user-1:all:12', ['m1'], 60000);
    apiCache.set('rec:game:user-1:12', ['g1'], 60000);
    apiCache.set('rec:book:user-1:12', ['b1'], 60000);
    apiCache.set('rec:comic:user-1:all:12', ['c1'], 60000);
    apiCache.set('rec:transmedia:user-1:10', ['t1'], 60000);
    apiCache.set('episodes:check:user-1', true, 60000);
    apiCache.set('rec:movie:user-2:all:12', ['other-user'], 60000);

    invalidateUserCaches('user-1');

    expect(apiCache.get('rec:movie:user-1:all:12')).toBeNull();
    expect(apiCache.get('rec:game:user-1:12')).toBeNull();
    expect(apiCache.get('rec:book:user-1:12')).toBeNull();
    expect(apiCache.get('rec:comic:user-1:all:12')).toBeNull();
    expect(apiCache.get('rec:transmedia:user-1:10')).toBeNull();
    expect(apiCache.get('episodes:check:user-1')).toBeNull();
    expect(apiCache.get('rec:movie:user-2:all:12')).toEqual(['other-user']);
  });
});
