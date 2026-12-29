# Operations Runbook (`cv.enesoglu.com`)

This document describes the production deployment, configuration, and rollback workflow for `latex-cv-editor` using `compose.production.yml`.

## Container Images

CI builds and pushes multi-stage images to GitHub Container Registry on every push to `main` (only after `test` and `docker-verify` succeed):

- `ghcr.io/enesoglu/latex-cv-editor-api:<sha>` (and `:latest`)
- `ghcr.io/enesoglu/latex-cv-editor-worker:<sha>` (and `:latest`)

The `deploy` job then puts that commit live; see [Automatic Deploy](#automatic-deploy).

## Host Layout

- `/opt/latex-cv-editor/compose.production.yml`
- `/opt/latex-cv-editor/.env` (contains `IMAGE_TAG`, `API_DIGEST`, `WORKER_DIGEST` and `CV_HOST_PORT=8094`; optionally `CV_EDGE_SUBNET`, `CV_EDGE_GATEWAY`, `CV_JOBS_SUBNET`, `CV_JOBS_GATEWAY`)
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

## Automatic Deploy

Every push to `main` that passes `test` and `docker-verify` goes live, including merged Dependabot PRs. Runs on `main` go one at a time.

1. The `deploy` job opens one SSH connection as `deploy-cv` and sends the full commit SHA. It never retries, because repeated SSH failures trigger fail2ban.
2. The key is limited to one forced command, and sudo allows that user only `/usr/local/sbin/cv-deploy <40 hex characters>`. The user is not in the `docker` group.
3. [`deploy/cv-deploy`](deploy/cv-deploy) pulls both images for that SHA, pins their digests, backs up `.env` to `.env.bak-*`, recreates the two containers and waits until `/healthz` reports the new version.
4. If that fails, it restores the previous `.env`, starts the previous version and fails the job. It finishes the rollback even if the SSH connection drops.
5. The job checks that `https://cv.enesoglu.com/healthz` reports the same SHA.

The site is unavailable for several seconds while the containers are recreated, and longer if a bad version has to be rolled back. The script does not touch Caddy, other containers or volumes, and it never prunes old images; remove those during regular maintenance. It stops if less than 5 GiB of disk is free.

Command output and container logs go to `/var/log/cv-deploy.log` (root only), because the Actions log is public.

### Files that are still updated by hand

A merge does not change these files on the server:

- `compose.production.yml`: if it changes, the deploy stops before touching the running version until the new file is installed. Run the server setup block below again with the new commit, then re-run the failed job.
- `/usr/local/sbin/cv-deploy`: installed by the same block.
- `/etc/latex-cv-editor/app.env`: nothing detects a change in `app.env.example`.

### Server setup

Create a key used only for this deploy, then run this on the server with the commit to install from and the **public** key:

```bash
sudo bash <<'EOF'
set -euo pipefail
commit='<full-40-char-sha>'
public_key='ssh-ed25519 <key> github-actions@latex-cv-editor'
[[ "$commit" =~ ^[0-9a-f]{40}$ && "$public_key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\ [a-z@-]+$ ]]
tmp=$(mktemp -d); trap 'rm -rf -- "$tmp"' EXIT; cd "$tmp"
base="https://raw.githubusercontent.com/enesoglu/latex-cv-editor/$commit"
curl -fsS --remote-name-all "$base/deploy/cv-deploy" "$base/compose.production.yml"
docker compose -f compose.production.yml --env-file /opt/latex-cv-editor/.env config --quiet
echo 'deploy-cv ALL=(root) NOPASSWD: /usr/local/sbin/cv-deploy ^[0-9a-f]{40}$' > sudoers
visudo -cf sudoers

id deploy-cv >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deploy-cv
usermod --password '*' deploy-cv
install -d -o root -g root -m 755 /home/deploy-cv /home/deploy-cv/.ssh
printf 'restrict,command="exec sudo -n /usr/local/sbin/cv-deploy \\"$SSH_ORIGINAL_COMMAND\\"" %s\n' "$public_key" > authorized_keys
install -o root -g root -m 644 authorized_keys /home/deploy-cv/.ssh/authorized_keys

cp -p /opt/latex-cv-editor/compose.production.yml "/opt/latex-cv-editor/compose.production.yml.bak-$(date -u +%Y%m%dT%H%M%SZ)-before-digest"
install -o root -g root -m 644 compose.production.yml /opt/latex-cv-editor/compose.production.yml
install -o root -g root -m 755 cv-deploy /usr/local/sbin/cv-deploy
install -o root -g root -m 440 sudoers /etc/sudoers.d/cv-deploy
visudo -c
sudo -l -U deploy-cv
cat /home/deploy-cv/.ssh/authorized_keys
EOF
```

The GitHub environment `production` allows only `main` and holds `DEPLOY_HOST`, `DEPLOY_USER` (`deploy-cv`), `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`. If one is missing, the job shows a warning and skips the deploy.

## Rollback

The service is completely stateless with zero database or schema migrations.

To run an older commit that was published with automatic deploy, on the server:

```bash
sudo /usr/local/sbin/cv-deploy <full-40-char-sha>
```

For an older image, or if the script itself fails, restore a `.env` backup:

```bash
cd /opt/latex-cv-editor
sudo cp -p .env.bak-<timestamp>-before-<sha> .env
sudo docker compose -f compose.production.yml pull
sudo docker compose -f compose.production.yml up -d --wait
curl -fsS http://127.0.0.1:8094/healthz
```

The next push to `main` deploys again. For a lasting rollback, revert the commit on `main`.

To stop automatic deploys, remove `/etc/sudoers.d/cv-deploy` on the server.

## Endpoints

- `GET /livez` — Process liveness (`200 {"status":"ok","checks":{"process":"ok"}}`).
- `GET /healthz` — Checks worker `/livez` and runs a minimal `pdflatex` compile; cached for `HEALTHZ_CACHE_TTL_SEC` (default `60s`). `version` is the deployed commit SHA.
- `GET /privacy` — User-facing privacy notice.
- `GET /api/templates` — Returns bundled CV templates.
- `POST /api/compile` — Rate-limited, per-IP-concurrency-1, CPU-budgeted, and globally-gated multipart LaTeX compilation.

## Logs & `rlimit` Monitoring

Both `api` and `worker` emit structured JSON logs to `stdout` (`docker compose -f compose.production.yml logs -f`).

- Normal completions emit `compile_completed` (`api`) and `compile_job` (`worker`) with `job_id`, `ip_hash`, `engine`, `duration_ms`, `cpu_ms`, `pages`, `peak_rss_kb`, `exit_reason`, and `rlimit_type`.
- Resource-limit terminations emit distinct `WARN` events (`compile_rlimit_kill` on `api`, `rlimit_kill` on `worker`) with `rlimit_type` (`cpu`, `wall`, `fsize`, or `as`) and `peak_rss_kb` / `prlimit_as_mb` so you can monitor real `as` kills before adjusting `PRLIMIT_AS_MB` in `/etc/latex-cv-editor/app.env`.
- Logs never include `.tex` contents, user asset filenames, or raw IPs.
