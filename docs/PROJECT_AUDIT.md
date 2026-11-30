# Project Audit: Lavoro AI Transformation

**Date:** December 1, 2026  
**Auditor:** Principal Software Architect & Engineering Team  
**Repository:** https://github.com/umeshkumar-git/lavoro  
**Current Branch:** `main` (commit `ad0d2106`)

---

## 1. Executive Summary

Lavoro was initiated as a local-first AI productivity concierge (tasks, Eisenhower matrix, morning briefings, day planner, and local RAG). Following hardening, the core foundations (SQLite persistence, JWT refresh-token rotation, sandboxed file tools, Zod validation, rate limiting, and axe-core accessibility) are solid and verified. 

To transform Lavoro into an **industry-grade AI research and productivity platform** comparable to ChatGPT and Perplexity, significant architectural enhancements are required:
1. **Conversational Experience**: Upgrade from a single thread per session to a full multi-conversation workspace (conversation history sidebar, new chat, rename, delete, pin, search, message actions, regeneration, and source cards).
2. **Real-Time Web Search Engine**: Build a provider-agnostic search engine (supporting Google Search API, Tavily, Brave Search, SerpAPI, and mock fallbacks) with intent classification, multi-query generation, result deduplication, SSRF-safe source extraction, and verified clickable citations.
3. **Deep Research Agent**: Implement autonomous multi-step research with objective breakdown, source comparison, conflict detection, structured report generation, and export capabilities.
4. **Intelligent Multi-Agent Orchestration**: Decompose the monolithic agent loop into specialized agents (Intent Router, Research Agent, Knowledge Agent, Productivity Agent, Code Assistant, and Response Synthesizer).
5. **Multi-Tenant Memory & Document Intelligence**: Add document uploads (PDF, DOCX, TXT, Markdown) with user-isolated RAG retrieval and user-approved persistent memory.

---

## 2. Codebase Structure & Architecture Inventory

```
lavoro/
├── backend/
│   ├── server.js                      # Entry point (binds to 0.0.0.0, reads PORT)
│   ├── package.json                   # Backend dependencies & scripts
│   └── src/
│       ├── app.js                     # Express app, middleware, routes, SSE streaming
│       ├── ai/                        # AI orchestration & providers
│       │   ├── context.js             # Assistant context builder
│       │   ├── modes.js               # Operational modes (assistant, briefing, planner, etc.)
│       │   ├── orchestrator.js        # AIOrchestrator class (generate & stream)
│       │   ├── planner.js             # Pure planning & task ordering functions
│       │   ├── prompts.js             # System prompts for modes
│       │   ├── providers.js           # GeminiProvider & DemoProvider
│       │   └── tools.js               # Tool declarations & local execution logic
│       ├── cache/
│       │   └── memoryCache.js         # In-memory Map cache with TTL
│       ├── config/
│       │   ├── index.js               # Environment config & JWT secret validation
│       │   ├── logger.js              # Pino logger with redaction
│       │   └── telemetry.js           # OpenTelemetry & Sentry stubs
│       ├── data/
│       │   └── store.js               # Data access layer (SQLite with in-memory fallback)
│       ├── db/
│       │   ├── index.js               # better-sqlite3 initialization & WAL pragma
│       │   ├── migrate.js             # Sequential SQL migration runner
│       │   └── migrations/            # Versioned SQL migrations (001 - 005)
│       ├── middleware/
│       │   ├── auth.js                # JWT verification & role authorization
│       │   ├── rateLimit.js           # express-rate-limit configurations
│       │   ├── requestLogger.js       # pino-http request logger
│       │   └── validation.js          # Zod schema validation middleware
│       ├── repositories/
│       │   └── userRepository.js      # User management repository
│       ├── routes/                    # Modular Express routes
│       │   ├── aiRoutes.js            # /api/ai/daily-summary
│       │   ├── authRoutes.js          # /api/auth (register, login, refresh, logout, me)
│       │   ├── dashboardRoutes.js     # /api/dashboard
│       │   ├── integrationRoutes.js   # Calendar/email mock integrations
│       │   ├── jobsRoutes.js          # /api/jobs background task queue
│       │   ├── ragRoutes.js           # /api/rag (index, query, documents)
│       │   └── index.js               # Route aggregator
│       ├── services/                  # Business logic services
│       │   ├── authService.js         # Password hashing, token generation & family rotation
│       │   ├── dashboardService.js    # Metric aggregation
│       │   ├── executiveSummaryService.js # Daily summary generator
│       │   ├── geminiService.js       # Resilient Gemini wrapper (timeout & backoff)
│       │   ├── integrationService.js  # External sync stubs
│       │   ├── jobQueueService.js     # In-process job runner
│       │   └── ragService.js          # Document chunking, cosine search, embeddings
│       ├── shared/
│       │   ├── constants.js           # Roles, modes, limits
│       │   └── schemas.js             # Zod validation schemas
│       └── utils/
│           └── projectScanner.js      # Sandboxed file inspection & search
├── frontend/
│   ├── index.html                     # Semantic accessible app shell
│   ├── style.css                      # Modern CSS tokens, dark/light themes, WCAG AA
│   ├── favicon.svg                    # App icon
│   ├── lavoro-logo.png                # Brand logo
│   └── js/
│       ├── api.js                     # API client, session management, fetch wrapper
│       ├── auth.js                    # JWT access/refresh token handling, demo login
│       ├── chat.js                    # Chat UI, SSE stream reader, DOMPurify markdown
│       ├── main.js                    # Application bootstrap, navigation, theme toggle
│       ├── tasks.js                   # Task & Eisenhower matrix management
│       └── vendor/
│           ├── marked.min.js          # Markdown parser
│           └── purify.min.js          # DOMPurify HTML sanitizer
├── tests/
│   ├── unit/                          # 16 unit test suites (109 tests)
│   ├── e2e/                           # Playwright real browser tests (6 tests)
│   ├── persistence.test.js            # SQLite restart persistence test
│   └── smoke.test.js                  # Health check smoke test
├── docs/                              # Technical guides, audits & verification evidence
├── Dockerfile                         # Container build (node:22-slim)
├── docker-compose.yml                 # Persistent named volume containerization
└── package.json                       # Root orchestration scripts
```

---

## 3. Current Feature Inventory

| Area | Current Feature | Status | Verification |
| :--- | :--- | :--- | :--- |
| **Authentication** | Email/password login, JWT access & refresh tokens, SHA-256 hashed rotation in SQLite, token family reuse revocation | Production-grade | `tests/unit/authService.test.js` (8/8 pass) |
| **Chat & AI** | Multi-mode conversational agent (assistant, briefing, planner, tasks, email, summary), function calling loop, Gemini 3 Flash with demo fallback | Functional | `tests/unit/agentLoop.test.js` (6/6 pass) |
| **Streaming** | Server-Sent Events (SSE) `POST /api/chat/stream`, partial token streaming, upstream abort on disconnect | Functional | `tests/unit/sseStream.test.js` (4/4 pass) |
| **Markdown** | Assistant replies rendered with `marked` (GFM tables) and sanitized via `DOMPurify`. User text rendered as strict `textContent` | Verified in Browser | `tests/e2e/markdown.spec.js` (3/3 pass) |
| **Productivity** | Tasks CRUD, Eisenhower matrix priority sorting, reminders, daily time-blocking plans | Functional | `tests/unit/planMyDay.test.js` (5/5 pass) |
| **RAG / Vector** | Text chunking with overlap (500/100 chars), cosine similarity, Gemini embeddings with deterministic fallback | Functional (Single-tenant) | `tests/unit/agentLoop.test.js` |
| **Security** | Sandboxed workspace file endpoints (`/api/project`), admin-only, path traversal & symlink breakout protection, Pino header/cookie redaction | Production-grade | `tests/unit/security.test.js` (13/13 pass) |
| **Container** | Docker Compose with SQLite persistent volume mount at `/app/data`, health check probes | Production-grade | `docs/verification/docker.md` |
| **Accessibility** | Semantic HTML, contrast ratios $> 4.5:1$ (WCAG AA), accessible labels | Verified in Browser | `tests/e2e/a11y.spec.js` (0 violations) |

---

## 4. Technical Debt & Architectural Gaps

1. **Single-Thread Conversation Model**:
   - Currently, `messages` are tied directly to `session_id`. Users cannot start a "New Chat", browse previous chats, rename, pin, or delete individual conversations.
   - **Remediation**: Create a dedicated `conversations` table and associate messages with `conversation_id`.

2. **Absence of Real-Time Web Search**:
   - The AI relies entirely on its training cutoff or local project files. Queries about current news, internship opportunities, or recent technical developments fall back to static text.
   - **Remediation**: Build a multi-provider Search Engine service (Google Search API, Tavily, Brave Search, SerpAPI, mock) with intent routing, query generation, SSRF-safe page fetching, and clickable source citation cards.

3. **No Deep Research Agent**:
   - No workflow exists to break complex research queries into sub-questions, execute multiple parallel searches, compare conflicting findings, and compile structured Markdown/PDF reports.
   - **Remediation**: Introduce a `ResearchAgent` capable of autonomous planning, multi-query execution, source synthesis, and report compilation.

4. **Multi-Tenant Isolation in RAG**:
   - `rag_documents` currently lacks a `session_id` or `user_id` column. Uploaded documents or notes are globally accessible across sessions.
   - **Remediation**: Add `session_id` / `user_id` foreign keys to `rag_documents` and enforce strict ownership checks.

5. **No Document File Ingestion (PDF / DOCX / TXT)**:
   - The knowledge base only accepts plain text strings through `/api/rag/index`. Users cannot upload PDF, DOCX, or text files directly.
   - **Remediation**: Implement a secure document upload endpoint (`POST /api/documents/upload`) with file-type validation, size limits ($\le 10$ MB), text extraction, and automatic chunked indexing.

6. **Monolithic AI Orchestrator**:
   - `AIOrchestrator` handles routing, tool execution, and prompt assembly in a single class.
   - **Remediation**: Decompose into modular agents: Intent Router, Research Agent, Knowledge Agent, Productivity Agent, Code Assistant, and Response Synthesizer.

7. **Chat UX Gaps**:
   - Missing conversation sidebar, search, copy button on message bubble, message edit/resend, regenerate response, and inline citation pills.
   - **Remediation**: Refactor `frontend/index.html` and `frontend/js/chat.js` into a polished, modern ChatGPT/Perplexity-style layout with sidebars and message action toolbars.

---

## 5. Security & Isolation Assessment

- **SSRF in URL Fetching**: When fetching web search sources or external links, the backend must prevent Server-Side Request Forgery by rejecting localhost (`127.0.0.1`, `::1`), private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`), enforcing DNS resolution checks before connection, following redirects safely, and imposing strict timeouts and response size caps ($\le 2$ MB).
- **Prompt Injection Defense**: External web search results and uploaded documents must be clearly demarcated as *untrusted user/external context* in system prompts so embedded adversarial instructions cannot hijack system instructions.
- **XSS & DOM Sanitization**: Maintained via `marked` + `DOMPurify` for assistant replies and strict `textContent` for user inputs.
- **Data Privacy**: Pino request logger automatically redacts authorization headers, cookies, and request bodies.

---

## 6. Audit Conclusion & Baseline Status

All existing 115 tests (109 unit/integration + 6 Playwright E2E) pass with zero errors. The codebase is clean, well-tested, and ready for incremental evolution without disrupting working features.
