# LaTeX CV Editor

**A lightweight, privacy-first, local-first web editor tailored for LaTeX resumes and CVs.**

[![CI](https://github.com/enesoglu/latex-cv-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/enesoglu/latex-cv-editor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.26%2B-00ADD8?logo=go&logoColor=white)](go.mod)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](web/package.json)
[![TeX Live](https://img.shields.io/badge/TeX%20Live-2025-008080)](Dockerfile)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-cv.enesoglu.com-4c8bf5)](https://cv.enesoglu.com)

Write `.tex` files in a browser-based **CodeMirror 6** workspace, store multi-file projects and assets locally in **IndexedDB**, and compile PDFs through an isolated, stateless **TeX Live 2025** Docker worker (`pdfLaTeX` & `XeLaTeX`) with instant **PDF.js** live preview—no user accounts and no server-side database.

[**Try Live Demo →**](https://cv.enesoglu.com) · [Features](#features) · [Architecture](#architecture) · [Quick Start](#quick-start) · [Security Model](#security--sandbox-model) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

![LaTeX CV Editor workspace showing CodeMirror 6 editor and PDF.js live preview](docs/screenshot.png)

---

## Overview

`latex-cv-editor` is an Overleaf-style web IDE focused on resumes and academic CVs. It pairs a zero-account local browser workspace with a hardened, ephemeral server-side compilation sandbox:

- **Zero Server Persistence:** Projects, `.tex` sources, and binary assets stay in your browser's IndexedDB.
- **Stateless Compilation:** Submitted files are compiled inside an ephemeral RAM-backed `tmpfs` directory (`noexec,nosuid,nodev`) in a network-isolated container and deleted immediately after completion or timeout.
- **Self-Hostable:** Runs cleanly behind a reverse proxy with Docker Compose using distroless Go and a pinned TeX Live 2025 worker image.

## Features

### Editor & Local-First Storage
- **CodeMirror 6 LaTeX Workspace:** Syntax highlighting, line wrapping, dark theme, and `Ctrl+S` / `Cmd+S` save-and-recompile shortcut.
- **Browser-Only IndexedDB Storage:** Create, switch, rename, duplicate, and delete projects locally without sign-in or cloud sync.
- **Resizable Split Panes:** Adjustable file tree, code editor, diagnostics panel, and PDF preview layout.

### Multi-File & Asset Management
- **Nested Project Structure:** Create `.tex`, `.sty`, `.cls`, and `.bib` files and choose the main `.tex` compile entry point.
- **Asset Uploads:** Drag-and-drop or upload `.png`, `.jpg`, and `.pdf` assets with client- and server-side size and magic-byte validation.
- **Import & Export:** Import `.zip` archives or standalone `.tex` files as new projects, and export full projects as `.zip` archives.

### PDF.js Live Preview & Diagnostics
- **Instant PDF Preview:** Renders compiled output in-browser via PDF.js while preserving scroll position and zoom (`Fit` or percentage).
- **Multi-Page Awareness & Download:** Flags multi-page CVs and provides one-click PDF download.
- **TeX Log & Error Diagnostics:** Parses `! ...` and `file:line:` errors with click-to-jump editor navigation, full raw compile logs, and automatic `Retry-After` cooldown feedback on `429`/`503` responses.

### Defense-in-Depth Sandbox
- **Isolated Two-Container Split:** Distroless `api` gateway + unprivileged `worker` communicating over an `internal: true` Docker bridge network with no internet egress.
- **Hardened TeX Live Engine:** Disables shell escape and arbitrary path read/write (`openin_any=p`, `openout_any=p`, `shell_escape=f`, `-no-shell-escape`), capped at 2 passes.
- **Abuse & DoS Controls:** Global compile queue, per-IP concurrency limit (`1` active), rolling per-IP CPU budget, burst/minute/hour rate limiting, and kernel `prlimit` enforcement.

## Bundled CV Templates

All six templates share one style file, [`cvstyle.sty`](templates/shared/cvstyle.sty), and one set of commands. Changing the `design` word in `main.tex` changes the look and keeps the text. The commands and options are in [`templates/README.md`](templates/README.md).

| Template ID | Name | Default Engine | Description |
| :--- | :--- | :--- | :--- |
| [`minimal-ats`](templates/minimal-ats/main.tex) | Simple | `pdflatex` | One page, one column, clear section lines. The recommended first choice. |
| [`turkce-ozgecmis`](templates/turkce-ozgecmis/main.tex) | Türkçe Özgeçmiş | `pdflatex` | Turkish headings and notes, room for a photo. |
| [`first-job`](templates/first-job/main.tex) | First Job | `pdflatex` | For students and new graduates. School and projects come first. |
| [`professional`](templates/professional/main.tex) | Professional | `pdflatex` | For people with several years of work. Dates in their own column. |
| [`sidebar`](templates/sidebar/main.tex) | Two Columns | `pdflatex` | Color, a side column and room for a photo. |
| [`academic-cv`](templates/academic-cv/main.tex) | Academic | `pdflatex` | For researchers and teachers. Publications are numbered. |

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>CodeMirror 6 + PDF.js + IndexedDB"] -->|HTTPS| RP["Reverse Proxy (Caddy / TLS)<br/>sets X-CV-Client-IP"]
    RP -->|"127.0.0.1:8094 -> :8080<br/>edge (172.30.94.0/24)"| API["api container<br/>Distroless Go + Embedded SPA"]
    API -->|"jobs (internal: true, 172.30.95.0/24)<br/>HTTP :8081"| W["worker container<br/>Non-root 10001:10001, RO rootfs,<br/>tmpfs /work, TeX Live 2025"]
```

- The `api` container serves the embedded Vite/TypeScript SPA, enforces rate limits, IP concurrency, CPU budgets, and payload validation, and proxies compile jobs to `worker`.
- Only `api` is attached to the `edge` network (bound to `127.0.0.1:${CV_HOST_PORT:-8094}`); `worker` is reachable solely over the `internal: true` `jobs` network.

## Quick Start

### Option A: Build and Run Locally with Docker Compose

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
4. Verify liveness and compilation readiness:
   ```bash
   curl http://127.0.0.1:8094/livez
   curl http://127.0.0.1:8094/healthz
   ```

### Option B: Pre-Built GHCR Images (Production)

CI publishes multi-stage images to GitHub Container Registry on pushes to `main` after all unit, template, and security checks pass:

- `ghcr.io/enesoglu/latex-cv-editor-api`
- `ghcr.io/enesoglu/latex-cv-editor-worker`

See [`OPERATIONS.md`](OPERATIONS.md) for the production `compose.production.yml` deployment, reverse-proxy trust configuration (`X-CV-Client-IP`), and rollback runbook.

## Security & Sandbox Model

| Layer | Controls |
| :--- | :--- |
| **Container Isolation** | Non-root execution (`nonroot` for `api`, `10001:10001` for `worker`), `read_only: true` rootfs, `cap_drop: ALL`, `no-new-privileges:true`, `pids_limit` (`64` / `128`), memory/CPU caps, `internal: true` `jobs` network |
| **Ephemeral Workspace** | `/work` mounted as `tmpfs` (`rw,noexec,nosuid,nodev,size=256m`) and deleted immediately after each compile job |
| **TeX Live Hardening** | `texmf.cnf` & engine flags enforce `openin_any = p`, `openout_any = p`, `shell_escape = f`, `shell_escape_commands = none`, `-no-shell-escape`, and `MAX_PASSES=2` |
| **Process Limits** | Wall timeout `25s` (+ `5s` kill grace), process-group cleanup, and `prlimit` (`CPU=12s`, `AS=512 MiB`, `FSIZE=50 MiB`, `NPROC=64`) |
| **API Abuse Controls** | Global gate (`2` active, `8` queued, `15s` wait), per-IP concurrency `1` (immediate `429`), rolling CPU budget (`60s` / `10 min`), rate limit (`6/min` burst `3`, `60/hr`), file/magic-byte validation, trusted proxy CIDR checking |
| **HTTP Security Headers** | Strict `Content-Security-Policy` (`object-src 'none'`, `frame-ancestors 'none'`, `worker-src 'self' blob:`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` |

To report a security vulnerability or sandbox bypass privately, please follow [`SECURITY.md`](SECURITY.md).

## TeX Live 2025 Pinning

The `worker` image installs a minimal **TeX Live 2025** distribution via `install-tl` (`scheme-basic` plus CV-required packages with docs and sources stripped), pinned to the frozen TL 2025 historic repository:

- **TeX Live Year:** `2025` (`ARG TL_YEAR=2025`)
- **Primary Repository URL:** `https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final`
- **Fallback Repository URL:** `https://texlive.info/historic/systems/texlive/2025/tlnet-final`

## HTTP Endpoints & Configuration

### Endpoints

| Method & Path | Purpose |
| :--- | :--- |
| `GET /` | Embedded single-page editor application |
| `GET /privacy` | User-facing privacy & data-handling notice |
| `GET /livez` | Process liveness check |
| `GET /healthz` | Cached worker liveness + live `pdflatex` compile check |
| `GET /api/templates` | Returns bundled CV templates from `templates/manifest.json` |
| `POST /api/compile` | Multipart LaTeX compilation (`pdflatex` / `xelatex`) |

### Key Environment Variables

All runtime knobs are documented in [`app.env.example`](app.env.example), [`.env.example`](.env.example), and [`OPERATIONS.md`](OPERATIONS.md):

| Group | Variables & Defaults |
| :--- | :--- |
| **Concurrency & Queue** | `MAX_CONCURRENT_COMPILES=2`, `MAX_COMPILE_QUEUE=8`, `QUEUE_WAIT_TIMEOUT_SEC=15`, `MAX_CONCURRENT_PER_IP=1` |
| **Rate & CPU Budgets** | `RATE_LIMIT_PER_MIN=6`, `RATE_LIMIT_BURST=3`, `RATE_LIMIT_PER_HOUR=60`, `CPU_BUDGET_SEC=60`, `CPU_BUDGET_WINDOW_SEC=600` |
| **Payload Limits** | `MAX_REQUEST_MB=10`, `MAX_ASSET_MB=5`, `MAX_FILES=50`, `MAX_PDF_MB=10`, `MAX_LOG_KB=200` |
| **Proxy IP Trust** | `CLIENT_IP_HEADER=X-CV-Client-IP`, `TRUSTED_PROXY_CIDRS=127.0.0.1/8,::1/128,172.30.94.1/32` |
| **Worker Limits** | `COMPILE_TIMEOUT_SEC=25`, `COMPILE_KILL_GRACE_SEC=5`, `PRLIMIT_CPU_SEC=12`, `PRLIMIT_AS_MB=512`, `PRLIMIT_FSIZE_MB=50`, `PRLIMIT_NPROC=64`, `MAX_PASSES=2` |

## Local Development & Verification

**Prerequisites:** Go 1.26+, Node.js 22+, and Docker (or local `pdflatex`/`xelatex` for worker testing).

```bash
# 1. Build and test frontend assets
cd web
npm ci
npm run build
npm test
cd ..

# 2. Run Go unit tests
go test -race ./...
```

For full-stack verification (template compilation + sandbox & network security checks):

```bash
docker compose up -d --build --wait
bash scripts/verify-templates.sh http://127.0.0.1:8094
bash scripts/verify-security.sh http://127.0.0.1:8094 compose.yml
```

## Privacy

- All CV files and uploaded assets remain in your browser's **IndexedDB**.
- Compilation jobs run in ephemeral `/work` `tmpfs` directories that are removed immediately upon completion or timeout.
- Structured JSON server logs omit `.tex` source contents, user asset filenames, and raw client IP addresses (IPs are salted and hashed per process).
- Visit `/privacy` on any running instance for the user-facing privacy notice.

## Contributing & License

Contributions, bug reports, and new CV templates are welcome! Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) before opening a pull request.

Licensed under the [MIT License](LICENSE).
