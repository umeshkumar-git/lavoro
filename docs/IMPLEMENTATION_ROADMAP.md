# Implementation Roadmap: Lavoro AI Transformation

**Platform Objective:** Transform Lavoro into an industry-grade AI research and productivity assistant (ChatGPT + Perplexity + Linear experience) with real-time web search, deep research agents, multi-conversation workspaces, persistent memory, and document intelligence.

---

## Phase Overview & Dependency Graph

```mermaid
flowchart TD
    P0["Phase 0: Baseline Audit & Setup (Completed)"]
    P1["Phase 1: Architecture, Data Models & Migration 006"]
    P2["Phase 2: Modern ChatGPT-Style Conversational UI"]
    P3["Phase 3: Real-Time Web Search Engine & Source Cards"]
    P4["Phase 4: Autonomous Deep Research Agent"]
    P5["Phase 5: Multi-Agent Intelligent Orchestrator"]
    P6["Phase 6: Multi-Tenant Memory & Document Intelligence"]
    P7["Phase 7: Advanced Productivity & Research-to-Task Workflows"]
    P8["Phase 8: Production Hardening & SSRF/Security Audit"]
    P9["Phase 9: Comprehensive Acceptance & Portfolio Readiness"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
    P7 --> P8
    P8 --> P9
```

---

## Detailed Phase Breakdown

### Phase 1: Architecture, Data Models & Migration 006
**Goal:** Establish multi-conversation database foundations, multi-tenant RAG isolation, and service contracts while maintaining full backward compatibility.
- **Tasks**:
  1. Add Migration `006_create_conversations_and_document_ownership.sql`:
     - `conversations` table: `id`, `user_id`, `session_id`, `title`, `is_pinned`, `created_at`, `updated_at`.
     - Update `messages` to associate with `conversation_id` (nullable with fallback to `session_id` for backward compatibility).
     - Update `rag_documents` table to include `user_id` / `session_id`.
  2. Implement `conversationRepository.js` and `conversationService.js`:
     - CRUD: List conversations, create conversation, rename, pin/unpin, delete with cascade.
  3. Wire `/api/conversations` endpoints:
     - `GET /api/conversations`: List active conversations for user/session.
     - `POST /api/conversations`: Create a new conversation.
     - `PATCH /api/conversations/:id`: Rename or toggle pin.
     - `DELETE /api/conversations/:id`: Delete conversation and child messages.
     - `GET /api/conversations/:id/messages`: Fetch messages for a specific conversation.
  4. Ensure backward compatibility: Single-session chat calls default to active or auto-created conversation.
- **Testing Gate**: Unit tests for conversation lifecycle, isolation, and backward compatibility.

---

### Phase 2: Modern Conversational Interface (Module A)
**Goal:** Deliver a ChatGPT/Perplexity-grade conversational UI with history sidebar, message actions, and responsive layout.
- **Tasks**:
  1. Sidebar conversation navigation:
     - "New Chat" button (`Cmd/Ctrl + K` or primary button).
     - Pinned conversations section & chronological history (Today, Yesterday, Previous 7 Days).
     - Conversation search filter.
     - Contextual actions: Rename inline, Pin/Unpin, Delete with modal confirmation.
  2. Message action toolbar:
     - Copy message text to clipboard.
     - Regenerate response button for assistant messages.
     - Edit and resend button for user messages.
     - Stop streaming button (abort SSE).
  3. Suggested follow-up prompts & starter cards:
     - Contextual suggestions displayed after assistant turns.
     - Empty state with topic starters (Research, Planning, Coding, Analysis).
  4. Preserve all productivity navigation:
     - Fluid switching between Assistant, Tasks, Planner, Reminders, and Briefing views.
- **Testing Gate**: Playwright E2E tests for conversation creation, switching, renaming, message copying, and responsive layouts.

---

### Phase 3: Real-Time Web Search Engine & Citations (Module B)
**Goal:** Enable autonomous web searching for questions requiring current information, with multi-provider abstraction and clickable source cards.
- **Tasks**:
  1. Search provider abstraction (`backend/src/services/search/`):
     - `SearchProvider` interface with adapters:
       - `TavilySearchAdapter`
       - `BraveSearchAdapter`
       - `GoogleSearchAdapter` (Programmable Search API)
       - `MockSearchAdapter` (deterministic offline fallback for CI/tests).
  2. Search workflow service (`searchService.js`):
     - Intent classification: Detect whether prompt requires live web info.
     - Query generation: Extract targeted keyword queries.
     - Result deduplication, domain ranking, and snippet synthesis.
  3. SSRF-safe page fetcher (`safeFetcher.js`):
     - Blocks private CIDRs (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`).
     - Enforces DNS pre-check, protocol restriction (`http:`, `https:`), request timeouts (5s), and size ceiling ($\le 2$ MB).
  4. Frontend Search UI:
     - Search status banner ("Searching the web...", query tags).
     - Expandable source citation drawer/cards with title, domain, favicon, and direct link.
     - Numbered inline citations in assistant response `[1]`, `[2]` linking to source cards.
- **Testing Gate**: Unit tests covering search intent classification, query generation, SSRF defense, mock provider queries, and citation generation.

---

### Phase 4: Autonomous Deep Research Agent (Module C)
**Goal:** Deliver a specialized multi-turn research agent that breaks complex queries into sub-questions, executes parallel searches, compares findings, and produces cited executive reports.
- **Tasks**:
  1. Deep Research engine (`backend/src/services/research/`):
     - Research planner: Decomposes topic into 3–6 distinct inquiry dimensions.
     - Iterative multi-query search with depth and iteration caps (max 4 iterations, bounded cost/time).
     - Source cross-verification: Detect conflicting claims across sources.
     - Structured report generator: Executive summary, findings, comparative table, limitations, references.
  2. Research UI & Export:
     - Real-time progress tracker showing research steps and sources consulted.
     - One-click export to Markdown (`.md`) and clean printable HTML/PDF view.
     - "Save to Knowledge Base" button to index the generated report into personal RAG.
- **Testing Gate**: Unit tests for research plan generation, synthesis, citation verification, and report formatting.

---

### Phase 5: Intelligent Multi-Agent Orchestration (Module D)
**Goal:** Decompose monolithic orchestrator into a team of specialized agents with controlled function calling.
- **Tasks**:
  1. Agent roles:
     - **Intent Router**: Classifies incoming query into Chat, Research, Knowledge, Productivity, or Code.
     - **Research Agent**: Drives web search and multi-source synthesis.
     - **Knowledge Agent**: Executes semantic RAG searches over user's personal documents.
     - **Productivity Agent**: Executes workspace actions (tasks, reminders, calendar, day plans).
     - **Code Assistant**: Explains, reviews, and refactors code snippets.
     - **Response Synthesizer**: Unifies agent outputs into formatted, cited answers.
  2. Controlled tool calling:
     - Schema validation via Zod for all tool inputs.
     - Tool execution timeouts and audit logging.
- **Testing Gate**: Unit tests for routing accuracy, tool execution safety, and multi-agent coordination.

---

### Phase 6: Multi-Tenant Memory & Document Intelligence (Modules E & F)
**Goal:** Add document uploads (PDF, DOCX, TXT, MD) and persistent cross-conversation memory with user isolation.
- **Tasks**:
  1. Document ingestion engine:
     - Upload route `POST /api/documents/upload` with multer / file validation.
     - Text extraction for PDF, DOCX, TXT, and Markdown.
     - Automatic chunking and vector embedding generation into user-isolated `rag_documents`.
  2. Conversation memory:
     - User-approved memories stored in `memories` table.
     - Context-aware retrieval injected into conversation prompt.
     - Memory review and deletion controls in user profile settings.
- **Testing Gate**: Tests for document parsing, user-isolated retrieval, and memory persistence.

---

### Phase 7: Advanced Productivity Workflows (Module G)
**Goal:** Connect AI research directly with daily productivity.
- **Tasks**:
  1. "Convert Research Findings to Tasks" button.
  2. Intelligent morning briefing enriched with pending tasks and schedule.
  3. Interactive time-block scheduling with drag/drop and completion status.
- **Testing Gate**: Integration tests for task creation from AI responses and calendar time-blocking.

---

### Phase 8: Production Hardening, Security & Performance
**Goal:** Ensure enterprise-grade security, SSRF defense, prompt injection isolation, and performance benchmarks.
- **Tasks**:
  1. Comprehensive security audit:
     - SSRF test suite targeting IP ranges and DNS rebinding.
     - Prompt injection boundary tests for untrusted search results and documents.
     - Rate-limit enforcement on search and research endpoints.
  2. Performance and load testing:
     - Latency benchmarking with `autocannon`.
     - Caching for repeated search queries and embeddings.
- **Testing Gate**: Security automated tests, SSRF denial tests, and performance benchmark records.

---

### Phase 9: Final Acceptance & Deployment Verification
**Goal:** Full regression testing across frontend, backend, Docker, and live deployment.
- **Tasks**:
  1. Complete regression run: `npm test`, `npm run test:coverage`, `npm run lint`, `npx playwright test`.
  2. Verify Docker container build and health.
  3. Update all documentation (`README.md`, `ARCHITECTURE.md`, `DEPLOYMENT.md`, `EVALS.md`).
- **Testing Gate**: 100% green tests, verified 0 accessibility violations, and clean production build.
