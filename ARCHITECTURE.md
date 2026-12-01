# Lavoro Technical Architecture & API Documentation

## 1. System Overview

Lavoro is a full-stack, local-first AI productivity workspace designed for executive daily planning, task orchestration, context retrieval, and conversational assistance.

The architecture emphasizes **verifiable correctness, minimal operational overhead, and multi-layered defense-in-depth**:

- **Application Core**: Node.js & Express 5 serving modular API routes and an app shell.
- **AI Orchestration**: Multi-turn agent loop with Google Gemini function-calling and deterministic offline fallback.
- **Persistence & Storage**: Embedded SQLite with WAL mode, foreign keys, versioned migrations, and SHA-256 refresh token family tracking.
- **Knowledge Retrieval**: Sliding-window chunking and in-process cosine similarity scan over neural vector embeddings.
- **Frontend Architecture**: Modern vanilla ES modules with safe DOM rendering guaranteeing zero script injection (XSS).

```mermaid
flowchart TD
    Client["Client Browser<br/>(ES Modules: api, auth, chat, tasks, main)"]
    Server["Express 5 Application Server<br/>(backend/src/app.js)"]
    AuthMW["Auth & Rate Limit Guards<br/>(JWT, Bcrypt, Role-Based Access)"]
    Agent["AI Orchestrator<br/>(Gemini 3 Flash & Tool Engine)"]
    DB[("Embedded SQLite<br/>(data/lavoro.db · WAL mode)")]
    RAG["Vector RAG Engine<br/>(Cosine Similarity Scan)"]
    Cache["In-Memory LRU Cache<br/>(memoryCache.js)"]

    Client -->|"HTTP / SSE"| Server
    Server --> AuthMW
    AuthMW --> Agent
    AuthMW --> DB
    AuthMW --> Cache
    Agent -->|"Function Calling"| DB
    Agent -->|"Context Search"| RAG
    RAG --> DB
```

---

## 2. Autonomous Agent Loop

Lavoro executes tasks using an iterative **Plan $\to$ Act $\to$ Observe $\to$ Synthesize** multi-turn loop rather than fragile single-shot text generation.

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant App as Express Controller
    participant Orch as AIOrchestrator
    participant Gemini as Gemini LLM (Function Calling)
    participant Engine as Tool Engine (tools.js)
    participant SQLite as SQLite / Workspace

    User->>App: POST /api/ai/stream (prompt, mode, session)
    App->>Orch: streamPlanAndExecute(prompt, mode, context)
    Note over Orch: 1. Assemble context, profile & tool schemas
    Orch->>Gemini: Prompt + JSON Tool Declarations
    Note over Gemini: 2. Reasoning & Tool Selection
    Gemini-->>Orch: functionCall: createTask(title, priority, due)
    Orch-->>User: SSE Event: { type: "tool", tool: "createTask" }
    Note over Orch: 3. Sandboxed Execution
    Orch->>Engine: executeTool("createTask", args)
    Engine->>SQLite: INSERT INTO tasks (...)
    SQLite-->>Engine: Created task entity
    Engine-->>Orch: Tool Result Payload
    Note over Orch: 4. Observation & Feed-back
    Orch->>Gemini: functionResponse(observation)
    Note over Gemini: Multi-turn synthesis or next tool call
    Gemini-->>Orch: Final conversational answer
    Orch-->>User: SSE Event: { type: "chunk", text: "..." }
    Orch-->>User: SSE Event: { type: "done" }
```

### Registered Tool Capabilities

| Tool                  | Parameters                                       | Description                                        |
| :-------------------- | :----------------------------------------------- | :------------------------------------------------- |
| `createTask`          | `title` (req), `priority`, `due`, `category`     | Inserts validated task into user workspace         |
| `updateTask`          | `taskId` or `titleMatch`, `status`, `priority`   | Updates task status or priority in SQLite          |
| `addReminder`         | `title` (req), `when` / `time`                   | Schedules a reminder alert with timestamp          |
| `createDailyPlan`     | `prompt`                                         | Assembles time-blocked focus intervals             |
| `searchWeb`           | `query` (req), `maxResults`                      | SSRF-safe web search & extracted source citations  |
| `searchProject`       | `query` (req)                                    | Searches workspace files (admin-only, sandboxed)   |
| `queryDocuments`      | `query` (req), `limit`                           | Tenant-isolated semantic search over indexed docs  |
| `getWorkspaceSummary` | none                                             | Returns active counts for tasks and reminders      |

---

## 3. Storage & Persistence Architecture

### Embedded SQLite with Versioned Migrations

Persistence is implemented using `better-sqlite3`. When `DATABASE_URL` is configured (e.g. `sqlite://./data/lavoro.db`), data survives restarts. If omitted in non-production environments, Lavoro falls back to in-memory mode with explicit startup warnings.

Migrations live in `backend/src/db/migrations/` and run sequentially on startup:

1. `001_create_users_and_auth.sql`: Users table with bcrypt password hashes.
2. `002_create_sessions_tasks_reminders.sql`: Sessions, tasks, reminders, daily plans, chat messages.
3. `003_create_rag_documents.sql`: Knowledge documents and embedding vectors.
4. `004_create_jobs.sql`: Asynchronous background task queue items.
5. `005_refresh_tokens.sql`: Refresh token family tracking, SHA-256 token hashes, expiration, and revocation timestamps.
6. `006_create_conversations.sql`: Multi-thread `conversations` and message foreign keys/metadata (`pinned`, `archived`, `sources_json`, `feedback`).
7. `007_create_research_reports.sql`: Structured Deep Research reports, search steps, and verified citations.
8. `008_create_user_memories_and_summaries.sql`: User-approved `user_memories` and rolling `conversation_summaries`.

### Refresh Token Rotation & Family Revocation

- **Storage**: Only SHA-256 hashes (`token_hash`) of refresh tokens are stored in the database.
- **Login**: Issues a new token pair and assigns a unique `family_id`.
- **Refresh**:
    1. Hashes incoming token and looks up row.
    2. If missing or expired: returns HTTP 401.
    3. If already revoked (`revoked_at IS NOT NULL`): treats as token reuse attack, immediately revokes all tokens sharing the same `family_id`, and returns HTTP 401.
    4. If valid: atomically revokes current token and issues a new token pair in the same `family_id`.
- **Logout**: Revokes all tokens in the user's active family.
- **Expired Row Cleanup**: Startup routine and hourly timers prune expired rows.

---

## 4. Security Architecture

- **Path Traversal & Symlink Defense**:
  The file inspection endpoints `/api/project/file` and `/api/project/search` resolve all paths via `path.resolve`, verify realpaths with `fs.realpath` to prevent symlink breakouts, reject null bytes (`%00`) and encoded traversals (`%2e%2e`), enforce a text-only extension whitelist, reject files exceeding 200 KB, block all sensitive files (`.env*`, `.key`, `.pem`, `id_rsa`), and require the `admin` role alongside `ENABLE_PROJECT_TOOLS=true`.
- **Production Guardrails**:
    - The server refuses to start in `NODE_ENV=production` if `JWT_SECRET` is unset or shorter than 32 characters.
    - The session reset endpoint (`POST /api/reset`) is disabled in production (HTTP 403).
    - Admin endpoints strictly require `requireRole(USER_ROLES.ADMIN)`.
- **Client-Side XSS Elimination**:
  The frontend UI uses strict DOM element construction (`document.createElement`, `element.textContent`, `replaceChildren`) for user and AI text, preventing DOM-based Cross-Site Scripting.

---

## 5. Complete API Route Reference

### Authentication (`/api/auth`)

| Endpoint             | Method | Auth       | Description                                        |
| :------------------- | :----- | :--------- | :------------------------------------------------- |
| `/api/auth/register` | `POST` | Public     | Register new user (`email`, `password`, `name`)    |
| `/api/auth/login`    | `POST` | Public     | Authenticate; returns access JWT and refresh token |
| `/api/auth/refresh`  | `POST` | Public     | Rotates refresh token; returns new pair            |
| `/api/auth/logout`   | `POST` | Token/Body | Revokes refresh token family                       |
| `/api/auth/me`       | `GET`  | Bearer     | Returns current authenticated user record          |

### Artificial Intelligence & Concierge (`/api/ai`)

| Endpoint                | Method | Auth     | Description                                        |
| :---------------------- | :----- | :------- | :------------------------------------------------- |
| `/api/ai/chat`          | `POST` | Optional | Synchronous agent turn with function calling       |
| `/api/ai/stream`        | `POST` | Optional | Real-time Server-Sent Events (SSE) streaming       |
| `/api/ai/modes`         | `GET`  | Public   | Returns available agent operational modes          |
| `/api/ai/daily-summary` | `POST` | Optional | Generates executive summary and productivity score |

### Workspace & Productivity (`/api`)

| Endpoint                 | Method | Auth     | Description                                          |
| :----------------------- | :----- | :------- | :--------------------------------------------------- |
| `/api/tasks`             | `GET`  | Session  | List active and completed tasks                      |
| `/api/tasks`             | `POST` | Session  | Create task (`title`, `priority`, `due`, `category`) |
| `/api/tasks/:id`         | `PATCH` | Session | Update task status, priority, title, or due date     |
| `/api/tasks/:id`         | `DELETE` | Session | Delete task from SQLite workspace                   |
| `/api/reminders`         | `GET`  | Session  | List scheduled reminder alerts                       |
| `/api/reminders`         | `POST` | Session  | Schedule reminder alert (`title`, `when`)            |
| `/api/reminders/:id`     | `PATCH` | Session | Toggle done state or update reminder                 |
| `/api/reminders/:id`     | `DELETE` | Session | Delete reminder alert                               |
| `/api/plans`             | `GET`  | Session  | Retrieve daily time-blocked schedule                 |
| `/api/plans`             | `POST` | Session  | Store generated daily time blocks                    |
| `/api/conversations`     | `GET` / `POST` | Session | List grouped conversations or create thread  |
| `/api/conversations/:id` | `GET` / `PATCH` / `DELETE` | Session | Load messages, rename/pin/archive, or delete |
| `/api/search`            | `POST` | Session  | Execute SSRF-protected web search with citations     |
| `/api/research`          | `GET` / `POST` | Session | Run bounded Deep Research job or list reports |
| `/api/research/:id/tasks`| `POST` | Session  | Convert research recommendations into workspace tasks |
| `/api/memories`          | `GET` / `POST` | Session | List or create user-approved persistent memories |
| `/api/memories/:id`      | `PATCH` / `DELETE` | Session | Approve/pause or delete persistent memory   |
| `/api/profile`           | `GET`  | Session  | Retrieve active user profile                         |
| `/api/profile`           | `POST` | Session  | Update user profile preferences                      |
| `/api/dashboard/summary` | `GET`  | Session  | Cached dashboard & Eisenhower productivity metrics   |
| `/api/reset`             | `POST` | Dev Only | Clears current user session (disabled in prod)       |

### Knowledge & Vector Retrieval (`/api/rag`)

| Endpoint             | Method | Auth    | Description                                          |
| :------------------- | :----- | :------ | :--------------------------------------------------- |
| `/api/rag/index`     | `POST` | Session | Ingest and chunk text documents into vector store    |
| `/api/rag/upload`    | `POST` | Session | Upload `.txt`, `.md`, `.pdf`, or `.docx` ($\le 5$ MB) |
| `/api/rag/query`     | `POST` | Session | Tenant-isolated semantic search over indexed notes   |
| `/api/rag/documents` | `GET`  | Session | List isolated document summaries                     |
| `/api/rag/documents/:id` | `DELETE` | Session | Delete uploaded document and its vector chunks  |

### Workspace File Tools (`/api/project` — Admin Only)

| Endpoint                 | Method | Auth  | Description                                     |
| :----------------------- | :----- | :---- | :---------------------------------------------- |
| `/api/project/file`      | `GET`  | Admin | Safe read of sandboxed text file ($\le 200$ KB) |
| `/api/project/search`    | `GET`  | Admin | Search codebase files for matching strings      |
| `/api/project/structure` | `GET`  | Admin | Hierarchical directory tree inspection          |

### System & Operations

| Endpoint            | Method | Auth    | Description                                |
| :------------------ | :----- | :------ | :----------------------------------------- |
| `/api/health`       | `GET`  | Public  | Health status, uptime, and active AI model |
| `/api/docs`         | `GET`  | Public  | Interactive Swagger API documentation      |
| `/api/openapi.json` | `GET`  | Public  | OpenAPI 3.0 specification definition       |
| `/api/jobs`         | `POST` | Session | Enqueue background task                    |
| `/api/jobs/:id`     | `GET`  | Session | Check background task execution status     |
