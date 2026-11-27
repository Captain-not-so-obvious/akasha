# SPEC-024: Resiliência de APIs, Cache TTL Single-Flight e Blindagem contra Rate Limit

| Metadado | Detalhe |
| :--- | :--- |
| **Status** | Implementado & Validado |
| **Versão** | 1.0.0 |
| **Data** | 2026-11-27 |
| **Autor** | Engenharia de Software & Arquitetura Akasha |
| **Alvos** | `backend/src/lib/cache.ts`, `backend/src/server.ts`, `backend/src/routes/auth.routes.ts`, `backend/src/routes/wishlist.routes.ts`, `backend/src/services/tmdb.service.ts`, `backend/src/services/igdb.service.ts`, `backend/src/services/books.service.ts`, `backend/src/services/recommendation.service.ts`, `backend/src/services/game-recommendation.service.ts`, `backend/src/services/book-recommendation.service.ts`, `backend/src/services/comic-recommendation.service.ts`, `backend/src/services/transmedia.service.ts`, `backend/src/services/notification.service.ts`, `frontend/src/lib/api.ts`, `frontend/src/App.tsx`, `frontend/src/pages/Search.tsx`, `frontend/src/hooks/useGameSearch.ts`, `frontend/src/hooks/useBookSearch.ts`, `frontend/src/hooks/useComicSearch.ts` |

---

## 1. Contexto e Diagnóstico de Produção

Em produção (Vercel + Render), a sequência natural de navegação do usuário (pesquisar um título e recarregar a página inicial poucas vezes) provocava bloqueios rápidos (HTTP `429`), falhas `502` na consulta ao TMDB e desaparecimento dos trilhos de recomendação (ML), devido a cinco gargalos estruturais:

1. **Ausência de Cache em Serviços Críticos:** Apenas o módulo de quadrinhos (`comics.service.ts`) possuía cache em memória. Cada carregamento da página inicial repetia 6 a 13 chamadas ao TMDB no motor de recomendações (`recommendation.service.ts`), além de chamadas redundantes a IGDB (`igdb.service.ts`), Google Books (`books.service.ts`) e Transmídia (`transmedia.service.ts`), sem deduplicação de chamadas simultâneas e sem *timeout* explícito no TMDB.
2. **Checagem Repetitiva de Episódios (`POST /notifications/check-episodes`):** Como a `Navbar` remontava a cada mudança de rota em `App.tsx`, cada reload ou transição de tela consultava novamente a API do TMDB para todas as séries com status `watching`.
3. **Ausência de `trustProxy: true` no Fastify:** Atrás do proxy reverso do Render, `req.ip` assumia o IP do balanceador em vez de `X-Forwarded-For`, agrupando requisições no mesmo balde do `@fastify/rate-limit`.
4. **Validação Remota Obrigatória em `GET /auth/me`:** Toda restauração de sessão batia diretamente em `/auth/v1/user` no Supabase Auth em vez de validar o JWT localmente primeiro.
5. **Pré-carregamento Ansioso em `Search.tsx` e Corrida no `refreshSession`:** Abrir `/search` disparava `/games/popular`, `/books/popular` e `/comics/popular` mesmo na aba de Filmes, e múltiplas falhas `401` simultâneas podiam acionar chamadas paralelas a `supabase.auth.refreshSession()` competindo pela rotação de token de uso único.

---

## 2. Solução Arquitetural Implementada

### 2.1 Cache TTL com Evicção e Deduplicação *Single-Flight* (`backend/src/lib/cache.ts`)
* Classe `TtlCache` com capacidade máxima (`1000` entradas, evicção FIFO) para proteger o consumo de memória no container do Render.
* Método `getOrLoad(key, ttlMs, loader, shouldCache)` que:
  * Retorna imediatamente dados válidos dentro do TTL;
  * Deduplica chamadas concorrentes *in-flight* para a mesma chave (apenas 1 requisição externa é executada);
  * Nunca armazena falhas transitórias (`null`, erro ou lista vazia quando `shouldCache` rejeitar).
* Helper `invalidateUserCaches(userId)` acionado nas rotas de mutação de biblioteca (`POST /wishlist`, `PATCH /wishlist/:id`, `DELETE /wishlist/:id`) para limpar instantaneamente recomendações e cooldown de episódios do usuário sem sacrificar consistência.

### 2.2 Cobertura de Cache, Paralelismo e Timeouts nos Serviços
* **`tmdb.service.ts`:** Timeout de `8000ms` via `AbortSignal.timeout`, aviso explícito de HTTP `429` nos logs e cache TTL para detalhes (`30 min`), busca (`10 min`), recomendações/similares (`30 min`), tendências (`15 min`) e último episódio (`30 min`).
* **`igdb.service.ts` & `books.service.ts`:** Timeout de `8000ms` (IGDB) e cache TTL de `10–30 min` para buscas, detalhes, populares e consultas por autor/assunto.
* **Motores de Recomendação (Cinema, Games, Livros, Quadrinhos, Transmídia):** Cache por usuário (`15 min`) invalidado automaticamente após mutações na wishlist. Em `recommendation.service.ts`, as consultas das sementes ao TMDB passaram a ser executadas em paralelo via `Promise.all`.
* **`notification.service.ts`:** Cooldown em memória de `4 horas` por usuário em `checkNewEpisodesForWatching`.

### 2.3 Proxy Confiável e Auth Stateless (`server.ts` & `auth.routes.ts`)
* `Fastify({ trustProxy: true })` habilitado em `backend/src/server.ts`.
* `GET /auth/me` tenta `jwt.verify(token, SUPABASE_JWT_SECRET)` localmente antes de recorrer à chamada remota `/auth/v1/user`.

### 2.4 Otimizações no Frontend (`App.tsx`, `api.ts`, `Search.tsx`, Hooks)
* **Shell Persistente em `App.tsx`:** Rotas protegidas agrupadas em `<Route element={<ProtectedLayout />}>`, evitando remontagem da `Navbar` e do `ConsentGate` durante a navegação.
* **Single-Flight no `apiFetch` (`frontend/src/lib/api.ts`):** `refreshAccessTokenSingleFlight()` garante que múltiplas respostas `401` paralelas compartilhem uma única chamada a `supabase.auth.refreshSession()`.
* **Lazy Fetching por Aba (`Search.tsx`, `useGameSearch.ts`, `useBookSearch.ts`, `useComicSearch.ts`):** Parâmetro `enabled` garante que catálogos populares e buscas só disparem quando a aba respectiva estiver ativa.

---

## 3. Compatibilidade Multiplataforma & Testes
* **TV, Mobile e Desktop:** A navegação D-Pad (`tabIndex={0}`), modais e abas mantêm o comportamento visual idêntico, com carregamento perceptivelmente mais rápido ao alternar entre abas e recarregar a página inicial.
* **Cobertura de Testes:**
  * Backend: `backend/tests/lib/cache.test.ts`, `tmdb.service.test.ts` (cache hit, single-flight e não-cacheamento de 429), `notification.service.test.ts` (cooldown de episódios) e isolamento de cache nas suítes de recomendação.
  * Frontend: `frontend/tests/lib/api.test.ts` (trava single-flight de `refreshSession`) e `useGameSearch.test.ts`, `useBookSearch.test.ts`, `useComicSearch.test.ts` (`enabled=false`).
