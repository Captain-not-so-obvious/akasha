import { prisma } from '../lib/prisma.js';
import { generateFriendCode, generateInitialUsername } from '../lib/friendCode.js';
import { FastifyRequest, FastifyReply } from 'fastify';
import { getBaseUrl } from '../lib/baseUrl.js';
import {
  verifySupabaseAccessToken,
  isProfileReadyCached,
  markProfileReadyCached,
} from '../lib/supabaseAuth.js';

// Estende o tipo do Fastify para incluir userId — sem uso de 'any'
declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
  }
}

export async function authMiddleware(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  // Extrai tokens em ordem de prioridade estrita:
  // 1. Cabeçalho Authorization: Bearer <token> (gerenciado dinamicamente pelo cliente Supabase com auto-refresh)
  // 2. Cookie HttpOnly access_token (armazenado pelo navegador)
  // 3. Query string (?token=...) (para SSE/MCP)
  const candidateTokens: string[] = [];

  if (request.headers.authorization?.startsWith('Bearer ')) {
    const bearer = request.headers.authorization.split(' ')[1]?.trim();
    if (bearer) candidateTokens.push(bearer);
  }

  if (request.cookies?.access_token) {
    const cookieToken = request.cookies.access_token.trim();
    if (cookieToken && !candidateTokens.includes(cookieToken)) {
      candidateTokens.push(cookieToken);
    }
  }

  const queryToken = (request.query as Record<string, string | undefined>)?.token?.trim();
  if (queryToken && !candidateTokens.includes(queryToken)) {
    request.log.warn('Aviso de Segurança: Uso desaconselhado de token na query string (?token=). Prefira o cabeçalho Authorization: Bearer <token>.');
    candidateTokens.push(queryToken);
  }

  if (candidateTokens.length === 0 && !request.cookies?.refresh_token) {
    const baseUrl = getBaseUrl(request);
    reply.header(
      'WWW-Authenticate',
      `Bearer realm="akasha", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
    );
    await reply.status(401).send({ error: 'Token de autenticação ausente.' });
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET;

  if (!supabaseUrl || !anonKey || !jwtSecret) {
    request.log.error('SUPABASE_URL, SUPABASE_ANON_KEY ou SUPABASE_JWT_SECRET não configurado.');
    await reply.status(500).send({ error: 'Erro de configuração do servidor.' });
    return;
  }

  try {
    let userId: string | null = null;
    let email: string | undefined = undefined;
    let avatarUrl: string | undefined = undefined;
    let sawTransientFailure = false;

    // Tenta validar os tokens candidatos na ordem de prioridade (local HS256/JWKS -> remoto em cache)
    for (const token of candidateTokens) {
      const verification = await verifySupabaseAccessToken(token);
      if (verification.user) {
        userId = verification.user.id;
        email = verification.user.email;
        avatarUrl = verification.user.avatarUrl;
        break;
      }
      if (verification.transientFailure) {
        sawTransientFailure = true;
      }
    }

    // Fallback de resiliência: só tenta refresh_token se o access_token realmente falhou sem erro transitório (429/5xx)
    if (!userId && !sawTransientFailure && request.cookies?.refresh_token) {
      try {
        const refreshRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: {
            apikey: anonKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refresh_token: request.cookies.refresh_token }),
        });

        if (refreshRes.ok) {
          const refreshed = (await refreshRes.json()) as {
            access_token: string;
            refresh_token: string;
            user: {
              id: string;
              email?: string;
              user_metadata?: { avatar_url?: string; picture?: string };
            };
          };

          userId = refreshed.user.id;
          email = refreshed.user.email;
          avatarUrl = refreshed.user.user_metadata?.avatar_url || refreshed.user.user_metadata?.picture;

          // Atualiza os cookies HttpOnly para manter a sessão sincronizada
          const isProduction = process.env.NODE_ENV === 'production';
          const cookieOptions = {
            path: '/',
            httpOnly: true,
            secure: isProduction,
            sameSite: isProduction ? ('none' as const) : ('lax' as const),
            maxAge: 60 * 60 * 24 * 7, // 7 dias
          };
          reply.setCookie('access_token', refreshed.access_token, cookieOptions);
          reply.setCookie('refresh_token', refreshed.refresh_token, cookieOptions);
        } else if (refreshRes.status === 429 || refreshRes.status >= 500) {
          sawTransientFailure = true;
          request.log.warn({ status: refreshRes.status }, 'Supabase refresh_token respondeu com sobrecarga/rate limit.');
        }
      } catch (refreshErr) {
        sawTransientFailure = true;
        request.log.warn({ err: refreshErr }, 'Falha na renovação de sessão via refresh_token');
      }
    }

    if (!userId) {
      if (sawTransientFailure) {
        await reply.status(503).send({
          error: 'Serviço de autenticação temporariamente sobrecarregado. Tente novamente em instantes.',
        });
        return;
      }

      reply.header('WWW-Authenticate', 'Bearer realm="akasha", error="invalid_token"');
      await reply.status(401).send({ error: 'Token inválido ou expirado.' });
      return;
    }

    request.userId = userId;

    // Evita consultar o banco em toda requisição se o perfil já foi validado recentemente
    if (!isProfileReadyCached(request.userId)) {
      const existing = await prisma.profile.findUnique({
        where: { id: request.userId },
        select: { id: true, email: true, friendCode: true, avatarUrl: true },
      });

      if (!existing) {
        const friendCode = generateFriendCode();
        const initialUsername = generateInitialUsername(email, friendCode);

        await prisma.profile.create({
          data: {
            id: request.userId,
            email: email || null,
            username: initialUsername,
            friendCode,
            avatarUrl: avatarUrl || null,
          },
        });
      } else if (
        !existing.friendCode ||
        (email && !existing.email) ||
        (!existing.avatarUrl && avatarUrl)
      ) {
        await prisma.profile.update({
          where: { id: request.userId },
          data: {
            ...(email && !existing.email ? { email } : {}),
            ...(!existing.friendCode ? { friendCode: generateFriendCode() } : {}),
            ...(!existing.avatarUrl && avatarUrl ? { avatarUrl } : {}),
          },
        });
      }

      markProfileReadyCached(request.userId);
    }
  } catch (err: unknown) {
    request.log.error({ err }, 'Erro de validação do token');
    reply.header('WWW-Authenticate', 'Bearer realm="akasha", error="invalid_token"');
    await reply.status(401).send({ error: 'Token inválido ou expirado.' });
  }
}

export const verifySupabaseAuth = authMiddleware;
