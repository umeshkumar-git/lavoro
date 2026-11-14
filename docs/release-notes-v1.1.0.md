# Release Notes — Lavoro v1.1.0

Release v1.1.0 transforms Lavoro into a production-hardened, local-first AI productivity workspace with persistent SQLite authentication, sandboxed file access controls, modular ES frontend architecture, zero-XSS DOM safety, and comprehensive technical documentation.

---

## Highlights

- **SQLite Refresh Token Persistence & Family Rotation**: Replaced volatile in-memory Maps with a dedicated SQLite table (`005_refresh_tokens.sql`). Only SHA-256 hashes are stored. Family tracking detects token reuse attacks and immediately invalidates compromised token families.
- **Sandboxed Workspace File Access**: Hardened `/api/project/file`, `/api/project/search`, and `/api/project/structure` with `path.resolve` and `fs.realpath` symlink breakout prevention, null byte rejection, a 200 KB size ceiling, extension whitelisting, sensitive file blocks (`.env*`, `.key`, `.pem`), and strict `admin` role verification under the `ENABLE_PROJECT_TOOLS` flag.
- **Production Guardrails**: Server refuses to boot in `NODE_ENV=production` if `JWT_SECRET` is missing or $< 32$ characters; development reset endpoints (`POST /api/reset`) are blocked in production with HTTP 403.
- **Frontend Modularization & XSS Elimination**: Decomposed the monolithic 2,000-line `script.js` into 5 clean ES modules (`api.js`, `auth.js`, `chat.js`, `tasks.js`, `main.js`). All dynamic user and AI content is constructed safely using DOM APIs (`document.createElement`, `element.textContent`, `replaceChildren`), closing all client-side HTML injection attack vectors.
- **Transparent 401 Token Refresh**: The frontend `api.js` client automatically intercepts HTTP 401 responses, initiates a mutexed refresh call to `POST /api/auth/refresh`, updates local credentials, and retries the original request seamlessly.
- **Comprehensive Documentation**: Overhauled `README.md` with a clean top-screen layout, simplified architecture diagram, performance benchmark caveat, and added complete route documentation in `docs/ARCHITECTURE.md`.

---

## Detailed Summary by Phase

### Phase 0: Baseline Verification

- Captured test baseline: 54 passing tests with 85.26% line coverage recorded in `docs/baseline.md`.
- Verified plain Node.js server startup and Dockerfile specifications.

### Phase 1: Security & Correctness

- **Migration 005 (`backend/src/db/migrations/005_refresh_tokens.sql`)**:
    - Columns: `id`, `user_id` (FK to `users`, `ON DELETE CASCADE`), `token_hash` (`UNIQUE`), `family_id`, `expires_at`, `revoked_at`, `created_at`.
    - Indexes on `family_id` and `token_hash`.
- **`authService.js` Refactor**:
    - Implemented SHA-256 token hashing; completely removed in-memory `Map`.
    - On login: generates a new `family_id` and records the initial refresh token hash.
    - On refresh: looks up token hash; rejects missing/expired tokens with 401; detects token reuse (`revoked_at IS NOT NULL`) by revoking the entire family with 401; atomically revokes current token and issues rotated token pair.
    - On logout: revokes the entire family. Added expired token cleanup at startup and on hourly timers.
- **Endpoint Lockdown (`projectScanner.js` & `app.js`)**:
    - Added `ENABLE_PROJECT_TOOLS` environment flag (defaults to `false` in production).
    - Implemented `resolveSafePath` with traversal checks (`../`, `%2e%2e%2f`), null byte detection, and realpath boundary confirmation.
    - Enforced 200 KB size limit and blocked sensitive files (`.env*`, `.key`, `.pem`, `id_rsa`).
- **Production Config Checks**:
    - Enforced minimum 32-character requirement for `JWT_SECRET` in production.
    - Disabled `POST /api/reset` in production (HTTP 403).
    - Added unit test coverage in `tests/unit/productionConfig.test.js` and `tests/unit/security.test.js`.

### Phase 2: Code Cleanup

- Renamed `backend/src/cache/redisCache.js` $\to$ `backend/src/cache/memoryCache.js` and updated all consumer imports in `dashboardService.js`.
- Consolidated duplicate seed scripts to canonical `scripts/seed.js`.
- Configured ESLint (flat config `eslint.config.js`) and Prettier (`.prettierrc`, `.prettierignore`).
- Added npm scripts `"lint": "eslint ."` and `"format": "prettier --write ."`.
- Resolved all 34 reported ESLint warnings properly without rule suppression (removed dead vars, adopted modern optional catch bindings).
- Added pre-test lint step in GitHub Actions CI workflow (`.github/workflows/ci.yml`).
- Pruned dead exports (`AUTH_SCOPES`, `memoryCache` internal export, `users` export).

### Phase 3: Frontend Structure & DOM Hardening

- Replaced `frontend/script.js` with ES modules in `frontend/js/`:
    - `api.js`: URL resolution, session UUID generation, JWT storage, and transparent mutexed 401 refresh handler.
    - `auth.js`: User state synchronization, login/logout workflows, demo login, and profile settings.
    - `chat.js`: Multi-mode SSE streaming, tool activity pills, thinking indicators, code copy buttons, and safe markdown parsing.
    - `tasks.js`: Task filtering, checkbox completion, priority cycling, inline task and reminder forms.
    - `main.js`: Application bootstrap, theme toggling, view routing, modal management, dashboard metrics, and RAG knowledge search.
- Updated `frontend/index.html` to load `<script type="module" src="js/main.js"></script>`.
- Eliminated all unsafe `innerHTML` interpolations across tasks, reminders, documents, conversations, and chat messages.
- Created manual testing checklist (`docs/manual-test-checklist.md`).
- Added frontend unit tests (`tests/unit/frontendModules.test.js`).

### Phase 4: Documentation Overhaul

- Rewrote `README.md` with:
    1. Title and one-line description
    2. Live demo link
    3. Placeholder for walkthrough GIF (`docs/demo.gif`)
    4. Simplified Mermaid architecture diagram
    5. One-line tech stack definition
    6. CI badge with test count and coverage statement
    7. 7 concrete feature bullets
    8. Verified quick-start guide
    9. Testing and CI instructions
    10. Performance benchmark with explicit Gemini latency disclaimer
    11. Security notes and threat mitigations
    12. Known limitations and future roadmap
- Removed marketing claims ("production-grade", "100% self-contained").
- Moved interview prep guide out of git repository (`docs/INTERVIEW_PREP.md`).
- Authored `docs/ARCHITECTURE.md` with complete API route documentation matching actual Express endpoints.

### Phase 5: Release Preparation

- Verified `.env.example`, `backend/.env.example`, `Dockerfile`, `docker-compose.yml`, and `.github/workflows/ci.yml`.
- Compiled release notes in `docs/release-notes-v1.1.0.md`.

---

## Test & Coverage Comparison

| Metric                  | Phase 0 (Baseline) | Phase 5 (Release)                         | Delta           |
| :---------------------- | :----------------- | :---------------------------------------- | :-------------- |
| **Total Test Suites**   | 3 files            | 4 files (`+frontendModules.test.js`)      | +1 file         |
| **Total Passing Tests** | 54 tests           | 71 tests                                  | **+17 tests**   |
| **Statement Coverage**  | 85.26%             | 83.84% (across larger, hardened codebase) | Solid ($>83\%$) |
| **Function Coverage**   | 89.34%             | 90.98%                                    | **+1.64%**      |
| **Lint Violations**     | Untracked          | 0 errors, 0 warnings                      | Clean           |
