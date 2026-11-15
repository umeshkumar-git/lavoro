# Real Verification: Docker Compose & Persistence

**Date**: 2026-11-15  
**Environment**: macOS (OrbStack Docker Engine)  
**Verification Branch**: `verify/docker-compose`

---

## 1. Docker & Docker Compose Version Verification

```bash
docker --version
docker compose version
```
**Output**:
```text
Docker version 29.8.2, build 7fc2dff
Docker Compose version v5.5.0
```

---

## 2. Docker Compose Build & Startup

Command:
```bash
docker compose up --build -d
```
**Output**:
```text
[+] build 1/1
 ✔ Image daily-assistant-app Built                                        386.1s
[+] up 2/2
 ✔ Network daily-assistant_default Created                                  0.0s
 ✔ Container lavoro-app            Started                                  0.2s
```

*Note on Configuration Fix*: The original Dockerfile targeted `node:20-slim`, which resulted in a SIGSEGV (exit code 139) because `better-sqlite3@13.0.3` requires Node `>= 22` and compiles against v8 C++ headers exclusive to Node 22+. The Dockerfile was updated to `node:22-slim`, `.dockerignore` was updated to exclude host `node_modules` (`**/node_modules`), and `docker-compose.yml` was updated to support `path: .env, required: false` with fallback environment variables.

---

## 3. Container Status & Health Check

Command:
```bash
docker compose ps
```
**Output**:
```text
NAME         IMAGE                 COMMAND                  SERVICE   CREATED          STATUS                    PORTS
lavoro-app   daily-assistant-app   "docker-entrypoint.s…"   app       15 seconds ago   Up 15 seconds (healthy)   0.0.0.0:10000->10000/tcp, [::]:10000->10000/tcp
```

Command:
```bash
docker inspect --format='{{.State.Health.Status}}' lavoro-app
```
**Output**:
```text
healthy
```

---

## 4. HTTP Health Probe from Host

Command:
```bash
curl -i http://localhost:10000/api/health
```
**Output**:
```http
HTTP/1.1 200 OK
X-Request-Id: 5adf7078-ddc3-4225-ba5a-ba6ef91b734e
Content-Security-Policy: default-src 'self';base-uri 'self';font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com;form-action 'self';frame-ancestors 'self';img-src 'self' data: blob:;object-src 'none';script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com;script-src-attr 'none';style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com;upgrade-insecure-requests;connect-src 'self'
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Origin-Agent-Cluster: ?1
Referrer-Policy: no-referrer
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
X-DNS-Prefetch-Control: off
X-Download-Options: noopen
X-Frame-Options: SAMEORIGIN
X-Permitted-Cross-Domain-Policies: none
X-XSS-Protection: 0
Vary: Origin
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 59
X-RateLimit-Reset: 1794733801
Content-Type: application/json; charset=utf-8
Content-Length: 210
ETag: W/"d2-vEJwwmuUtUHIVgYb3f+JYtYMCAs"
Date: Sun, 15 Nov 2026 09:09:00 GMT
Connection: keep-alive
Keep-Alive: timeout=5

{"success":true,"status":"healthy","service":"Lavoro: Personal Daily Assistant","frontend":"vanilla-html-css-js","backend":"express","database":"sqlite","auth":"jwt-rotation","model":"demo","modelFallbacks":[]}
```

---

## 5. Volume Persistence Across Container Restart

### Step A: Create Unique Task via Authenticated API
```bash
TOKEN=$(curl -s -X POST http://localhost:10000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"dev-seed-password-do-not-use-in-prod"}' \
  | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>console.log(JSON.parse(d).tokens.accessToken))')

curl -s -X POST http://localhost:10000/api/tasks \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Docker volume persistence verification test task - 20261115","priority":"high","due":"2026-11-16T10:00:00Z"}'
```
**Output**:
```json
{
  "success": true,
  "tasks": [
    {
      "id": "1794733629361-8653bcf89e80c",
      "title": "Docker volume persistence verification test task - 20261115",
      "priority": "high",
      "status": "todo",
      "due": "2026-11-16T10:00:00Z",
      "category": "general",
      "createdAt": "2026-11-15T09:07:09.361Z"
    }
  ]
}
```

### Step B: Restart Container
```bash
docker compose restart
```
**Output**:
```text
[+] restart 1/1
 ✔ Container lavoro-app Restarted                                          10.2s
```

### Step C: Verify Task Exists After Container Restart
```bash
docker compose exec app node -e '
const { getDb } = require("./backend/src/db");
const db = getDb();
const task = db.prepare("SELECT * FROM tasks WHERE title LIKE ?").get("%Docker volume persistence verification test task%");
console.log("Found task after restart:", task);
'
```
**Output**:
```text
Found task after restart: {
  id: '1794733629361-8653bcf89e80c',
  session_id: '192.168.97.1',
  title: 'Docker volume persistence verification test task - 20261115',
  priority: 'high',
  status: 'todo',
  due: '2026-11-16T10:00:00Z',
  category: 'general',
  created_at: '2026-11-15T09:07:09.361Z'
}
```

---

## 6. Volume Persistence Across Full Teardown (`docker compose down` → `up`)

### Step A: Teardown Container and Network
```bash
docker compose down
```
**Output**:
```text
[+] down 2/2
 ✔ Container lavoro-app            Removed                                 10.2s
 ✔ Network daily-assistant_default Removed                                  0.1s
```

### Step B: Recreate and Start Container
```bash
docker compose up -d
```
**Output**:
```text
[+] up 2/2
 ✔ Network daily-assistant_default Created                                  0.0s
 ✔ Container lavoro-app            Started                                  0.1s
```

### Step C: Confirm Health and Query Preserved Data
```bash
docker compose exec app node -e '
const { getDb } = require("./backend/src/db");
const db = getDb();
const task = db.prepare("SELECT * FROM tasks WHERE title LIKE ?").get("%Docker volume persistence verification test task%");
console.log("SURVIVED DOCKER COMPOSE DOWN/UP:", task);
'
```
**Output**:
```text
SURVIVED DOCKER COMPOSE DOWN/UP: {
  id: '1794733629361-8653bcf89e80c',
  session_id: '192.168.97.1',
  title: 'Docker volume persistence verification test task - 20261115',
  priority: 'high',
  status: 'todo',
  due: '2026-11-16T10:00:00Z',
  category: 'general',
  created_at: '2026-11-15T09:07:09.361Z'
}
```
*Conclusion*: Data persistence across container destruction and recreation verified. The named volume `lavoro_sqlite_data` maintains SQLite state, migrations, and user entries intact.
