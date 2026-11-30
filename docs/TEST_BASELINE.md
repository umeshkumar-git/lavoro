# Test Baseline Record: Lavoro AI

**Date Recorded:** December 1, 2026  
**Environment:** macOS (Apple Silicon), Node.js v22.14.0, better-sqlite3 v13.0.3, Playwright Chromium  
**Baseline Commit:** `ad0d2106`

---

## 1. Static Analysis & Linting

### Command:
```bash
npm run lint
```
### Result:
- **Exit Code**: 0
- **Errors**: 0
- **Warnings**: 0

### Command:
```bash
npm run typecheck
```
### Result:
- **Exit Code**: 0
- Checked files: `backend/server.js`, `frontend/js/api.js`, `frontend/js/auth.js`, `frontend/js/chat.js`, `frontend/js/tasks.js`, `frontend/js/main.js`. All syntax valid.

### Command:
```bash
npm run build
```
### Result:
- **Exit Code**: 0
- Output: `Static build assets verified`

---

## 2. In-Process Test Suite (Node.js Native Runner)

### Command:
```bash
npm test
```
### Summary:
- **Suites**: 0 (in-process flat runner)
- **Total Tests**: 109
- **Passed**: 109
- **Failed**: 0
- **Skipped / Cancelled**: 0
- **Duration**: 4062.5 ms

### Test Suite Breakdown:
| Test File | Description | Count | Result |
| :--- | :--- | :--- | :--- |
| `tests/persistence.test.js` | Database initialization, SQLite persistence, WAL mode, migrations | 8 | PASS |
| `tests/smoke.test.js` | Server endpoints, health check, app shell, summary, login | 7 | PASS |
| `tests/unit/accessibility.test.js` | Accessible navigation, semantic roles, aria-labels | 4 | PASS |
| `tests/unit/agentLoop.test.js` | Tool execution, multi-turn AI reasoning, fallback provider | 6 | PASS |
| `tests/unit/aiRateLimit.test.js` | AI chat & planning rate limiting (per-user/IP, 429 Retry-After) | 5 | PASS |
| `tests/unit/authService.test.js` | Password hashing, JWT rotation, SQLite refresh tokens, family reuse detection | 8 | PASS |
| `tests/unit/frontendModules.test.js` | ES module exports, DOM element builders, safe sanitization | 8 | PASS |
| `tests/unit/geminiRetry.test.js` | 15s timeout, transient error retries (429/500/503), client sanitization | 6 | PASS |
| `tests/unit/logging.test.js` | Structured JSON logs, request ID propagation, authorization/body redaction | 3 | PASS |
| `tests/unit/markdown.test.js` | Marked GFM table parsing, DOMPurify XSS stripping, user plain-text rendering | 4 | PASS |
| `tests/unit/modes.test.js` | Operational mode detection and prompt enrichment | 8 | PASS |
| `tests/unit/planMyDay.test.js` | Pure prompt builder, priority ordering, multi-tenant prompt isolation | 5 | PASS |
| `tests/unit/productionConfig.test.js` | Production guardrails, JWT secret $\ge 32$ chars, reset route lockdown | 8 | PASS |
| `tests/unit/projectScanner.test.js` | Path traversal rejection, symlink breakout defense, size cap $\le 200$ KB | 7 | PASS |
| `tests/unit/prompts.test.js` | Mode system prompt assembly, role descriptions | 7 | PASS |
| `tests/unit/security.test.js` | Admin authorization, ENABLE_PROJECT_TOOLS gate, traversal attempts | 13 | PASS |
| `tests/unit/sseStream.test.js` | Server-Sent Events headers, token/done/error sequence, socket disconnect cleanup | 4 | PASS |
| `tests/unit/zodValidation.test.js` | Chat input capping (2,000 chars), task field & ISO date validations | 11 | PASS |

---

## 3. Code Coverage (c8)

### Command:
```bash
npm run test:coverage
```
### Metrics:
| Metric | Baseline Value | Threshold Target | Status |
| :--- | :--- | :--- | :--- |
| **Statements** | 84.71% (4,351 / 5,136) | $\ge 80\%$ | PASS |
| **Branches** | 70.52% (622 / 882) | $\ge 65\%$ | PASS |
| **Functions** | 91.78% (134 / 146) | $\ge 80\%$ | PASS |
| **Lines** | 84.71% (4,351 / 5,136) | $\ge 80\%$ | PASS |

---

## 4. End-to-End Real Browser Tests (Playwright Chromium)

### Command:
```bash
npx playwright test
```
### Summary:
- **Total Tests**: 6
- **Passed**: 6
- **Failed**: 0
- **Duration**: 8.6 s

### Test Breakdown:
1. `tests/e2e/a11y.spec.js`: Login and demo authentication modal accessibility — **PASS (0 axe violations)**
2. `tests/e2e/a11y.spec.js`: Chat and assistant concierge view accessibility — **PASS (0 axe violations)**
3. `tests/e2e/a11y.spec.js`: Tasks and priorities view accessibility — **PASS (0 axe violations)**
4. `tests/e2e/markdown.spec.js`: Demo admin login, schedule query, verifies `<table>` in `.table-scroll-wrap` without raw `|---|` — **PASS**
5. `tests/e2e/markdown.spec.js`: Injected `<script>` and `onerror` in stream stripped by DOMPurify (zero XSS execution) — **PASS**
6. `tests/e2e/markdown.spec.js`: User messages containing markdown or HTML tags render strictly as plain text (`textContent`) — **PASS**

---

## 5. Live Production Container Health
- **Container**: `lavoro-app` (built from `Dockerfile` with `node:22-slim`)
- **Status**: `healthy` (HTTP 200 on `GET /api/health` with `x-request-id` header)
- **Persistent Volume**: Named Docker volume `lavoro_data` mounted at `/app/data` with verified SQLite WAL survival across restarts.
