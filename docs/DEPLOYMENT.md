# Deployment Guide: Lavoro Assistant

This document outlines the production deployment process for **Lavoro: Personal Daily Assistant**. It provides step-by-step instructions for deploying to **Render** and **Fly.io**, configuring persistent storage for embedded SQLite, establishing health checks, and managing database seeding.

---

## 1. Runtime & Network Binding

Lavoro is designed to run in containerized and cloud PaaS environments without code modifications:
- **Port Reading**: The application reads `PORT` from the environment (`process.env.PORT`), defaulting to `10000` (`backend/src/config/index.js`).
- **Host Binding**: The HTTP server explicitly binds to `0.0.0.0` (`backend/server.js`), allowing reverse proxies and external ingress controllers to route traffic to the container.
- **Health Check Path**: The primary health check is available at `GET /api/health`. It returns HTTP 200 with JSON status details without requiring authentication.

---

## 2. Environment Variables

Configure the following environment variables in your deployment dashboard or secrets manager:

| Variable | Required? | Default / Example | Purpose |
| :--- | :--- | :--- | :--- |
| `PORT` | Optional | `10000` | Port listened to by Node. Automatically set by Render/Fly.io. |
| `NODE_ENV` | **Yes** | `production` | Enables production hardening, strict JWT checks, and disables dev fallbacks. |
| `DATABASE_URL` | **Yes** | `sqlite:///app/data/lavoro.db` | Absolute URI pointing to the SQLite database on the persistent disk. |
| `JWT_SECRET` | **Yes** | 32+ character random hex string | Secret key for signing and verifying JSON Web Tokens. Must be ≥ 32 characters in production. |
| `JWT_ACCESS_TTL` | Optional | `15m` | Lifetime of short-lived access tokens. |
| `JWT_REFRESH_TTL` | Optional | `7d` | Lifetime of rotating refresh tokens. |
| `GEMINI_API_KEY` | Optional* | `AIzaSy...` | Google Gemini API key. If unset, Lavoro operates in offline demo mode. |
| `GEMINI_MODEL` | Optional | `gemini-3-flash-preview` | Primary Gemini model for chat and planning. |
| `AI_RATE_LIMIT_PER_MIN` | Optional | `20` | Maximum AI requests allowed per minute per authenticated user (or IP fallback). |
| `ENABLE_PROJECT_TOOLS` | Optional | `false` | Workspace code tool execution (disable in production for isolation). |
| `LOG_LEVEL` | Optional | `info` | Pino logging level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`). |

> **Note on JWT_SECRET**: Generate a cryptographically secure 256-bit secret using:
> ```bash
> node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
> ```

---

## 3. Persistent Disk Configuration (SQLite)

Lavoro utilizes embedded SQLite (`better-sqlite3`) configured with Write-Ahead Logging (`WAL`) mode for low latency and transactional integrity. Because cloud containers have ephemeral root filesystems, **you must attach a persistent volume** to keep user accounts, tasks, plans, and refresh tokens safe across restarts and redeployments.

- **Mount Directory**: `/app/data` (for Docker container) or `./data` (for bare Node.js runtime).
- **Database File**: `/app/data/lavoro.db` (represented in `DATABASE_URL=sqlite:///app/data/lavoro.db`).

---

## 4. Option A: Deploying on Render

Render provides managed Web Services with native persistent disks and Docker support.

### Step 1: Create Web Service
1. In the **Render Dashboard**, select **New +** → **Web Service**.
2. Connect your GitHub repository (`lavoro`).
3. Set the following basic parameters:
   - **Name**: `lavoro-assistant`
   - **Region**: Choose the region closest to your users.
   - **Environment**: `Docker` (or `Node` if deploying directly from source).
   - **Plan**: Starter or standard (persistent disks require a paid plan).

### Step 2: Configure Health Check & Ingress
- **Health Check Path**: `/api/health`

### Step 3: Attach Persistent Disk
1. In the service settings, scroll down to **Disks** and click **Add Disk**.
2. Configure the disk:
   - **Name**: `lavoro-data`
   - **Mount Path**: `/app/data` (Docker) or `/opt/render/project/src/data` (Native Node)
   - **Size**: `1 GB` (sufficient for hundreds of thousands of tasks and sessions)

### Step 4: Configure Environment Variables
Navigate to **Environment** and add:
```env
NODE_ENV=production
DATABASE_URL=sqlite:///app/data/lavoro.db
JWT_SECRET=<your-32-char-random-secret>
GEMINI_API_KEY=<your-gemini-key>
AI_RATE_LIMIT_PER_MIN=20
LOG_LEVEL=info
```

### Step 5: Seeding Demo Accounts (Staging / First Run)
By default, `scripts/seed.js` prohibits seeding when `NODE_ENV=production` to prevent default credentials in public environments. To seed demo accounts for demonstration:
1. Open the **Shell** tab in the Render Dashboard.
2. Run the seed script with an explicit staging password:
   ```bash
   NODE_ENV=staging DEV_SEED_PASSWORD="AStrongCustomPassword123!" npm run seed
   ```
3. Verify that the admin account (`admin@example.com`) can log in.

---

## 5. Option B: Deploying on Fly.io

Fly.io runs applications globally in lightweight Firecracker microVMs with fast NVMe persistent volumes.

### Step 1: Initialize Fly Application
Run `fly launch` in your repository root without deploying immediately:
```bash
fly launch --no-deploy
```

### Step 2: Create Persistent Volume
Create an NVMe-backed volume for SQLite in your designated primary region (e.g., `iad` or `sin`):
```bash
fly volumes create lavoro_data --region iad --size 1
```

### Step 3: Configure `fly.toml`
Ensure your `fly.toml` includes the volume mount, health check, and internal port:

```toml
app = "lavoro-assistant"
primary_region = "iad"

[build]
  dockerfile = "Dockerfile"

[env]
  PORT = "10000"
  DATABASE_URL = "sqlite:///app/data/lavoro.db"
  LOG_LEVEL = "info"
  AI_RATE_LIMIT_PER_MIN = "20"
  ENABLE_PROJECT_TOOLS = "false"

[mounts]
  source = "lavoro_data"
  destination = "/app/data"
  initial_size = "1GB"

[http_service]
  internal_port = 10000
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 1

  [[http_service.checks]]
    interval = "15s"
    timeout = "5s"
    grace_period = "10s"
    method = "GET"
    path = "/api/health"
```

### Step 4: Set Production Secrets
Inject sensitive keys securely:
```bash
fly secrets set \
  JWT_SECRET="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')" \
  GEMINI_API_KEY="AIzaSy..." \
  NODE_ENV="production"
```

### Step 5: Deploy
Deploy the container to Fly.io:
```bash
fly deploy
```

### Step 6: Seeding Demo Accounts on Fly.io
To seed initial demo accounts into the persistent volume on Fly.io:
```bash
fly ssh console -C "sh -c 'NODE_ENV=staging DEV_SEED_PASSWORD=\"AStrongCustomPassword123!\" node scripts/seed.js'"
```

---

## 6. Verification Checklist

After deploying, verify the deployment:

1. **Health Check**:
   ```bash
   curl -i https://<your-deployed-domain>/api/health
   # Expected: HTTP/1.1 200 OK
   # Content-Type: application/json
   # {"success":true,"status":"healthy",...}
   ```
2. **Request IDs & Headers**:
   ```bash
   curl -i https://<your-deployed-domain>/api/health
   # Verify that 'x-request-id' header is returned in the response
   ```
3. **Database Persistence Verification**:
   - Create a new task via the UI.
   - Restart the service container in the dashboard (`fly apps restart` or Render "Manual Deploy" → "Clear build cache & deploy").
   - Reload the UI and confirm the task is still present.
4. **Rate Limiting**:
   - Verify that sending more than 20 requests per minute to `/api/chat` or `/api/plans` returns HTTP 429 with a `Retry-After` header.
