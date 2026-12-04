import { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  staleAt: number;
}

export interface PersistentCacheRecord<T = unknown> {
  value: T;
  expiresAt: number;
  staleAt: number;
}

export interface PersistentCacheStore {
  get<T>(key: string): Promise<PersistentCacheRecord<T> | null>;
  set<T>(key: string, value: T, expiresAt: number, staleAt: number): Promise<void>;
  delete(key: string): Promise<void>;
  markStaleByPrefix(prefix: string): Promise<void>;
  deleteByPrefix(prefix: string): Promise<void>;
}

export interface GetOrLoadOptions {
  staleTtlMs?: number;
  staleWhileRevalidate?: boolean;
  persist?: boolean;
}

const DEFAULT_MAX_ENTRIES = 1000;
const STALE_FALLBACK_REWARM_MS = 60_000;

/**
 * Cache em memória (L1) com expiração por TTL, janela stale para fallback/SWR,
 * persistência opcional em PostgreSQL (L2), limite de capacidade (evicção FIFO)
 * e deduplicação in-flight (single-flight) para proteger APIs externas contra rajadas e HTTP 429.
 */
export class TtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly refreshInFlight = new Map<string, Promise<void>>();
  private readonly maxEntries: number;
  private readonly persistentStore?: PersistentCacheStore;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES, persistentStore?: PersistentCacheStore) {
    this.maxEntries = maxEntries;
    this.persistentStore = persistentStore;
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    const now = Date.now();
    if (now > entry.staleAt) {
      this.store.delete(key);
      return null;
    }

    if (now > entry.expiresAt) {
      return null;
    }

    return entry.value as T;
  }

  getStale<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (Date.now() > entry.staleAt) {
      this.store.delete(key);
      return null;
    }

    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number, staleTtlMs?: number): void {
    if (ttlMs <= 0 && (!staleTtlMs || staleTtlMs <= 0)) return;

    const now = Date.now();
    const effectiveStaleMs = staleTtlMs ?? Math.max(ttlMs * 12, 1000 * 60 * 60 * 24);
    this.setWithTimestamps(key, value, now + ttlMs, now + Math.max(ttlMs, effectiveStaleMs));
  }

  private setWithTimestamps<T>(key: string, value: T, expiresAt: number, staleAt: number): void {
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
      expiresAt,
      staleAt,
    });
  }

  delete(key: string): void {
    this.store.delete(key);
    if (this.persistentStore) {
      this.persistentStore.delete(key).catch(() => {});
    }
  }

  deleteByPrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
    if (this.persistentStore) {
      this.persistentStore.deleteByPrefix(prefix).catch(() => {});
    }
  }

  markStaleByPrefix(prefix: string): void {
    for (const entry of this.store.entries()) {
      if (entry[0].startsWith(prefix)) {
        entry[1].expiresAt = 0;
      }
    }
    if (this.persistentStore) {
      this.persistentStore.markStaleByPrefix(prefix).catch(() => {});
    }
  }

  clear(): void {
    this.store.clear();
    this.inFlight.clear();
    this.refreshInFlight.clear();
  }

  get size(): number {
    return this.store.size;
  }

  private persistEntry<T>(key: string, value: T, expiresAt: number, staleAt: number, persist: boolean): void {
    if (persist && this.persistentStore) {
      this.persistentStore.set(key, value, expiresAt, staleAt).catch(() => {});
    }
  }

  private triggerBackgroundRefresh<T>(
    key: string,
    ttlMs: number,
    staleTtlMs: number,
    persist: boolean,
    loader: () => Promise<T>,
    shouldCache: (value: T) => boolean
  ): void {
    if (this.refreshInFlight.has(key)) return;

    const refreshPromise = loader()
      .then((result) => {
        if (shouldCache(result)) {
          const now = Date.now();
          const expiresAt = now + ttlMs;
          const staleAt = now + Math.max(ttlMs, staleTtlMs);
          this.setWithTimestamps(key, result, expiresAt, staleAt);
          this.persistEntry(key, result, expiresAt, staleAt, persist);
        }
      })
      .catch(() => {})
      .finally(() => {
        this.refreshInFlight.delete(key);
      });

    this.refreshInFlight.set(key, refreshPromise);
  }

  /**
   * Retorna valor cacheado (L1 RAM -> L2 PostgreSQL) ou executa `loader` garantindo
   * apenas uma requisição em voo por chave simultânea (single-flight).
   * Suporta Stale-While-Revalidate e fallback para dados stale em caso de falha/HTTP 429.
   */
  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    shouldCache: (value: T) => boolean = (value) => value !== null && value !== undefined,
    options?: GetOrLoadOptions
  ): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== null) {
      return cached;
    }

    const existingPromise = this.inFlight.get(key) as Promise<T> | undefined;
    if (existingPromise) {
      return existingPromise;
    }

    const staleTtlMs = options?.staleTtlMs ?? Math.max(ttlMs * 12, 1000 * 60 * 60 * 24);
    const staleWhileRevalidate = options?.staleWhileRevalidate ?? false;
    const persist = options?.persist ?? true;

    const l1StaleEntry = this.store.get(key);
    const l1ValidStale = l1StaleEntry && Date.now() <= l1StaleEntry.staleAt;
    const l1StaleValue = l1ValidStale ? (l1StaleEntry.value as T) : undefined;
    const l1StaleAt = l1ValidStale ? l1StaleEntry.staleAt : 0;
    const l1ExplicitlyInvalidated = l1ValidStale && l1StaleEntry.expiresAt === 0;

    // Caminho síncrono rápido quando há stale expirado naturalmente em L1 com SWR ativo
    if (l1StaleValue !== undefined && staleWhileRevalidate && !l1ExplicitlyInvalidated) {
      this.triggerBackgroundRefresh(key, ttlMs, staleTtlMs, persist, loader, shouldCache);
      return l1StaleValue;
    }

    const runWithFallback = (staleFallback: T | undefined, staleFallbackAt: number): Promise<T> => {
      return loader()
        .then((result) => {
          if (shouldCache(result)) {
            const now = Date.now();
            const expiresAt = now + ttlMs;
            const staleAt = now + Math.max(ttlMs, staleTtlMs);
            this.setWithTimestamps(key, result, expiresAt, staleAt);
            this.persistEntry(key, result, expiresAt, staleAt, persist);
            return result;
          }

          if (staleFallback !== undefined) {
            const rewarmUntil = Math.min(Date.now() + STALE_FALLBACK_REWARM_MS, staleFallbackAt);
            this.setWithTimestamps(key, staleFallback, rewarmUntil, staleFallbackAt);
            return staleFallback;
          }

          return result;
        })
        .catch((err: unknown) => {
          if (staleFallback !== undefined) {
            const rewarmUntil = Math.min(Date.now() + STALE_FALLBACK_REWARM_MS, staleFallbackAt);
            this.setWithTimestamps(key, staleFallback, rewarmUntil, staleFallbackAt);
            return staleFallback;
          }
          throw err;
        });
    };

    if (!persist || !this.persistentStore) {
      const promise = runWithFallback(l1StaleValue, l1StaleAt).finally(() => {
        this.inFlight.delete(key);
      });
      this.inFlight.set(key, promise);
      return promise;
    }

    const persistentStore = this.persistentStore;
    const promise = (async (): Promise<T> => {
      let staleFallback = l1StaleValue;
      let staleFallbackAt = l1StaleAt;

      if (staleFallback === undefined) {
        try {
          const l2Record = await persistentStore.get<T>(key);
          if (l2Record) {
            const now = Date.now();
            if (now <= l2Record.expiresAt) {
              this.setWithTimestamps(key, l2Record.value, l2Record.expiresAt, l2Record.staleAt);
              return l2Record.value;
            }
            if (now <= l2Record.staleAt) {
              staleFallback = l2Record.value;
              staleFallbackAt = l2Record.staleAt;
              this.setWithTimestamps(key, l2Record.value, l2Record.expiresAt, l2Record.staleAt);

              if (staleWhileRevalidate && l2Record.expiresAt !== 0) {
                this.triggerBackgroundRefresh(key, ttlMs, staleTtlMs, persist, loader, shouldCache);
                return l2Record.value;
              }
            }
          }
        } catch {
          // Falha de leitura em L2 degrada graciosamente para busca direta
        }
      }

      return runWithFallback(staleFallback, staleFallbackAt);
    })().finally(() => {
      this.inFlight.delete(key);
    });

    this.inFlight.set(key, promise);
    return promise;
  }
}

interface PrismaApiCacheClient {
  findUnique: (args: { where: { key: string } }) => Promise<{
    value: Prisma.JsonValue;
    expiresAt: Date;
    staleAt: Date;
  } | null>;
  upsert: (args: {
    where: { key: string };
    create: { key: string; value: Prisma.InputJsonValue; expiresAt: Date; staleAt: Date };
    update: { value: Prisma.InputJsonValue; expiresAt: Date; staleAt: Date };
  }) => Promise<unknown>;
  deleteMany: (args: { where: { key?: string | { startsWith: string } } }) => Promise<unknown>;
  updateMany: (args: {
    where: { key: { startsWith: string } };
    data: { expiresAt: Date };
  }) => Promise<unknown>;
}

function getPrismaApiCacheDelegate(): PrismaApiCacheClient | null {
  if (process.env.VITEST) return null;
  const candidate = (prisma as unknown as { apiCache?: PrismaApiCacheClient }).apiCache;
  if (!candidate || typeof candidate.findUnique !== 'function') {
    return null;
  }
  return candidate;
}

export function createPrismaCacheStore(): PersistentCacheStore {
  return {
    async get<T>(key: string): Promise<PersistentCacheRecord<T> | null> {
      const delegate = getPrismaApiCacheDelegate();
      if (!delegate) return null;
      try {
        const row = await delegate.findUnique({ where: { key } });
        if (!row) return null;
        return {
          value: row.value as unknown as T,
          expiresAt: row.expiresAt.getTime(),
          staleAt: row.staleAt.getTime(),
        };
      } catch {
        return null;
      }
    },

    async set<T>(key: string, value: T, expiresAt: number, staleAt: number): Promise<void> {
      const delegate = getPrismaApiCacheDelegate();
      if (!delegate) return;
      try {
        const jsonValue = JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
        await delegate.upsert({
          where: { key },
          create: {
            key,
            value: jsonValue,
            expiresAt: new Date(expiresAt),
            staleAt: new Date(staleAt),
          },
          update: {
            value: jsonValue,
            expiresAt: new Date(expiresAt),
            staleAt: new Date(staleAt),
          },
        });
      } catch {
        // Ignora falha transitória de persistência ou migração pendente
      }
    },

    async delete(key: string): Promise<void> {
      const delegate = getPrismaApiCacheDelegate();
      if (!delegate) return;
      try {
        await delegate.deleteMany({ where: { key } });
      } catch {
        // Ignora erro
      }
    },

    async markStaleByPrefix(prefix: string): Promise<void> {
      const delegate = getPrismaApiCacheDelegate();
      if (!delegate) return;
      try {
        await delegate.updateMany({
          where: { key: { startsWith: prefix } },
          data: { expiresAt: new Date(0) },
        });
      } catch {
        // Ignora erro
      }
    },

    async deleteByPrefix(prefix: string): Promise<void> {
      const delegate = getPrismaApiCacheDelegate();
      if (!delegate) return;
      try {
        await delegate.deleteMany({ where: { key: { startsWith: prefix } } });
      } catch {
        // Ignora erro
      }
    },
  };
}

export const apiCache = new TtlCache(1000, createPrismaCacheStore());

export type CacheDomain = 'movie' | 'tv' | 'game' | 'book' | 'comic';

/**
 * Invalida caches de recomendações (marcando como stale para preservar fallback em 429)
 * e verificação de episódios de um usuário após mutações na biblioteca.
 * Quando `domain` é informado, invalida somente o domínio alterado + `transmedia`.
 */
export function invalidateUserCaches(userId: string, domain?: CacheDomain): void {
  if (!domain) {
    const allPrefixes = [
      `rec:movie:${userId}:`,
      `rec:game:${userId}:`,
      `rec:book:${userId}:`,
      `rec:comic:${userId}:`,
      `rec:transmedia:${userId}:`,
    ];
    for (const prefix of allPrefixes) {
      apiCache.markStaleByPrefix(prefix);
    }
    apiCache.deleteByPrefix(`episodes:check:${userId}`);
    return;
  }

  const domainPrefixMap: Record<CacheDomain, string> = {
    movie: `rec:movie:${userId}:`,
    tv: `rec:movie:${userId}:`,
    game: `rec:game:${userId}:`,
    book: `rec:book:${userId}:`,
    comic: `rec:comic:${userId}:`,
  };

  apiCache.markStaleByPrefix(domainPrefixMap[domain]);
  apiCache.markStaleByPrefix(`rec:transmedia:${userId}:`);

  if (domain === 'tv') {
    apiCache.deleteByPrefix(`episodes:check:${userId}`);
  }
}
