export type ProviderName = 'tmdb' | 'igdb' | 'books' | 'comics';

export interface ProviderConfig {
  maxConcurrent: number;
  minIntervalMs: number;
}

export interface ExternalFetchOptions {
  maxRetries?: number;
  circuitBreakerMs?: number;
  maxRetryDelayMs?: number;
}

interface ProviderState {
  active: number;
  lastStartedAt: number;
  circuitOpenUntil: number;
  queue: Array<() => void>;
}

const DEFAULT_PROVIDER_CONFIGS: Record<ProviderName, ProviderConfig> = {
  tmdb: { maxConcurrent: 3, minIntervalMs: 100 },
  igdb: { maxConcurrent: 2, minIntervalMs: 260 },
  books: { maxConcurrent: 2, minIntervalMs: 150 },
  comics: { maxConcurrent: 2, minIntervalMs: 250 },
};

const providerStates = new Map<ProviderName, ProviderState>();

function getProviderState(provider: ProviderName): ProviderState {
  let state = providerStates.get(provider);
  if (!state) {
    state = {
      active: 0,
      lastStartedAt: 0,
      circuitOpenUntil: 0,
      queue: [],
    };
    providerStates.set(provider, state);
  }
  return state;
}

export function _resetExternalFetchStateForTesting(): void {
  providerStates.clear();
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null, maxRetryDelayMs: number): number {
  const fallbackMs = 800;
  if (!headerValue) return Math.min(fallbackMs, maxRetryDelayMs);

  const numericSeconds = Number(headerValue);
  if (!Number.isNaN(numericSeconds) && Number.isFinite(numericSeconds)) {
    const ms = Math.round(numericSeconds * 1000);
    return Math.min(Math.max(ms, 300), maxRetryDelayMs);
  }

  const parsedDate = Date.parse(headerValue);
  if (!Number.isNaN(parsedDate)) {
    const diffMs = parsedDate - Date.now();
    return Math.min(Math.max(diffMs, 300), maxRetryDelayMs);
  }

  return Math.min(fallbackMs, maxRetryDelayMs);
}

async function acquireSlot(provider: ProviderName, config: ProviderConfig): Promise<void> {
  const state = getProviderState(provider);
  if (state.active >= config.maxConcurrent) {
    await new Promise<void>((resolve) => {
      state.queue.push(resolve);
    });
  }
  state.active++;

  const minInterval = process.env.VITEST ? 0 : config.minIntervalMs;
  if (minInterval > 0) {
    const elapsed = Date.now() - state.lastStartedAt;
    if (elapsed < minInterval) {
      await sleep(minInterval - elapsed);
    }
  }
  state.lastStartedAt = Date.now();
}

function releaseSlot(provider: ProviderName): void {
  const state = getProviderState(provider);
  state.active = Math.max(0, state.active - 1);
  const next = state.queue.shift();
  if (next) {
    next();
  }
}

/**
 * Wrapper resiliente sobre `fetch` com fila FIFO por provedor, controle de concorrência,
 * pacing mínimo entre requisições, retry automático em HTTP 429 respeitando `Retry-After`
 * e circuit breaker temporário para evitar rajadas contra APIs externas.
 */
export async function externalFetch(
  provider: ProviderName,
  url: string,
  init?: RequestInit,
  options?: ExternalFetchOptions
): Promise<Response> {
  const isTest = Boolean(process.env.VITEST);
  const maxRetries = options?.maxRetries ?? (isTest ? 0 : 1);
  const circuitBreakerMs = options?.circuitBreakerMs ?? (isTest ? 0 : 15_000);
  const maxRetryDelayMs = options?.maxRetryDelayMs ?? 2500;
  const config = DEFAULT_PROVIDER_CONFIGS[provider];
  const state = getProviderState(provider);

  if (Date.now() < state.circuitOpenUntil) {
    return new Response(null, {
      status: 429,
      statusText: 'Too Many Requests (Circuit Open)',
    });
  }

  let attempt = 0;
  while (true) {
    await acquireSlot(provider, config);
    let response: Response;
    try {
      if (Date.now() < state.circuitOpenUntil) {
        return new Response(null, {
          status: 429,
          statusText: 'Too Many Requests (Circuit Open)',
        });
      }
      response = init !== undefined ? await fetch(url, init) : await fetch(url);
    } finally {
      releaseSlot(provider);
    }

    if (response.status !== 429) {
      return response;
    }

    if (attempt < maxRetries) {
      attempt++;
      const retryHeader = typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null;
      const delayMs = parseRetryAfterMs(retryHeader, maxRetryDelayMs);
      await sleep(delayMs);
      continue;
    }

    if (circuitBreakerMs > 0) {
      state.circuitOpenUntil = Date.now() + circuitBreakerMs;
      console.warn(
        `[${provider.toUpperCase()}] Circuit breaker aberto por ${Math.round(circuitBreakerMs / 1000)}s após HTTP 429.`
      );
    }
    return response;
  }
}
