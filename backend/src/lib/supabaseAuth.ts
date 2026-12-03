import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export interface SupabaseUserMetadata {
  avatar_url?: string;
  picture?: string;
  full_name?: string;
  name?: string;
}

export interface VerifiedSupabaseUser {
  id: string;
  email?: string;
  role?: string;
  avatarUrl?: string;
  user_metadata: SupabaseUserMetadata;
}

export interface VerifyTokenResult {
  user: VerifiedSupabaseUser | null;
  transientFailure: boolean;
}

interface SupabaseJwtPayload {
  sub?: string;
  email?: string;
  role?: string;
  exp?: number;
  user_metadata?: SupabaseUserMetadata;
  avatar_url?: string;
  picture?: string;
}

interface JsonWebKeyEntry {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
}

interface JwksResponse {
  keys?: JsonWebKeyEntry[];
}

interface RemoteUserResponse {
  id: string;
  email?: string;
  role?: string;
  user_metadata?: SupabaseUserMetadata;
}

const JWKS_CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 horas
const REMOTE_TOKEN_CACHE_TTL_MS = 1000 * 60 * 5; // 5 minutos
const PROFILE_READY_CACHE_TTL_MS = 1000 * 60 * 10; // 10 minutos
const MAX_CACHE_SIZE = 1000;

const SYMMETRIC_ALGS = new Set(['HS256', 'HS384', 'HS512']);
const ASYMMETRIC_ALGS = new Set(['ES256', 'ES384', 'ES512', 'RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512']);

let jwksCache: { url: string; keys: JsonWebKeyEntry[]; expiresAt: number } | null = null;
let jwksInFlight: Promise<JsonWebKeyEntry[] | null> | null = null;

const remoteTokenCache = new Map<string, { user: VerifiedSupabaseUser; expiresAt: number }>();
const profileReadyCache = new Map<string, number>();

export function _clearSupabaseAuthCachesForTesting(): void {
  jwksCache = null;
  jwksInFlight = null;
  remoteTokenCache.clear();
  profileReadyCache.clear();
}

export function isProfileReadyCached(userId: string): boolean {
  if (process.env.VITEST) return false;
  const expiresAt = profileReadyCache.get(userId);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    profileReadyCache.delete(userId);
    return false;
  }
  return true;
}

export function markProfileReadyCached(userId: string): void {
  if (process.env.VITEST) return;
  if (profileReadyCache.size >= MAX_CACHE_SIZE) {
    const oldest = profileReadyCache.keys().next().value;
    if (oldest !== undefined) profileReadyCache.delete(oldest);
  }
  profileReadyCache.set(userId, Date.now() + PROFILE_READY_CACHE_TTL_MS);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function mapJwtPayloadToUser(decoded: SupabaseJwtPayload): VerifiedSupabaseUser | null {
  if (!decoded?.sub) return null;
  const metadata = decoded.user_metadata ?? {};
  const avatarUrl =
    metadata.avatar_url ||
    metadata.picture ||
    decoded.avatar_url ||
    decoded.picture;

  return {
    id: decoded.sub,
    email: decoded.email,
    role: decoded.role,
    avatarUrl,
    user_metadata: metadata,
  };
}

async function fetchJwksKeys(supabaseUrl: string): Promise<JsonWebKeyEntry[] | null> {
  const normalizedBase = supabaseUrl.replace(/\/+$/, '');
  const jwksUrl = `${normalizedBase}/auth/v1/.well-known/jwks.json`;

  if (jwksCache && jwksCache.url === jwksUrl && Date.now() <= jwksCache.expiresAt) {
    return jwksCache.keys;
  }

  if (jwksInFlight) {
    return jwksInFlight;
  }

  jwksInFlight = (async () => {
    try {
      const res = await fetch(jwksUrl, { method: 'GET' });
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as JwksResponse;
      const keys = Array.isArray(data.keys) ? data.keys : [];
      if (keys.length > 0) {
        jwksCache = {
          url: jwksUrl,
          keys,
          expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
        };
      }
      return keys;
    } catch {
      return null;
    } finally {
      jwksInFlight = null;
    }
  })();

  return jwksInFlight;
}

function findMatchingJwk(
  keys: JsonWebKeyEntry[],
  kid?: string,
  alg?: string
): JsonWebKeyEntry | null {
  if (kid) {
    const byKid = keys.find((k) => k.kid === kid);
    if (byKid) return byKid;
  }
  if (alg) {
    const byAlg = keys.find((k) => k.alg === alg);
    if (byAlg) return byAlg;
  }
  return keys.length === 1 ? keys[0] : null;
}

function getRemainingExpMs(decodedPayload: unknown): number {
  if (decodedPayload && typeof decodedPayload === 'object' && 'exp' in decodedPayload) {
    const exp = (decodedPayload as { exp?: unknown }).exp;
    if (typeof exp === 'number') {
      return Math.max(0, exp * 1000 - Date.now());
    }
  }
  return REMOTE_TOKEN_CACHE_TTL_MS;
}

/**
 * Valida um access token do Supabase priorizando verificação local stateless
 * (HS256 via SUPABASE_JWT_SECRET ou ES256/RS256 via JWKS público),
 * com cache em memória para fallback remoto e proteção contra loops de 429.
 */
export async function verifySupabaseAccessToken(token: string): Promise<VerifyTokenResult> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET;

  const decodedComplete = jwt.decode(token, { complete: true });
  const alg =
    decodedComplete && typeof decodedComplete.header?.alg === 'string'
      ? decodedComplete.header.alg
      : undefined;
  const kid =
    decodedComplete && typeof decodedComplete.header?.kid === 'string'
      ? decodedComplete.header.kid
      : undefined;

  // 1A. Validação local simétrica (HS256/HS384/HS512)
  if ((!alg || SYMMETRIC_ALGS.has(alg)) && jwtSecret) {
    try {
      const decoded = jwt.verify(token, jwtSecret) as SupabaseJwtPayload;
      const user = mapJwtPayloadToUser(decoded);
      if (user) {
        return { user, transientFailure: false };
      }
    } catch (err: unknown) {
      if (err instanceof jwt.TokenExpiredError) {
        return { user: null, transientFailure: false };
      }
      // Segredo pode ter rotacionado — tenta fallback remoto abaixo
    }
  }

  // 1B. Validação local assimétrica via JWKS do Supabase (ES256/RS256/etc.)
  if (alg && ASYMMETRIC_ALGS.has(alg) && supabaseUrl) {
    const keys = await fetchJwksKeys(supabaseUrl);
    if (keys && keys.length > 0) {
      const matched = findMatchingJwk(keys, kid, alg);
      if (matched) {
        try {
          const publicKey = crypto.createPublicKey({
            key: matched as unknown as crypto.JsonWebKey,
            format: 'jwk',
          });
          const decoded = jwt.verify(token, publicKey) as SupabaseJwtPayload;
          const user = mapJwtPayloadToUser(decoded);
          if (user) {
            return { user, transientFailure: false };
          }
        } catch (err: unknown) {
          if (err instanceof jwt.TokenExpiredError) {
            return { user: null, transientFailure: false };
          }
          // Chave pode ter rotacionado — tenta fallback remoto abaixo
        }
      }
    }
  }

  // 2. Cache em memória de tokens já validados remotamente (keyed por SHA-256)
  const tokenHash = hashToken(token);
  const cachedRemote = remoteTokenCache.get(tokenHash);
  if (cachedRemote) {
    if (Date.now() <= cachedRemote.expiresAt) {
      return { user: cachedRemote.user, transientFailure: false };
    }
    remoteTokenCache.delete(tokenHash);
  }

  // 3. Fallback remoto no Supabase Auth
  if (!supabaseUrl) {
    return { user: null, transientFailure: false };
  }

  try {
    const normalizedBase = supabaseUrl.replace(/\/+$/, '');
    const res = await fetch(`${normalizedBase}/auth/v1/user`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: anonKey || '',
      },
    });

    if (res.ok) {
      const remoteUser = (await res.json()) as RemoteUserResponse;
      const metadata = remoteUser.user_metadata ?? {};
      const user: VerifiedSupabaseUser = {
        id: remoteUser.id,
        email: remoteUser.email,
        role: remoteUser.role,
        avatarUrl: metadata.avatar_url || metadata.picture,
        user_metadata: metadata,
      };

      const remainingExpMs = getRemainingExpMs(decodedComplete?.payload);
      const ttlMs = Math.min(REMOTE_TOKEN_CACHE_TTL_MS, remainingExpMs);
      if (ttlMs > 0) {
        if (remoteTokenCache.size >= MAX_CACHE_SIZE) {
          const oldest = remoteTokenCache.keys().next().value;
          if (oldest !== undefined) remoteTokenCache.delete(oldest);
        }
        remoteTokenCache.set(tokenHash, {
          user,
          expiresAt: Date.now() + ttlMs,
        });
      }

      return { user, transientFailure: false };
    }

    if (res.status === 429 || res.status >= 500) {
      console.warn(
        `[Auth] Supabase /auth/v1/user respondeu HTTP ${res.status} — abortando fallback de refresh_token para evitar loop de rate limit.`
      );
      return { user: null, transientFailure: true };
    }

    return { user: null, transientFailure: false };
  } catch {
    return { user: null, transientFailure: true };
  }
}
