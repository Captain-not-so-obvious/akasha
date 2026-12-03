import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { externalFetch, _resetExternalFetchStateForTesting } from '../../src/lib/externalFetch.js';

describe('lib/externalFetch: Concurrency Queue, Retry-After & Circuit Breaker', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    _resetExternalFetchStateForTesting();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    _resetExternalFetchStateForTesting();
  });

  it('deve respeitar o limite máximo de concorrência por provedor (fila FIFO)', async () => {
    let activeCalls = 0;
    let maxObservedActive = 0;
    const resolvers: Array<() => void> = [];

    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          activeCalls++;
          maxObservedActive = Math.max(maxObservedActive, activeCalls);
          resolvers.push(() => {
            activeCalls--;
            resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
          });
        })
    );

    // Provedor 'tmdb' tem maxConcurrent = 3
    const promises = Array.from({ length: 6 }, (_, idx) =>
      externalFetch('tmdb', `https://api.themoviedb.org/3/movie/${idx}`, undefined, {
        maxRetries: 0,
        circuitBreakerMs: 0,
      })
    );

    await Promise.resolve();
    expect(activeCalls).toBe(3);
    expect(maxObservedActive).toBe(3);

    while (resolvers.length > 0) {
      const resolveNext = resolvers.shift();
      resolveNext?.();
      await Promise.resolve();
      await Promise.resolve();
    }

    const responses = await Promise.all(promises);
    expect(responses).toHaveLength(6);
    expect(maxObservedActive).toBe(3);
  });

  it('deve retentar após HTTP 429 respeitando Retry-After quando maxRetries > 0', async () => {
    vi.useFakeTimers();

    const fetchMock = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 429,
          headers: { 'Retry-After': '1' },
        })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    globalThis.fetch = fetchMock;

    const promise = externalFetch(
      'tmdb',
      'https://api.themoviedb.org/3/search/movie?query=dune',
      undefined,
      { maxRetries: 1, circuitBreakerMs: 10_000, maxRetryDelayMs: 2500 }
    );

    await vi.advanceTimersByTimeAsync(1000);
    const res = await promise;

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('deve abrir o circuit breaker após esgotar retentativas em 429 e evitar novas chamadas externas', async () => {
    const fetchMock = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValue(new Response(null, { status: 429 }));

    globalThis.fetch = fetchMock;

    const first = await externalFetch(
      'books',
      'https://www.googleapis.com/books/v1/volumes?q=dune',
      undefined,
      { maxRetries: 0, circuitBreakerMs: 15_000 }
    );
    expect(first.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await externalFetch(
      'books',
      'https://www.googleapis.com/books/v1/volumes?q=foundation',
      undefined,
      { maxRetries: 0, circuitBreakerMs: 15_000 }
    );
    expect(second.status).toBe(429);
    // Circuito aberto: não chama fetch novamente
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
