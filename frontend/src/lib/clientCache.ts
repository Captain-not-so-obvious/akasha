interface ClientCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const STORAGE_PREFIX = 'akasha_cache:';
const memoryCache = new Map<string, ClientCacheEntry<unknown>>();

function getSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Modo privado ou ambiente sem sessionStorage
  }
  return null;
}

export function getClientCache<T>(key: string): T | null {
  const now = Date.now();
  const memEntry = memoryCache.get(key);
  if (memEntry) {
    if (now <= memEntry.expiresAt) {
      return memEntry.value as T;
    }
    memoryCache.delete(key);
  }

  const storage = getSessionStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as ClientCacheEntry<T>;
    if (!parsed || typeof parsed.expiresAt !== 'number' || now > parsed.expiresAt) {
      storage.removeItem(`${STORAGE_PREFIX}${key}`);
      return null;
    }

    memoryCache.set(key, parsed);
    return parsed.value;
  } catch {
    return null;
  }
}

export function setClientCache<T>(key: string, value: T, ttlMs: number): void {
  if (ttlMs <= 0) return;

  const entry: ClientCacheEntry<T> = {
    value,
    expiresAt: Date.now() + ttlMs,
  };

  memoryCache.set(key, entry);

  const storage = getSessionStorage();
  if (!storage) return;

  try {
    storage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(entry));
  } catch {
    // Ignora quota excedida no sessionStorage
  }
}

export function invalidateClientCacheByPrefix(prefix: string): void {
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }

  const storage = getSessionStorage();
  if (!storage) return;

  try {
    const fullPrefix = `${STORAGE_PREFIX}${prefix}`;
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const storageKey = storage.key(i);
      if (storageKey && storageKey.startsWith(fullPrefix)) {
        keysToRemove.push(storageKey);
      }
    }
    for (const storageKey of keysToRemove) {
      storage.removeItem(storageKey);
    }
  } catch {
    // Ignora erro de acesso ao storage
  }
}

export function clearClientCache(): void {
  memoryCache.clear();

  const storage = getSessionStorage();
  if (!storage) return;

  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const storageKey = storage.key(i);
      if (storageKey && storageKey.startsWith(STORAGE_PREFIX)) {
        keysToRemove.push(storageKey);
      }
    }
    for (const storageKey of keysToRemove) {
      storage.removeItem(storageKey);
    }
  } catch {
    // Ignora erro de acesso ao storage
  }
}
