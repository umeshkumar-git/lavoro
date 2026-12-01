# Deployment Guide for Lavoro

This guide details deploying Lavoro to **Docker**, **Google Cloud Run**, **Render**, **Fly.io**, and **Vercel**, including configuration for the persistent database layer, start commands, environment variables, and live health verification.

---

## 1. Prerequisites

- Node.js 22+
- Docker CLI or Docker Compose installed
- Google Gemini API key (optional: falls back to deterministic demo responses if unset)
- JWT Secret (`JWT_SECRET` — minimum 32 characters in production)
- Start Command: `npm start` (which executes `node backend/server.js`)

---

## 2. Core Environment Variables

| Variable | Required? | Default / Example | Purpose |
| :--- | :--- | :--- | :--- |
| `PORT` | Optional | `10000` | Port listened to by Node. Bound to `0.0.0.0`. |
| `NODE_ENV` | **Yes** | `production` | Enables production mode and strict JWT validations. |
| `DATABASE_URL` | **Yes** | `sqlite:///app/data/lavoro.db` | Absolute URI pointing to the SQLite database on persistent disk. |
| `JWT_SECRET` | **Yes** | 32+ character random hex string | Secret key for signing and verifying JWTs. |
| `GEMINI_API_KEY` | Optional* | `AIzaSy...` | Google Gemini API key (demo provider used if omitted). |
| `AUTH_RATE_LIMIT_MAX` | Optional | `5` (or `100` for test) | Maximum auth requests per IP per minute. |
| `API_RATE_LIMIT_MAX` | Optional | `300` (non-prod) / `60` | Maximum general API requests per minute per IP. |
| `AI_RATE_LIMIT_PER_MIN` | Optional | `20` | Maximum AI requests per minute per user/IP. |
| `TAVILY_API_KEY` | Optional | `tvly-...` | Live web search provider (falls back to offline mock corpus if unset). |
| `BRAVE_SEARCH_API_KEY` | Optional | `BSA...` | Secondary live web search provider. |
| `GOOGLE_SEARCH_API_KEY` | Optional | `AIza...` | Google Custom Search JSON API key (paired with `GOOGLE_SEARCH_ENGINE_ID`). |
| `GOOGLE_SEARCH_ENGINE_ID` | Optional | `012345...` | Google Programmable Search Engine (`cx`) identifier. |
| `GEMINI_STREAM_TIMEOUT_MS` | Optional | `12000` | Per-chunk / initial stream inactivity timeout (ms) before failing over. |
| `GEMINI_STREAM_TOTAL_TIMEOUT_MS` | Optional | `45000` | Maximum total duration (ms) permitted for a single streaming turn. |
| `ALLOW_MOCK_SEARCH` | Optional | `false` in prod | Must be `false` (default) in `NODE_ENV=production` so offline mock results never mask missing search keys. |
| `ENABLE_PROJECT_TOOLS` | Optional | `false` | Code tool access (strictly disabled in production). |

> [!NOTE]
> **Data Privacy & Structured Logging**: Structured logging (`pino-http`) redacts Authorization headers, cookies, and request bodies, which reduces the risk of logging sensitive data (see tests/unit/logging.test.js).

---

## 3. Google Cloud Run Deployment *(To confirm before deploying)*

Google Cloud Run executes containerized instances with automatic HTTPS, horizontal scaling, and zero idle cost. *(To confirm before deploying)*

### Automated Script Deployment *(To confirm before deploying)*

Run the automated helper script from the repository root:

```bash
export GEMINI_API_KEY="your-gemini-api-key"
export JWT_SECRET="your-secure-32-char-random-jwt-secret"
./deploy.sh
```

### Manual Cloud Run Step-by-Step *(To confirm before deploying)*

1. **Configure GCP Project**:

    ```bash
    export PROJECT_ID="your-gcp-project-id"
    export REGION="us-central1"
    gcloud config set project $PROJECT_ID
    gcloud config set run/region $REGION

    # Enable required Cloud APIs
    gcloud services enable run.googleapis.com \
      containerregistry.googleapis.com \
      cloudbuild.googleapis.com
    ```

2. **Build and Submit Container Image**:

    ```bash
    gcloud builds submit --tag gcr.io/$PROJECT_ID/lavoro:latest
    ```

3. **Deploy to Cloud Run with Persistence Configuration**:
    ```bash
    gcloud run deploy lavoro \
      --image gcr.io/$PROJECT_ID/lavoro:latest \
      --platform managed \
      --region $REGION \
      --allow-unauthenticated \
      --set-env-vars NODE_ENV="production" \
      --set-env-vars DATABASE_URL="sqlite:///app/data/lavoro.db" \
      --set-env-vars GEMINI_API_KEY="your-gemini-api-key" \
      --set-env-vars GEMINI_MODEL="gemini-3-flash-preview" \
      --set-env-vars JWT_SECRET="your-secure-32-char-random-jwt-secret" \
      --set-env-vars AUTH_RATE_LIMIT_MAX="5" \
      --set-env-vars AI_RATE_LIMIT_PER_MIN="20" \
      --set-env-vars ENABLE_PROJECT_TOOLS="false" \
      --memory 512Mi \
      --cpu 2 \
      --timeout 3600
    ```

> [!TIP]
> **Persistent Volume Mounting on Cloud Run**:
> To persist SQLite across multi-instance cold starts, mount a Cloud Storage bucket as a volume using Cloud Run volume mounts: *(To confirm before deploying)*
>
> ```bash
> gcloud run services update lavoro \
>   --add-volume name=sqlite-data,type=cloud-storage,bucket=your-data-bucket \
>   --add-volume-mount volume=sqlite-data,mount-path=/app/data
> ```
>
> Alternatively, connect an external managed database simply by updating `DATABASE_URL` (e.g. `DATABASE_URL=postgresql://user:pass@host:5432/lavoro`).

---

## 4. Persistent Container Hosting (Render & Fly.io) *(To confirm before deploying)*

Because Lavoro's embedded database uses SQLite in WAL mode, hosting on a container platform with a **persistent disk volume** ensures that user accounts, tasks, and refresh tokens survive server restarts and redeployments.

### Option A: Render (Docker with Persistent Disk) *(To confirm before deploying)*

A preconfigured [`render.yaml`](render.yaml) blueprint is included in the repository.

1. Connect your repository in the [Render Dashboard](https://dashboard.render.com). *(To confirm before deploying)*
2. Create a new **Blueprint** or **Web Service (Docker)**. *(To confirm before deploying)*
3. Set Start Command: `npm start` (or `node backend/server.js`).
4. Attach a persistent disk: *(To confirm before deploying)*
    - **Mount Path**: `/app/data`
    - **Size**: 1 GB
5. Set Environment Variables:
    - `DATABASE_URL`: `sqlite:///app/data/lavoro.db`
    - `GEMINI_API_KEY`: your Google Gemini API key
    - `JWT_SECRET`: 32+ character random string (or let Render generate one)
    - `NODE_ENV`: `production`
    - `AUTH_RATE_LIMIT_MAX`: `5`
    - `AI_RATE_LIMIT_PER_MIN`: `20`
    - `ENABLE_PROJECT_TOOLS`: `false`

### Option B: Fly.io (Docker with Volume) *(To confirm before deploying)*

A preconfigured [`fly.toml`](fly.toml) is included in the repository.

1. **Launch App**: *(To confirm before deploying)*
    ```bash
    fly launch --no-deploy
    ```
2. **Create Persistent Volume**: *(To confirm before deploying)*
    ```bash
    fly volumes create lavoro_data --size 1 --region iad
    ```
3. **Set Secrets and Deploy**: *(To confirm before deploying)*
    ```bash
    fly secrets set GEMINI_API_KEY="your-gemini-api-key" JWT_SECRET="$(openssl rand -hex 32)" NODE_ENV="production"
    fly deploy
    ```

---

## 5. Vercel Serverless Deployment (Ephemeral / Testing Only) *(To confirm before deploying)*

Lavoro includes a root [`vercel.json`](vercel.json) configuration mapping all routes to `backend/server.js`.

> [!WARNING]
> **Ephemeral Storage Limitation**: Vercel executes serverless functions in isolated, stateless microVMs. Writing to `/tmp/lavoro.db` is ephemeral and not shared across lambda instances. Data will vanish when instances scale to zero or route to parallel lambdas. Use Render, Fly.io, or Cloud Run with persistent volumes for a live portfolio demo where you demonstrate restart-surviving persistence. *(To confirm before deploying)*

1. **Install Vercel CLI**: *(To confirm before deploying)*

    ```bash
    npm i -g vercel
    ```

2. **Deploy**: *(To confirm before deploying)*

    ```bash
    vercel --prod
    ```

3. **Set Environment Variables in Vercel Dashboard**:
    - `NODE_ENV`: `production`
    - `GEMINI_API_KEY`: your Google Gemini API key
    - `JWT_SECRET`: your 32-character random secret
    - `DATABASE_URL`: `sqlite:///tmp/lavoro.db` (ephemeral serverless storage)
    - `AUTH_RATE_LIMIT_MAX`: `5`
    - `AI_RATE_LIMIT_PER_MIN`: `20`
    - `ENABLE_PROJECT_TOOLS`: `false`

---

## 6. Docker & Docker Compose Deployment

### Docker Compose (Persistent Named Volume)

The root [`docker-compose.yml`](docker-compose.yml) starts the container with a persistent Docker volume (`lavoro_data`) mounted at `/app/data`:

```bash
# Start container with volume persistence
docker compose up -d

# Verify logs and health
docker compose logs -f app
```

### Standalone Docker CLI

Run the production container locally with a bind mount:

```bash
# Build the Docker image
docker build -t lavoro:latest .

# Run container with local data directory mounted for persistent SQLite
docker run -d \
  -p 10000:10000 \
  -v $(pwd)/data:/app/data \
  -e GEMINI_API_KEY="your-gemini-api-key" \
  -e JWT_SECRET="your-secure-32-char-random-jwt-secret" \
  -e DATABASE_URL="sqlite:///app/data/lavoro.db" \
  --name lavoro-app \
  lavoro:latest
```

Open [http://localhost:10000](http://localhost:10000) in your browser.

---

## 6. SQLite WAL Backup & Recovery Procedure

Because Lavoro uses SQLite in `WAL` (`Write-Ahead Logging`) mode (`lavoro.db`, `lavoro.db-wal`, `lavoro.db-shm`), always create consistent snapshots using SQLite's online `.backup` API rather than copying raw files mid-write:

```bash
# Consistent online snapshot without stopping the server
sqlite3 data/lavoro.db ".backup 'backups/lavoro-$(date +%F).db'"

# Verify integrity of backup snapshot
sqlite3 "backups/lavoro-$(date +%F).db" "PRAGMA integrity_check;"
```

To restore cleanly: stop the container/process (waiting for `SIGTERM` graceful shutdown to flush SQLite and close sockets), replace `data/lavoro.db` alongside removing stale `-wal`/`-shm` sidecars if switching snapshots, and restart with `npm start` (auto-migrations run idempotently).

### Rollback Procedure

1. Pause/stop incoming deployment rollout and take a pre-rollback SQLite snapshot (`sqlite3 data/lavoro.db ".backup 'backups/pre-rollback.db'"`).
2. Restore the previous known-good container image / Git commit (`git checkout <previous-tag>`) on Render / Cloud Run / Docker.
3. Because migrations `006`–`008` are purely additive, rolling back application binaries against an upgraded SQLite file requires restoring the pre-release `.backup` snapshot ONLY if schema reversion is required.
4. Re-verify `/api/health` (`200 OK`, `"database": "sqlite"`) before resuming traffic.

---

## 7. Live Health & Verification Checklist

Once deployed, verify the service endpoints using `curl` or in the browser:

1. **Health & Persistence Check**:

    ```bash
    curl -s https://<YOUR_DEPLOYED_URL>/api/health | jq .
    ```

    _Expected Response:_

    ```json
    {
    	"success": true,
    	"status": "healthy",
    	"service": "Lavoro: Personal Daily Assistant",
    	"frontend": "vanilla-html-css-js",
    	"backend": "express",
    	"database": "sqlite-persisted",
    	"model": "gemini-3-flash-preview"
    }
    ```

2. **Interactive OpenAPI Swagger UI Documentation**:
   Navigate to `https://<YOUR_DEPLOYED_URL>/api/docs` in your browser to interactively explore and test all 22 API endpoints.

3. **OpenAPI Specification Raw JSON**:

    ```bash
    curl -s https://<YOUR_DEPLOYED_URL>/api/openapi.json | jq .info
    ```

4. **Security Headers Verification**:
    ```bash
    curl -I https://<YOUR_DEPLOYED_URL>/api/health
    ```
    _Verify presence of:_
    - `X-Content-Type-Options: nosniff`
    - `X-Frame-Options: SAMEORIGIN`
    - `Content-Security-Policy`
