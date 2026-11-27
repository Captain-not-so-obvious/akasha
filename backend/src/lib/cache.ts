interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const DEFAULT_MAX_ENTRIES = 1000;

/**
 * Cache em memória com expiração por TTL, limite de capacidade (evicção FIFO)
 * e deduplicação in-flight (single-flight) para evitar rajadas concorrentes em APIs externas.
 */
export class TtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }

    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  deleteByPrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
    this.inFlight.clear();
  }

  get size(): number {
    return this.store.size;
  }

  /**
   * Retorna valor cacheado ou executa `loader` garantindo apenas uma requisição
   * em voo por chave simultânea (single-flight).
   */
  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    shouldCache: (value: T) => boolean = (value) => value !== null && value !== undefined
  ): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== null) {
      return cached;
    }

    const existingPromise = this.inFlight.get(key) as Promise<T> | undefined;
    if (existingPromise) {
      return existingPromise;
    }

    const promise = loader()
      .then((result) => {
        if (shouldCache(result)) {
          this.set(key, result, ttlMs);
        }
        return result;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }
}

export const apiCache = new TtlCache(1000);

/**
 * Invalida caches de recomendações e verificação de episódios de um usuário
 * após mutações na biblioteca (adição, edição ou remoção de itens).
 */
export function invalidateUserCaches(userId: string): void {
  const prefixes = [
    `rec:movie:${userId}:`,
    `rec:game:${userId}:`,
    `rec:book:${userId}:`,
    `rec:comic:${userId}:`,
    `rec:transmedia:${userId}:`,
    `episodes:check:${userId}`,
  ];
  for (const prefix of prefixes) {
    apiCache.deleteByPrefix(prefix);
  }
}
