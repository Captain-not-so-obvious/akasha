import { supabase } from './supabase';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:3000';

let refreshInFlight: Promise<string | null> | null = null;

/**
 * Executa refreshSession com single-flight lock para evitar corrida de rotação
 * de refresh_token quando múltiplas requisições simultâneas retornam 401.
 */
async function refreshAccessTokenSingleFlight(): Promise<string | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const { data: refreshData } = await supabase.auth.refreshSession();
      return refreshData?.session?.access_token ?? null;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

/**
 * Função auxiliar centralizada para requisições ao backend do Akasha.
 * Garante o envio de cookies (credentials: 'include') e injeta automaticamente
 * o token de autenticação Supabase via cabeçalho 'Authorization: Bearer <token>',
 * prevenindo falhas de 401 provocadas pelo bloqueio de cookies terceiros em navegadores.
 */
export async function apiFetch(endpoint: string, options: RequestInit = {}): Promise<Response> {
  const { data: { session } } = await supabase.auth.getSession();

  const headers = new Headers(options.headers || {});

  const hasBody = options.body !== undefined && options.body !== null && options.body !== '';
  if (hasBody && !headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (session?.access_token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${session.access_token}`);
  }

  const url = endpoint.startsWith('http')
    ? endpoint
    : `${BACKEND_URL}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;

  const isGet = !options.method || options.method.toUpperCase() === 'GET';

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (networkErr) {
    if (options.signal?.aborted) {
      throw networkErr;
    }
    // Tolerância a falhas transitórias de conexão durante hot-reloads ou oscilações de rede (GET idempotente)
    if (isGet) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      res = await fetch(url, {
        ...options,
        headers,
        credentials: 'include',
      });
    } else {
      throw networkErr;
    }
  }

  // Se a requisição falhar com 401 (token expirado), tenta renovar a sessão com trava single-flight e retentar
  if (res.status === 401) {
    const refreshedToken = await refreshAccessTokenSingleFlight();
    if (refreshedToken) {
      headers.set('Authorization', `Bearer ${refreshedToken}`);
      res = await fetch(url, {
        ...options,
        headers,
        credentials: 'include',
      });
    }
  }

  return res;
}
