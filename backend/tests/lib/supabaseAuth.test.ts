import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  verifySupabaseAccessToken,
  _clearSupabaseAuthCachesForTesting,
} from '../../src/lib/supabaseAuth.js';

describe('lib/supabaseAuth: HS256, ES256 JWKS, Cache Remoto & Proteção contra 429', () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    _clearSupabaseAuthCachesForTesting();
    vi.restoreAllMocks();
    process.env = {
      ...originalEnv,
      SUPABASE_URL: 'https://project.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_JWT_SECRET: 'super-secret-hs256-key-for-tests-only',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    _clearSupabaseAuthCachesForTesting();
  });

  it('deve validar token HS256 localmente sem consultar o Supabase', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    const token = jwt.sign(
      {
        sub: 'user-hs256',
        email: 'hs256@akasha.app',
        role: 'authenticated',
        user_metadata: { avatar_url: 'https://img.example/a.png' },
      },
      process.env.SUPABASE_JWT_SECRET!,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const result = await verifySupabaseAccessToken(token);
    expect(result.transientFailure).toBe(false);
    expect(result.user?.id).toBe('user-hs256');
    expect(result.user?.email).toBe('hs256@akasha.app');
    expect(result.user?.avatarUrl).toBe('https://img.example/a.png');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deve validar token ES256 localmente usando JWKS público em cache', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const publicJwk = publicKey.export({ format: 'jwk' });
    const jwksPayload = {
      keys: [{ ...publicJwk, kid: 'es256-key-1', alg: 'ES256', use: 'sig' }],
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(jwksPayload), { status: 200 })
    );
    globalThis.fetch = fetchMock;

    const token = jwt.sign(
      {
        sub: 'user-es256',
        email: 'es256@akasha.app',
      },
      privateKey,
      { algorithm: 'ES256', keyid: 'es256-key-1', expiresIn: '1h' }
    );

    const first = await verifySupabaseAccessToken(token);
    const second = await verifySupabaseAccessToken(token);

    expect(first.transientFailure).toBe(false);
    expect(first.user?.id).toBe('user-es256');
    expect(second.user?.id).toBe('user-es256');
    // JWKS deve ser buscado apenas 1 vez e nunca chamar /auth/v1/user
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://project.supabase.co/auth/v1/.well-known/jwks.json',
      { method: 'GET' }
    );
  });

  it('deve cachear resposta do fallback remoto /auth/v1/user evitando chamadas repetidas', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'user-remote',
          email: 'remote@akasha.app',
          user_metadata: { picture: 'https://img.example/p.png' },
        }),
        { status: 200 }
      )
    );
    globalThis.fetch = fetchMock;

    // Token HS256 assinado com outro segredo para forçar fallback remoto
    const rotatedToken = jwt.sign(
      { sub: 'user-remote', email: 'remote@akasha.app' },
      'different-rotated-secret',
      { algorithm: 'HS256', expiresIn: '10m' }
    );

    const first = await verifySupabaseAccessToken(rotatedToken);
    const second = await verifySupabaseAccessToken(rotatedToken);

    expect(first.user?.id).toBe('user-remote');
    expect(second.user?.id).toBe('user-remote');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deve sinalizar transientFailure=true quando /auth/v1/user responder HTTP 429 ou 500', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    globalThis.fetch = fetchMock;

    const tokenA = jwt.sign({ sub: 'u1' }, 'other-secret-a', { algorithm: 'HS256', expiresIn: '10m' });
    const tokenB = jwt.sign({ sub: 'u2' }, 'other-secret-b', { algorithm: 'HS256', expiresIn: '10m' });

    const res429 = await verifySupabaseAccessToken(tokenA);
    expect(res429.user).toBeNull();
    expect(res429.transientFailure).toBe(true);

    const res500 = await verifySupabaseAccessToken(tokenB);
    expect(res500.user).toBeNull();
    expect(res500.transientFailure).toBe(true);
  });
});
