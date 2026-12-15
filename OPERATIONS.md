# Operations Runbook (`cv.enesoglu.com`)

This document describes the production deployment, configuration, and rollback workflow for `latex-cv-editor` using `compose.production.yml`.

## Container Images

CI builds and pushes multi-stage images to GitHub Container Registry on every push to `main` (only after `test` and `docker-verify` succeed):

- `ghcr.io/enesoglu/latex-cv-editor-api:<sha>` (and `:latest`)
- `ghcr.io/enesoglu/latex-cv-editor-worker:<sha>` (and `:latest`)

CI **never** SSHes or deploys to the host. Deployments are run manually by the operator.

## Host Layout

- `/opt/latex-cv-editor/compose.production.yml`
- `/opt/latex-cv-editor/.env` (contains `IMAGE_TAG` and `CV_HOST_PORT=8094`)
- `/etc/latex-cv-editor/app.env` (`root:root`, mode `0600`) — copied from `app.env.example`

### Important Reverse Proxy Note (`X-CV-Client-IP`)

When host Caddy proxies to `127.0.0.1:8094`, Docker's bridge forwards the connection into the `api` container from the Docker bridge gateway IP (typically inside `172.16.0.0/12`, e.g., `172.18.0.1`), not `127.0.0.1`.  
`app.env.example` sets:

```env
CLIENT_IP_HEADER=X-CV-Client-IP
TRUSTED_PROXY_CIDRS=127.0.0.1/8,::1/128,172.16.0.0/12
```

Because port `8094` is bound strictly to `127.0.0.1` on the host, only host-local proxies (Caddy) can reach it via the bridge. External peers cannot spoof `X-CV-Client-IP` directly.

## Deploy Procedure

In `/opt/latex-cv-editor`:

```bash
# 1. Pin the commit SHA from GitHub Actions
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=<full-40-char-sha>/' .env

# 2. Validate compose configuration
docker compose -f compose.production.yml config --quiet

# 3. Pull verified images from GHCR
docker compose -f compose.production.yml pull

# 4. Recreate containers and wait for healthchecks (/livez + live pdflatex compile)
docker compose -f compose.production.yml up -d --wait

# 5. Verify endpoints on loopback
curl -fsS http://127.0.0.1:8094/livez
curl -fsS http://127.0.0.1:8094/healthz
```

## Rollback

The service is completely stateless with zero database or schema migrations. To roll back:

```bash
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=<previous-sha>/' .env
docker compose -f compose.production.yml pull
docker compose -f compose.production.yml up -d --wait
curl -fsS http://127.0.0.1:8094/healthz
```

## Endpoints

- `GET /livez` — Process liveness (`200 {"status":"ok","checks":{"process":"ok"}}`).
- `GET /healthz` — Checks worker `/livez` and runs a minimal `pdflatex` compile; cached for `HEALTHZ_CACHE_TTL_SEC` (default `60s`).
- `GET /privacy` — User-facing privacy notice.
- `GET /api/templates` — Returns bundled CV templates.
- `POST /api/compile` — Rate-limited, concurrency-bounded multipart LaTeX compilation.

## Logs

Both `api` and `worker` emit structured JSON logs to `stdout` (`docker compose -f compose.production.yml logs -f`). Logs contain job IDs, salted `ip_hash` digests, engine names, durations, page counts, peak RSS, and exit reasons — never `.tex` contents, asset filenames, or raw IPs.
