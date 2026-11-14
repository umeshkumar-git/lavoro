# Lavoro — Baseline Verification Report (Phase 0)

Date: 2026-11-15
Branch: `main` (commit: `cf77518`)
Environment: macOS (Darwin 24.1.0), Node.js v22.20.0, npm 10.9.2

---

## 1. Test Suite Results

Ran: `npm test` (`node --test 'tests/**/*.test.js'`)

```text
✔ database initialization creates all required tables and migration records (0.87ms)
✔ users are persisted to SQLite with bcrypt password hashing (158.7ms)
✔ sessions, tasks, reminders, plans, and messages persist across simulated restart (5.80ms)
✔ refresh tokens are stored in SQLite and support atomic rotation (164.2ms)
✔ RAG documents are persisted and queried from SQLite (1.70ms)
✔ long documents are chunked with overlapping windows and metadata (0.65ms)
✔ background jobs persist status and completed results in SQLite (251.3ms)
✔ in-memory fallback path functions properly when DATABASE_URL is unset (82.1ms)
✔ health endpoint is available and reports healthy status (244.9ms)
✔ homepage serves the app shell with the premium dashboard HTML (3.89ms)
✔ dashboard summary is served through the cache-friendly metrics endpoint (2.43ms)
✔ login returns JWT tokens and protected routes require authentication (80.4ms)
✔ background queue endpoint accepts async jobs with a job identifier (2.62ms)
✔ daily executive summary generates a summary and productivity score (3.82ms)
✔ RAG query can index and retrieve relevant historical context (6.03ms)
✔ resolveSafePath resolves valid relative files and rejects invalid paths (11.46ms)
✔ getProjectStructure traverses workspace while skipping ignored directories (11.65ms)
✔ searchProject returns matching code lines and ignores empty queries (45.75ms)
✔ buildPrompt constructs a fully-structured prompt with system and developer instructions (1.86ms)
✔ buildPrompt handles empty or minimal context gracefully without errors (0.24ms)
✔ helmet applies standard security headers across HTTP responses (13.87ms)
✔ zod schema validation rejects invalid profile updates with 400 (21.23ms)
✔ zod schema validation rejects invalid task payloads with 400 and descriptive errors (5.79ms)
✔ zod schema validation rejects reminders missing schedule times with 400 (4.53ms)
✔ zod schema validation rejects empty chat messages with 400 (2.47ms)
✔ zod schema validation rejects malformed login credentials with 400 (2.32ms)
✔ auth rate limiter restricts /api/auth/login to max attempts per IP with 429 (13.46ms)
... (54 passing tests total)

ℹ tests 54
ℹ suites 0
ℹ pass 54
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1713.66
```

---

## 2. Test Coverage Report (c8)

Ran: `npm run test:coverage` (`c8 node --test 'tests/**/*.test.js'`)

```text
-------------------|---------|----------|---------|---------|-------------------
File               | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s 
-------------------|---------|----------|---------|---------|-------------------
All files          |   85.26 |    69.67 |   88.79 |   85.26 |                   
 src               |   84.15 |    58.13 |      40 |   84.15 |                   
  app.js           |   84.15 |    58.13 |      40 |   84.15 | ...86-397,399-402 
 src/ai            |   80.25 |    73.24 |   82.35 |   80.25 |                   
  context.js       |   88.46 |    66.66 |     100 |   88.46 | 38-40,43-45       
  modes.js         |     100 |      100 |     100 |     100 |                   
  orchestrator.js  |   71.31 |    65.78 |   73.33 |   71.31 | ...02-203,212-229 
  prompts.js       |     100 |      100 |     100 |     100 |                   
  providers.js     |   68.15 |     67.3 |   77.77 |   68.15 | ...17-218,286-294 
  tools.js         |   85.36 |       56 |     100 |   85.36 | ...24-229,237-238 
 src/cache         |   69.69 |       60 |   66.66 |   69.69 |                   
  redisCache.js    |   69.69 |       60 |   66.66 |   69.69 | 6,8-12,23-26      
 src/config        |   96.42 |    66.66 |     100 |   96.42 |                   
  index.js         |   95.23 |       50 |     100 |   95.23 | 8-9               
  logger.js        |     100 |      100 |     100 |     100 |                   
 src/data          |   90.82 |    67.12 |     100 |   90.82 |                   
  store.js         |   90.82 |    67.12 |     100 |   90.82 | ...13-523,531-534 
 src/db            |   79.91 |     72.5 |     100 |   79.91 |                   
  index.js         |   89.23 |    72.41 |     100 |   89.23 | ...54,57-61,78-79 
  migrate.js       |   67.02 |    72.72 |     100 |   67.02 | 13-14,28-29,68-94 
 src/middleware    |   78.22 |    70.37 |   83.33 |   78.22 |                   
  auth.js          |   55.55 |       75 |      50 |   55.55 | 24-28,31-49       
  rateLimit.js     |   93.47 |    63.63 |     100 |   93.47 | 15-17             
  validation.js    |     100 |       75 |     100 |     100 | 3,6               
 src/repositories  |   96.35 |       56 |     100 |   96.35 |                   
  ...Repository.js |   96.35 |       56 |     100 |   96.35 | 25-26,117,126-127 
 src/routes        |   78.05 |       50 |     100 |   78.05 |                   
  aiRoutes.js      |      80 |    28.57 |     100 |      80 | 18-22             
  authRoutes.js    |    90.9 |    53.84 |     100 |    90.9 | 38-42             
  ...oardRoutes.js |   73.68 |       50 |     100 |   73.68 | 12-16             
  index.js         |     100 |      100 |     100 |     100 |                   
  ...tionRoutes.js |    57.5 |       60 |     100 |    57.5 | 14-25,33-37       
  jobsRoutes.js    |   85.29 |    66.66 |     100 |   85.29 | 10-14             
  ragRoutes.js     |   67.39 |     37.5 |     100 |   67.39 | 16-20,27-31,39-43 
 src/services      |   86.82 |    68.92 |   93.33 |   86.82 |                   
  authService.js   |   96.44 |       95 |     100 |   96.44 | 122-125,157-158   
  ...ardService.js |   95.83 |    81.81 |     100 |   95.83 | 37-38             
  ...aryService.js |   63.87 |    36.11 |   83.33 |   63.87 | ...20-146,151-165 
  ...ionService.js |   68.53 |    83.33 |   66.66 |   68.53 | 35-58,63-66       
  ...eueService.js |     100 |       60 |     100 |     100 | ...,83,99,104-111 
  ragService.js    |   93.39 |    71.18 |     100 |   93.39 | ...39-148,283-284 
 src/shared        |     100 |      100 |     100 |     100 |                   
  constants.js     |     100 |      100 |     100 |     100 |                   
  schemas.js       |     100 |      100 |     100 |     100 |                   
 src/utils         |     100 |    94.23 |     100 |     100 |                   
  ...ectScanner.js |     100 |    94.23 |     100 |     100 | 86,90,93          
-------------------|---------|----------|---------|---------|-------------------
```

### Coverage Totals
- **Statements**: 85.26%
- **Branches**: 69.67%
- **Functions**: 88.79%
- **Lines**: 85.26%

---

## 3. Application Startup Verification

### Plain Node
- Command: `PORT=10005 node backend/server.js`
- Status: **SUCCESS**
- Response from `GET /api/health`:
  ```json
  {
    "success": true,
    "status": "healthy",
    "service": "Lavoro: Personal Daily Assistant",
    "frontend": "vanilla-html-css-js",
    "backend": "express",
    "database": "in-memory",
    "auth": "jwt-rotation",
    "model": "demo",
    "modelFallbacks": []
  }
  ```

### Docker
- Command: `docker info`
- Status: **NOT INSTALLED / UNAVAILABLE**
- Error: `zsh:1: command not found: docker`
- Notes: The local machine environment does not have Docker or container CLI tools installed in PATH. Dockerfile syntax and instructions are inspected and ready for Docker environments.
