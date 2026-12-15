# Operations Runbook (`cv.enesoglu.com`)

This document describes the production deployment, configuration, and rollback workflow for `latex-cv-editor` using `compose.production.yml`.

## Container Images

CI builds and pushes multi-stage images to GitHub Container Registry on every push to `main` (only after `test` and `docker-verify` succeed):

- `ghcr.io/enesoglu/latex-cv-editor-api:<sha>` (and `:latest`)
- `ghcr.io/enesoglu/latex-cv-editor-worker:<sha>` (and `:latest`)

CI **never** SSHes or deploys to the host. Deployments are run manually by the operator.

## Host Layout

- `/opt/latex-cv-editor/compose.production.yml`
- `/opt/latex-cv-editor/.env` (contains `IMAGE_TAG` and `CV_HOST_PORT=8094`; optionally `CV_EDGE_SUBNET`, `CV_EDGE_GATEWAY`, `CV_JOBS_SUBNET`, `CV_JOBS_GATEWAY`)
- `/etc/latex-cv-editor/app.env` (`root:root`, mode `0600`) — copied from `app.env.example`

### Important Reverse Proxy & Subnet Trust Note (`X-CV-Client-IP`)

`compose.production.yml` pins the two Docker networks to separate subnets (overridable via `.env`):

- `edge`: `172.30.94.0/24` (gateway `172.30.94.1`)
- `jobs` (`internal: true`): `172.30.95.0/24` (gateway `172.30.95.1`)

When host Caddy proxies to `127.0.0.1:8094`, the `api` container sees the peer connection from the `edge` gateway (`172.30.94.1`), NOT from `172.16.0.0/12` broadly. `app.env.example` therefore trusts **only** loopback plus the pinned `edge` gateway:

```env
CLIENT_IP_HEADER=X-CV-Client-IP
TRUSTED_PROXY_CIDRS=127.0.0.1/8,::1/128,172.30.94.1/32
```

Because `jobs` (`172.30.95.0/24`) is excluded from `TRUSTED_PROXY_CIDRS`, any forged `X-CV-Client-IP` header sent from inside the `worker` container is rejected and rate-limited under the worker's own IP. If you override `CV_EDGE_SUBNET`/`CV_EDGE_GATEWAY` in `.env`, update `TRUSTED_PROXY_CIDRS` in `/etc/latex-cv-editor/app.env` to match `${CV_EDGE_GATEWAY}/32`.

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
- `POST /api/compile` — Rate-limited, per-IP-concurrency-1, CPU-budgeted, and globally-gated multipart LaTeX compilation.

## Logs & `rlimit` Monitoring

Both `api` and `worker` emit structured JSON logs to `stdout` (`docker compose -f compose.production.yml logs -f`).

- Normal completions emit `compile_completed` (`api`) and `compile_job` (`worker`) with `job_id`, `ip_hash`, `engine`, `duration_ms`, `cpu_ms`, `pages`, `peak_rss_kb`, `exit_reason`, and `rlimit_type`.
- Resource-limit terminations emit distinct `WARN` events (`compile_rlimit_kill` on `api`, `rlimit_kill` on `worker`) with `rlimit_type` (`cpu`, `wall`, `fsize`, or `as`) and `peak_rss_kb` / `prlimit_as_mb` so you can monitor real `as` kills before adjusting `PRLIMIT_AS_MB` in `/etc/latex-cv-editor/app.env`.
- Logs never include `.tex` contents, user asset filenames, or raw IPs.
