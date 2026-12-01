# Repeatable Manual Test Procedure — Web Search Failure, Fallback Quality & Knowledge Isolation

This guide verifies end-to-end search error handling, non-technical fallback quality, source attribution/freshness, knowledge-base isolation, and provider recovery across Scenarios A–D.

## Prerequisites

- Dependencies installed (`npm ci` and `npm --prefix backend ci`).
- Test/dev JWT secret set (e.g., `JWT_SECRET="dev-jwt-secret-at-least-32-chars-long"`).
- Port `10000` (or custom `PORT`) available.

---

## Scenario A — Search Enabled (Live Keys or Deterministic Local Verification Corpus)

1. Configure a valid search key (`TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, or `GOOGLE_SEARCH_API_KEY` + `GOOGLE_SEARCH_ENGINE_ID`) — or enable the offline sample corpus (`ALLOW_MOCK_SEARCH=true`, `ALLOW_DEMO_FALLBACK=true`) and start the app:
   ```bash
   PORT=10000 ALLOW_DEMO_FALLBACK=true JWT_SECRET="dev-jwt-secret-at-least-32-chars-long" npm start
   ```
2. Check health & search status:
   - `GET http://localhost:10000/api/health` returns `200 OK` (`status: "healthy"`).
   - `GET http://localhost:10000/api/search/status` confirms active search configuration.
3. Ask `"current US population 2026 OR US population census bureau"` (with valid live keys) or `"What are the latest developments in artificial intelligence?"` (offline verification corpus).
4. **Expected Pass Criteria**:
   - Search is executed and authoritative domains (e.g., `census.gov`) rank highest.
   - Inline citation pills (`[1]`) match expandable **Sources** drawer cards; undated citations show retrieval date (`Retrieved YYYY-MM-DD`).
   - Current estimates, demographic projections, modeled live counters, and historical counts are clearly distinguished.

---

## Scenario B — Search Disabled or Provider Error

1. Start the app with mock search disabled (`ALLOW_MOCK_SEARCH=false`) or toggle Web Search off in the UI, or test an invalid provider key:
   ```bash
   PORT=10000 ALLOW_MOCK_SEARCH=false ALLOW_DEMO_FALLBACK=true JWT_SECRET="dev-jwt-secret-at-least-32-chars-long" node backend/server.js
   ```
2. Query `"current US population 2026 OR US population census bureau"` via the browser UI or `POST /api/chat`.
3. **Expected Pass Criteria**:
   - Search progress box displays clean plain-language message (`"Live web search is currently unavailable."`).
   - User-visible messages, SSE payloads, and browser console logs expose **zero** env-var names (`TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, `GOOGLE_SEARCH_API_KEY`, `GOOGLE_SEARCH_ENGINE_ID`, `GEMINI_API_KEY`), raw errors, credentials wording, or stack traces.
   - Response clearly states live 2026 figures are unverified, provides the dated **2020 U.S. Decennial Census** historical baseline (**331,449,281** as of **April 1, 2020**), distinguishes estimates/projections/live Population Clock, and includes official links (`https://www.census.gov/popclock/`).

---

## Scenario C — Search Disabled, Knowledge Base Enabled

1. With `ALLOW_MOCK_SEARCH=false`, upload an unrelated note (e.g. `"Homemade Marinara Recipe"`) via **Knowledge** or `POST /api/rag/upload`.
2. In standard **Assistant** mode, ask `"current US population 2026 OR US population census bureau"`.
   - **Expected**: Unrelated document is excluded (`0` results on `/api/rag/query`) and the assistant reply makes **zero** mention of the Knowledge Base.
3. Upload an older baseline memo (`"2020 Census Baseline Memo: 331,449,281"`), switch to **Knowledge** mode, and re-ask the query.
   - **Expected**: Stored document excerpt is clearly labeled as Knowledge Base material alongside an explicit caveat that stored documents do not independently verify current external public statistics.
4. Query relevant workspace documents in **Knowledge** mode to verify normal RAG retrieval remains intact.

---

## Scenario D — Provider Recovery (No Stale Cache / Dynamic Config)

1. Start with search unavailable (`ALLOW_MOCK_SEARCH=false`) or unconfigured provider returning failures.
2. Restore valid runtime search provider configuration (or recover upstream health without stale negative caching; see `tests/unit/searchQualityAndFallback.test.js` runtime provider hot-swap test).
3. **Expected Pass Criteria**:
   - Cache key includes resolved active provider (`${primary?.name || "none"}`), so recovered/live providers return fresh attributed results immediately without serving stale demo/empty cache entries or requiring a restart when runtime env/provider state updates.
   - Server logs record structured diagnostics internally with query-string secrets redacted.
