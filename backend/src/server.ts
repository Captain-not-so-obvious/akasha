import Fastify, { FastifyRequest, FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { wishlistRoutes } from './routes/wishlist.routes.js';
import { tmdbRoutes } from './routes/tmdb.routes.js';
import { recommendationRoutes } from './routes/recommendation.routes.js';
import { mcpRoutes } from './routes/mcp.routes.js';
import { authRoutes } from './routes/auth.routes.js';
import { oauthRoutes } from './routes/oauth.routes.js';
import { friendsRoutes } from './routes/friends.routes.js';
import { profileRoutes } from './routes/profile.routes.js';
import { feedRoutes } from './routes/feed.routes.js';
import { notificationRoutes } from './routes/notification.routes.js';
import { gamesRoutes } from './routes/games.routes.js';
import { booksRoutes } from './routes/books.routes.js';
import { comicsRoutes } from './routes/comics.routes.js';
import { transmediaRoutes } from './routes/transmedia.routes.js';
import { privacyRoutes } from './routes/privacy.routes.js';
import { stripSensitiveQuery } from './lib/sanitizeUrl.js';
import { initRetentionSchedule } from './services/retention.service.js';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { getBaseUrl } from './lib/baseUrl.js';

const fastify = Fastify({
  trustProxy: true,
  logger: {
    transport:
      process.env.NODE_ENV === 'development'
        ? { target: 'pino-pretty', options: { colorize: true } }
        : undefined,
    redact: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'req.headers["x-api-key"]',
    ],
    serializers: {
      req(req) {
        return {
          method: req.method,
          url: stripSensitiveQuery(req.url),
          hostname: req.hostname,
          remoteAddress: req.ip,
        };
      },
    },
  },
});

// Registrar parser tolerante para application/json (aceita corpo vazio sem lançar FST_ERR_CTP_EMPTY_JSON_BODY)
fastify.addContentTypeParser(
  'application/json',
  { parseAs: 'string' },
  (_req, body, done) => {
    if (!body || (typeof body === 'string' && body.trim() === '')) {
      done(null, undefined);
      return;
    }
    try {
      const parsed = JSON.parse(body as string);
      done(null, parsed);
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error('Corpo da requisição JSON inválido');
      Object.assign(error, { statusCode: 400 });
      done(error, undefined);
    }
  }
);

// Registrar parser para application/x-www-form-urlencoded (padrão de requisições OAuth)
fastify.addContentTypeParser(
  'application/x-www-form-urlencoded',
  { parseAs: 'string' },
  (_req, body, done) => {
    try {
      const parsed = Object.fromEntries(new URLSearchParams(body as string));
      done(null, parsed);
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error('Corpo url-encoded inválido');
      done(error, undefined);
    }
  }
);

// Registrar plugin de cookie
await fastify.register(cookie);

// Proteção de Cabeçalhos HTTP (Helmet) & Anti-Clickjacking (CSP / frame-ancestors: 'none')
await fastify.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https:', 'http:'],
      scriptSrc: ["'self'"],
      frameAncestors: ["'none'"], // Anti-Clickjacking: proíbe carregar páginas em iframe
    },
  },
  frameguard: { action: 'deny' }, // X-Frame-Options: DENY
  crossOriginEmbedderPolicy: false,
});

// CORS Seguro (LGPD Art. 46):
// Registrado antes do rateLimit para garantir headers CORS mesmo em respostas 429 e preflights OPTIONS.
// Restringe cookies e credenciais às origens permitidas (Vercel, localhost e CORS_ALLOWED_ORIGINS)
const allowedOrigins = (
  process.env.CORS_ALLOWED_ORIGINS ||
  process.env.FRONTEND_URL ||
  'http://localhost:5173'
)
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

await fastify.register(cors, {
  origin: (origin, cb) => {
    // Permite chamadas sem header origin (como ferramentas MCP locais, curl, apps server-to-server)
    if (!origin) {
      return cb(null, true);
    }
    // Em desenvolvimento, permite origens localhost
    if (process.env.NODE_ENV !== 'production' && origin.startsWith('http://localhost:')) {
      return cb(null, true);
    }
    const isAllowed = allowedOrigins.includes(origin);
    cb(null, isAllowed);
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'Accept',
    'X-Requested-With',
    'Mcp-Version',
    'Mcp-Session-Id',
    'Last-Event-ID',
  ],
  credentials: true,
});

// Rate Limiting Global: Defesa contra DoS, Brute Force e Quota Exhaustion
const maxRequests = process.env.RATE_LIMIT_MAX
  ? Number(process.env.RATE_LIMIT_MAX)
  : (process.env.NODE_ENV === 'production' ? 600 : 3000);

await fastify.register(rateLimit, {
  max: maxRequests,
  timeWindow: '1 minute',
  allowList: (req) => {
    // Permitir preflight CORS e verificação de integridade sem rate limiting
    if (req.method === 'OPTIONS') return true;
    if (req.url === '/health') return true;
    // Em desenvolvimento, permitir chamadas locais sem choking
    if (process.env.NODE_ENV !== 'production') {
      const ip = req.ip;
      if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') {
        return true;
      }
    }
    return false;
  },
  errorResponseBuilder: (req, context) => {
    fastify.log.warn(
      { ip: req.ip, url: stripSensitiveQuery(req.url), max: context.max },
      '[RateLimit] Limite Fastify atingido'
    );
    return {
      statusCode: 429,
      error: 'Too Many Requests',
      source: 'fastify-rate-limit',
      message: `Limite de taxa de requisições excedido. Tente novamente em ${Math.ceil(context.ttl / 1000)} segundos.`,
    };
  },
});

// Registro de rotas com prefixo
await fastify.register(oauthRoutes, { prefix: '/oauth' });
await fastify.register(authRoutes, { prefix: '/auth' });
await fastify.register(wishlistRoutes, { prefix: '/wishlist' });
await fastify.register(tmdbRoutes, { prefix: '/tmdb' });
await fastify.register(recommendationRoutes, { prefix: '/recommendations' });
await fastify.register(mcpRoutes, { prefix: '/mcp' });
await fastify.register(friendsRoutes, { prefix: '/friends' });
await fastify.register(profileRoutes, { prefix: '/profile' });
await fastify.register(feedRoutes, { prefix: '/feed' });
await fastify.register(notificationRoutes, { prefix: '/notifications' });
await fastify.register(gamesRoutes, { prefix: '/games' });
await fastify.register(booksRoutes, { prefix: '/books' });
await fastify.register(comicsRoutes, { prefix: '/comics' });
await fastify.register(transmediaRoutes, { prefix: '/transmedia' });
await fastify.register(privacyRoutes, { prefix: '/privacy' });

// Re-exporta utilitário getBaseUrl centralizado
export { getBaseUrl };

const sendAuthServerMetadata = async (request: FastifyRequest, reply: FastifyReply) => {
  const baseUrl = getBaseUrl(request);
  return reply.send({
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/oauth/authorize`,
    token_endpoint: `${baseUrl}/oauth/token`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256', 'plain'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    scopes_supported: ['mcp:read', 'mcp:write'],
  });
};

const sendProtectedResourceMetadata = async (request: FastifyRequest, reply: FastifyReply) => {
  const baseUrl = getBaseUrl(request);
  return reply.send({
    resource: `${baseUrl}/mcp`,
    authorization_servers: [baseUrl],
    scopes_supported: ['mcp:read', 'mcp:write'],
  });
};

const sendMcpMetadata = async (request: FastifyRequest, reply: FastifyReply) => {
  const baseUrl = getBaseUrl(request);
  return reply.send({
    name: 'Akasha MCP Server',
    version: '1.0.0',
    description: 'Servidor MCP de entretenimento inteligente do Akasha',
    endpoints: {
      sse: `${baseUrl}/mcp/sse`,
      messages: `${baseUrl}/mcp/message`,
    },
    authentication: {
      type: 'oauth2',
      authorization_server: baseUrl,
    },
  });
};

// Endpoints de Descoberta OAuth 2.0 & OpenID Connect (RFC 8414, RFC 9728 & OIDC)
const authDiscoveryPaths = [
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-authorization-server/*',
  '/.well-known/openid-configuration',
  '/.well-known/openid-configuration/*',
  '/mcp/.well-known/oauth-authorization-server',
  '/mcp/.well-known/oauth-authorization-server/*',
  '/mcp/.well-known/openid-configuration',
  '/mcp/.well-known/openid-configuration/*',
  '/mcp/sse/.well-known/oauth-authorization-server',
  '/mcp/sse/.well-known/oauth-authorization-server/*',
  '/mcp/sse/.well-known/openid-configuration',
  '/mcp/sse/.well-known/openid-configuration/*',
];

for (const path of authDiscoveryPaths) {
  fastify.get(path, sendAuthServerMetadata);
}

const protectedResourcePaths = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/*',
  '/mcp/.well-known/oauth-protected-resource',
  '/mcp/.well-known/oauth-protected-resource/*',
  '/mcp/sse/.well-known/oauth-protected-resource',
  '/mcp/sse/.well-known/oauth-protected-resource/*',
];

for (const path of protectedResourcePaths) {
  fastify.get(path, sendProtectedResourceMetadata);
}

const mcpMetadataPaths = [
  '/.well-known/mcp',
  '/.well-known/mcp.json',
  '/mcp/.well-known/mcp',
  '/mcp/.well-known/mcp.json',
  '/mcp/sse/.well-known/mcp',
  '/mcp/sse/.well-known/mcp.json',
  '/',
];

for (const path of mcpMetadataPaths) {
  fastify.get(path, sendMcpMetadata);
}

// Health check — usado pelo Render para verificar se o servidor está vivo
fastify.get('/health', async () => ({
  status: 'ok',
  timestamp: new Date().toISOString(),
}));

const PORT = Number(process.env.PORT) || 3000;

try {
  await fastify.listen({ port: PORT, host: '0.0.0.0' });
  initRetentionSchedule(fastify.log);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}

// Dev server reload: token resilience and polymorphic wishlist sync
