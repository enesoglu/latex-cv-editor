# Changelog

All notable changes to **LaTeX CV Editor** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Six CV Templates:** Simple (`minimal-ats`), Türkçe Özgeçmiş, First Job, Professional, Two Columns and Academic. They share one style file, `cvstyle.sty`, and one set of commands, so changing the `design` word changes the look and keeps the text. All use `pdflatex` by default and also compile with `xelatex`.

### Removed
- The `moderncv-classic` and `unicode-xelatex` templates. Saved projects made from them still compile, because their TeX packages stay in the worker image.

## [1.0.0] - 2026-12-16

### Added
- **Local-First Browser Workspace:** CodeMirror 6 LaTeX editor with syntax highlighting, `Ctrl+S`/`Cmd+S` save-and-compile, resizable split panes, and browser-only IndexedDB project storage (no accounts or server-side database).
- **Bundled CV Templates:** Four ready-to-edit templates in `templates/manifest.json` — `minimal-ats` (`pdflatex`), `moderncv-classic` (`pdflatex`), `academic-cv` (`pdflatex`), and `unicode-xelatex` (`xelatex` with `fontspec` and Source Sans 3).
- **Multi-File & Archive Support:** Nested `.tex`/`.sty`/`.cls`/`.bib` project files, `.png`/`.jpg`/`.pdf` drag-and-drop asset uploads, `.zip`/`.tex` import, and full project `.zip` export.
- **PDF.js Live Preview & Diagnostics:** Preserves scroll position and zoom across recompiles, flags multi-page CVs, offers one-click PDF download, parses TeX `! ...` and `file:line:` errors for click-to-jump navigation, and honors `Retry-After` cooldowns on `429` and `503` responses.
- **Two-Container Go + TeX Live 2025 Architecture:** Distroless Go `api` gateway serving the embedded Vite/TypeScript SPA alongside a pinned, isolated TeX Live 2025 `worker` (`pdfLaTeX` & `XeLaTeX`), plus GHCR container publishing (`ghcr.io/enesoglu/latex-cv-editor-api` and `worker`).
- **Public Repository Documentation & Automation:** Added `README.md` with architecture diagram and live screenshot, `OPERATIONS.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub Issue/PR templates, and weekly Dependabot updates.

### Security
- **Container & Network Isolation:** `worker` runs on an `internal: true` Docker bridge network (`jobs`) with no internet egress, non-root execution (`nonroot` / `10001:10001`), read-only root filesystems, `cap_drop: ALL`, `no-new-privileges:true`, `pids_limit`, memory/CPU caps, and ephemeral `tmpfs` `/work` workspaces cleaned up after every job.
- **TeX Engine & Process Hardening:** Enforces `openin_any=p`, `openout_any=p`, `shell_escape=f`, `-no-shell-escape`, max 2 passes, `25s` wall timeout, process-group cleanup, and `prlimit` caps (`CPU=12s`, `AS=512 MiB`, `FSIZE=50 MiB`, `NPROC=64`).
- **API Abuse Controls & Privacy:** Global compile gate (`2` active / `8` queued), per-IP concurrency `1`, rolling per-IP CPU budget (`60s` / `10 min`), burst/minute/hour rate limits, magic-byte file validation, pinned edge subnet proxy trust (`X-CV-Client-IP`), strict CSP and HTTP security headers, and salted IP hashing with zero `.tex` or filename logging.
