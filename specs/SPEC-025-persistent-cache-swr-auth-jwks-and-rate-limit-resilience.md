# SPEC-025: Cache Persistente L1/L2 (PostgreSQL), Stale-While-Revalidate, Auth JWKS e Controle de Concorrência

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | Implementado & Validado |
| **Versão** | 1.0.0 |
| **Data** | 2026-12-03 |
| **Autor** | Engenharia de Software & Arquitetura Akasha |
| **Alvos** | `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261203160000_api_cache/migration.sql`, `backend/src/lib/cache.ts`, `backend/src/lib/supabaseAuth.ts`, `backend/src/lib/externalFetch.ts`, `backend/src/middlewares/auth.middleware.ts`, `backend/src/routes/auth.routes.ts`, `backend/src/server.ts`, `backend/src/services/retention.service.ts`, `backend/src/services/tmdb.service.ts`, `backend/src/services/igdb.service.ts`, `backend/src/services/books.service.ts`, `backend/src/services/comics.service.ts`, `backend/src/services/recommendation.service.ts`, `backend/src/services/game-recommendation.service.ts`, `backend/src/services/book-recommendation.service.ts`, `backend/src/services/comic-recommendation.service.ts`, `backend/src/services/transmedia.service.ts`, `frontend/src/lib/clientCache.ts`, `frontend/src/lib/api.ts`, `frontend/src/pages/Library.tsx`, `frontend/src/hooks/useWishlist.ts`, `frontend/src/hooks/useSearch.ts`, `frontend/src/hooks/useRecommendations.ts`, `frontend/src/hooks/useGameRecommendations.ts`, `frontend/src/hooks/useBookRecommendations.ts`, `frontend/src/hooks/useComicRecommendations.ts`, `frontend/src/hooks/useTransmedia.ts`, `frontend/src/hooks/useAuth.tsx` |

---

## 1. Contexto e Diagnóstico Pós-SPEC-024 (Render Free Tier + Vercel)

Mesmo após a introdução do cache em memória (`TtlCache`), a operação em produção no **Render Free Tier** ainda apresentava falhas HTTP `429`, degradação em cascata entre serviços externos e desaparecimento dos trilhos de recomendações após poucos recarregamentos devido a cinco fatores:

1. **Volatilidade de Cache em RAM no Render Free Tier:** O container hiberna após ociosidade e reinicia em deploys, zerando todo o `TtlCache` em memória. Cada despertar exigia reconstrução integral de recomendações e catálogos.
2. **Queda Silenciosa das Recomendações em Caso de 429:** Sem janela *stale* nem *Stale-While-Revalidate* (SWR), um `429` ou timeout fazia os serviços retornarem `[]` e a UI ocultava todos os trilhos.
3. **Tempestade de Autenticação e Refresh no Supabase Auth:** Tokens assimétricos (`ES256`/`RS256` emitidos em projetos Supabase modernos) falhavam na verificação `HS256` local, caindo no fallback remoto `/auth/v1/user` em toda requisição. Quando o Supabase Auth respondia `429`, o middleware ainda tentava `grant_type=refresh_token` e retornava `401`, disparando um loop no `apiFetch` do frontend.
4. **Rajadas Concorrentes de Saída & IP Compartilhado:** Motores de recomendação e serviços externos disparavam chamadas paralelas sem fila por provedor, sem `Retry-After` backoff e sem circuit breaker; além disso, o plugin `@fastify/rate-limit` era registrado antes do `@fastify/cors`.
5. **N+1 Silencioso de Itens Legados na Biblioteca (`Library.tsx` & `useWishlist.ts`):** `Library.tsx` adicionava filmes/séries sem enviar `title`/`coverUrl` (gravando `'Sem título'`), forçando `useWishlist.ts` a disparar chamadas paralelas a `/tmdb/:type/:id` em todo carregamento da Biblioteca e da Busca sem persistir a cura no banco.

---

## 2. Arquitetura Zero-Cost Implementada

### 2.1 Cache em 2 Camadas (L1 RAM + L2 PostgreSQL) com SWR (`cache.ts` & `schema.prisma`)
* Novo modelo Prisma `ApiCache` (`api_cache`) armazenando `key`, `value` (`JsonB`), `expiresAt` e `staleAt` diretamente no Supabase PostgreSQL já existente (**custo R$ 0**).
* `TtlCache.getOrLoad()` consulta L1 RAM → L2 PostgreSQL → upstream, com:
  * **Stale-While-Revalidate (`staleWhileRevalidate: true`):** retorna dados dentro da janela `staleAt` instantaneamente e atualiza L1+L2 em segundo plano via *single-flight*.
  * **Fallback Resiliente a 429:** se o *loader* retornar valor rejeitado por `shouldCache` (`[]`, `null`) ou lançar erro, devolve o último registro *stale* válido e reaquece L1 por 60s.
  * **Invalidação Suave e por Domínio (`invalidateUserCaches(userId, domain)`):** mutações em `/wishlist` expiram o TTL fresco (`expiresAt = 0`) apenas do domínio modificado + `transmedia`, preservando os demais domínios e mantendo o último resultado válido como fallback se a API externa estiver limitada.
  * **TTL Orientado a Eventos (7 dias / Stale 30 dias):** recomendações permanecem cacheadas no Supabase por até 7 dias (e 30 min no `sessionStorage` do frontend), sendo recalculadas na prática apenas quando o usuário adiciona, avalia ou remove obras do domínio correspondente.
  * **Auto-Cura Silenciosa de Metadados:** `PATCH /wishlist/:id` detecta quando apenas `title`, `coverUrl`, `releaseYear` ou `extraMeta` são enviados (sem mudança de `status`, `userRating` ou `notes`) e persiste os dados sem gerar evento `STATUS_CHANGED` nem invalidar recomendações.
* **Expurgo LGPD/Manutenção (`retention.service.ts`):** `purgeExpiredApiCache()` remove entradas com `staleAt` expirado no ciclo diário sem alterar dados pessoais.

### 2.2 Verificação JWT Local JWKS & Proteção contra Tempestade de Refresh (`supabaseAuth.ts`, `auth.middleware.ts`, `auth.routes.ts`, `server.ts`)
* `verifySupabaseAccessToken()` suporta **HS256/384/512** (via `SUPABASE_JWT_SECRET`) e **ES256/RS256/PS256** via JWKS público em cache (`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`, TTL 6h).
* Cache em memória por hash SHA-256 para o fallback remoto `/auth/v1/user` (TTL máx. 5 min) e cache de prontidão de perfil (`profileReadyCache`, 10 min) no `authMiddleware`.
* Respostas `429`/`5xx` do Supabase Auth sinalizam `transientFailure: true`: abortam o fallback de `refresh_token` e retornam HTTP `503` (evitando rotação destrutiva no cliente).
* Em `server.ts`, `@fastify/cors` foi movido para **antes** de `@fastify/rate-limit`, requisições `OPTIONS` entram na `allowList` e bloqueios Fastify registram log explícito com `source: 'fastify-rate-limit'`.

### 2.3 Fila de Concorrência, Backoff `Retry-After` e Circuit Breaker (`externalFetch.ts` & Services)
* `externalFetch(provider, url, init, options)` impõe limite de concorrência FIFO e espaçamento mínimo por provedor (`tmdb`, `igdb`, `books`, `comics`), realiza retry respeitando `Retry-After` e abre circuit breaker temporário (15s) após exaustão de `429`.
* `tmdb.service.ts` passa a aceitar `TMDB_API_BASE_URL` opcional para permitir proxy gratuito (ex: Cloudflare Worker) caso o IP compartilhado do Render Free Tier sofra bloqueio severo.
* `recommendation.service.ts` reduz o fan-out inicial de 6 para 4 sementes e todos os motores de recomendação utilizam TTL fresco orientado a eventos de **7 dias** com janela stale SWR de **30 dias**.

### 2.4 Eliminação de N+1, Auto-Cura e Cache no Frontend
* `clientCache.ts` armazena buscas (3 min) e recomendações (5 min) em memória + `sessionStorage` (`akasha_cache:*`), invalidando prefixo `rec:` em mutações da biblioteca e limpando no `signOut`.
* `useSearch.ts` usa `AbortController` para cancelar buscas obsoletas (com guarda em `apiFetch` para não retentar requisições abortadas).
* `Library.tsx` e `Search.tsx` passam `title`, `coverUrl`/`posterPath`, `releaseYear` e `extraMeta` ao adicionar itens; `useWishlist.ts` hidrata itens legados sem título em lotes controlados (até 24 por carga, concorrência 2) e dispara `PATCH /wishlist/:id` silencioso para auto-curar registros antigos no PostgreSQL.
* `useAuth.tsx` estabiliza a referência de `user` (comparando `id` e `email`) evitando re-disparos duplicados em `Navbar` e `ConsentGate`.

---

## 3. Compatibilidade Multiplataforma & Testes
* **TV, Mobile e Desktop:** Nenhuma mudança nos contratos visuais, `tabIndex={0}` ou fluxos D-Pad/touch; recomendações deixam de sumir em oscilações de rede e recarregamentos repetidos.
* **Cobertura de Testes:**
  * Backend: `cache.test.ts` (L2 store, SWR, stale fallback em 429 e `markStaleByPrefix`), `externalFetch.test.ts` (concorrência FIFO, `Retry-After` e circuit breaker) e `supabaseAuth.test.ts` (HS256, ES256 JWKS, cache remoto e `transientFailure`).
  * Frontend: `clientCache.test.ts` (TTL, `sessionStorage`, invalidação por prefixo e limpeza seletiva).
