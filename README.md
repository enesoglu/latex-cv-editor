# LaTeX CV Editor

A lightweight, privacy-first, Overleaf-style web editor tailored for LaTeX resumes and CVs.

Write `.tex` files in a browser-based CodeMirror 6 workspace, manage multi-file projects and image/PDF assets locally in **IndexedDB**, and compile via an isolated, stateless **TeX Live 2025** worker (`pdfLaTeX` & `XeLaTeX`) with instant **PDF.js** preview.

## Features

- **Local-First Browser Storage:** Projects, `.tex` sources, and assets live in browser IndexedDB. No user accounts and no server-side database.
- **Bundled CV Templates:** Ready-to-edit templates for Minimal ATS, ModernCV Classic, Academic/Research CV, and Unicode/Multilingual (XeLaTeX + `fontspec` + `Source Sans 3`).
- **Multi-File & Asset Support:** Create nested `.tex` / `.sty` / `.cls` / `.bib` files, upload `.png` / `.jpg` / `.pdf` assets (drag-and-drop supported), set the main entry file, and import/export `.zip` or `.tex` archives.
- **PDF.js Live Preview:** Preserves scroll position and zoom (`Fit` or percentage) across recompiles, flags multi-page CVs, and offers one-click PDF download.
- **Diagnostics & Log Viewer:** Parses TeX `! ...` and `file:line:` errors with click-to-jump line navigation and inspectable full compile logs.
- **Hardened Public Sandbox:**
  - Two-container architecture: distroless `api` gateway + `worker` on an `internal: true` Docker network (no internet egress).
  - Read-only root filesystems, non-root UIDs, `cap_drop: ALL`, `no-new-privileges`, `pids_limit`, memory/CPU caps, and ephemeral `tmpfs` `/work` directories deleted after every compile.
  - Engine hardening via `texmf.cnf` & environment (`openin_any=p`, `openout_any=p`, `shell_escape=f`, `-no-shell-escape`), per-job wall timeout (`25s`), `prlimit` (`CPU=12s`, `AS=512 MiB`, `FSIZE=50 MiB`, `NPROC=64`), max 2 passes, and process-group cleanup.
  - App-level global concurrency gate (`2` active, `8` queue), per-IP concurrency (`1` active — immediate `429`), per-IP rolling CPU budget (`60s` per `10 min`), per-IP request rate limiting (`6/min` burst `3`, `60/hr`), file/magic-byte validation, and salted IP hashing in JSON logs.

## TeX Live Pinning

The `worker` container builds a minimal **TeX Live 2025** installation via `install-tl` (`scheme-basic` + required CV packages, docs/sources stripped) pinned to the frozen TL 2025 historic repository:

- **TeX Live Year:** `2025` (`ARG TL_YEAR=2025`)
- **Primary Repository URL:** `https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final`
- **Fallback Repository URL:** `https://texlive.info/historic/systems/texlive/2025/tlnet-final`

## HTTP Security Headers

The `api` service sets these security headers on all HTTP responses itself (in `internal/api/server.go`), compatible with same-origin PDF.js workers and `blob:` PDF rendering:

- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`
- `X-Content-Type-Options`: `nosniff`
- `Referrer-Policy`: `no-referrer`
- `X-Frame-Options`: `DENY`

## Architecture

```
Browser (CodeMirror 6 + PDF.js + IndexedDB)
   │  HTTPS
   ▼
Reverse Proxy (Caddy / TLS, sets X-CV-Client-IP)
   │  127.0.0.1:8094 -> :8080 (edge subnet 172.30.94.0/24, gateway 172.30.94.1)
   ▼
api container (distroless Go + embedded SPA)
   │  internal network (`jobs`, internal: true, subnet 172.30.95.0/24)
   ▼
worker container (non-root, read-only rootfs, tmpfs /work, TeX Live 2025)
```

## Quick Start (Docker Compose)

1. Copy the example environment files:
   ```bash
   cp .env.example .env
   cp app.env.example app.env
   ```
2. Build and start the stack:
   ```bash
   docker compose up -d --build --wait
   ```
3. Open `http://127.0.0.1:8094` in your browser.
4. Check health endpoints:
   ```bash
   curl http://127.0.0.1:8094/livez
   curl http://127.0.0.1:8094/healthz
   ```

## Local Development

**Prerequisites:** Go 1.25+, Node.js 22+, and Docker (or a local `pdflatex`/`xelatex` for worker testing).

```bash
# 1. Build frontend assets
cd web
npm ci
npm run build
cd ..

# 2. Run Go unit tests
go test -race ./...
```

For full-stack verification (templates + sandbox security tests):
```bash
docker compose up -d --build --wait
bash scripts/verify-templates.sh http://127.0.0.1:8094
bash scripts/verify-security.sh http://127.0.0.1:8094 compose.yml
```

## Configuration

All runtime limits and operational knobs are configured via environment variables (see [`app.env.example`](app.env.example) and [`OPERATIONS.md`](OPERATIONS.md)):

- `MAX_CONCURRENT_COMPILES` (`2`), `MAX_COMPILE_QUEUE` (`8`), `QUEUE_WAIT_TIMEOUT_SEC` (`15`)
- `MAX_CONCURRENT_PER_IP` (`1`), `CPU_BUDGET_SEC` (`60`), `CPU_BUDGET_WINDOW_SEC` (`600`)
- `RATE_LIMIT_PER_MIN` (`6`), `RATE_LIMIT_BURST` (`3`), `RATE_LIMIT_PER_HOUR` (`60`)
- `MAX_REQUEST_MB` (`10`), `MAX_ASSET_MB` (`5`), `MAX_FILES` (`50`), `MAX_PDF_MB` (`10`), `MAX_LOG_KB` (`200`)
- `CLIENT_IP_HEADER` (`X-CV-Client-IP`) & `TRUSTED_PROXY_CIDRS` (`127.0.0.1/8,::1/128,172.30.94.1/32` in `app.env.example`)
- `COMPILE_TIMEOUT_SEC` (`25` per job), `PRLIMIT_CPU_SEC` (`12` per job), `PRLIMIT_AS_MB` (`512`), `PRLIMIT_FSIZE_MB` (`50`), `PRLIMIT_NPROC` (`64`)

## Privacy

- All CV files stay in your browser's IndexedDB.
- Compilation jobs run in ephemeral `/work` `tmpfs` directories and are removed immediately upon completion or timeout.
- Server JSON logs omit `.tex` source content, asset filenames, and raw client IP addresses.
- See `/privacy` on a running instance for the user-facing privacy notice.

## Production Deployment

See [`OPERATIONS.md`](OPERATIONS.md) for the production `compose.production.yml` deploy and rollback runbook.

## License

[MIT](LICENSE)
