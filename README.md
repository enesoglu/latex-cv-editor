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
  - Engine hardening via `texmf.cnf` & environment (`openin_any=p`, `openout_any=p`, `shell_escape=f`, `-no-shell-escape`), `timeout -k`, `prlimit`, and process-group cleanup.
  - App-level global concurrency gate, waiting queue, per-IP token-bucket rate limiting, file/magic-byte validation, and salted IP hashing in JSON logs.

## Architecture

```
Browser (CodeMirror 6 + PDF.js + IndexedDB)
   │  HTTPS
   ▼
Reverse Proxy (Caddy / TLS, sets X-CV-Client-IP)
   │  127.0.0.1:8094 -> :8080
   ▼
api container (distroless Go + embedded SPA)
   │  internal network (`jobs`, internal: true)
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

- `MAX_CONCURRENT_COMPILES` (default `2`), `MAX_COMPILE_QUEUE` (default `8`), `QUEUE_WAIT_TIMEOUT_SEC` (default `15`)
- `RATE_LIMIT_PER_MIN` (default `6`), `RATE_LIMIT_BURST` (default `3`), `RATE_LIMIT_PER_HOUR` (default `60`)
- `MAX_REQUEST_MB` (`10`), `MAX_ASSET_MB` (`5`), `MAX_FILES` (`50`), `MAX_PDF_MB` (`10`), `MAX_LOG_KB` (`200`)
- `CLIENT_IP_HEADER` (default `X-CV-Client-IP`) & `TRUSTED_PROXY_CIDRS`
- `COMPILE_TIMEOUT_SEC` (`30`), `PRLIMIT_AS_MB`, `PRLIMIT_CPU_SEC` (`20`), `PRLIMIT_FSIZE_MB` (`50`)

## Privacy

- All CV files stay in your browser's IndexedDB.
- Compilation jobs run in ephemeral `/work` `tmpfs` directories and are removed immediately upon completion or timeout.
- Server JSON logs omit `.tex` source content, asset filenames, and raw client IP addresses.
- See `/privacy` on a running instance for the user-facing privacy notice.

## Production Deployment

See [`OPERATIONS.md`](OPERATIONS.md) for the production `compose.production.yml` deploy and rollback runbook.

## License

[MIT](LICENSE)
