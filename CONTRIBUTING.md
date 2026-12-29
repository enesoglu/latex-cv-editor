# Contributing to LaTeX CV Editor

Thank you for your interest in contributing to **LaTeX CV Editor**! Whether you are fixing a bug, hardening the sandbox, improving the UI, or adding a new CV template, your help is welcome.

## Ways to Contribute

- **Report bugs** using the [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.yml).
- **Propose features or new CV templates** using the [Feature Request template](.github/ISSUE_TEMPLATE/feature_request.yml).
- **Submit pull requests** for bug fixes, documentation, tests, UI polish, or new templates.
- **Report security issues privately** via [GitHub Security Advisories](https://github.com/enesoglu/latex-cv-editor/security/advisories/new) (see [`SECURITY.md`](SECURITY.md)).

## Development Setup

### Prerequisites

- **Go:** 1.26 or newer
- **Node.js:** 22 or newer (with `npm`)
- **Docker & Docker Compose:** Required for full-stack compilation and sandbox verification

### Build & Unit Tests

```bash
# 1. Install frontend dependencies, type-check, build, and run JS tests
cd web
npm ci
npm run build
npm test
cd ..

# 2. Run Go unit tests with race detector
go test -race ./...
```

### Full-Stack & Security Verification

Before submitting changes that affect templates, the `worker`, `api` limits, headers, or `Dockerfile`:

```bash
cp .env.example .env
cp app.env.example app.env
docker compose up -d --build --wait
bash scripts/verify-templates.sh http://127.0.0.1:8094
bash scripts/verify-security.sh http://127.0.0.1:8094 compose.yml
docker compose down -v
```

## Adding a New CV Template

The shared commands, designs and options are described in [`templates/README.md`](templates/README.md). Read it first.

1. Create a new directory under `templates/<template-id>/` with a `main.tex` file that loads the shared `cvstyle` package.
2. Use only packages installed in [`Dockerfile`](Dockerfile) (or propose the additional `tlmgr` package in your PR so CI can verify it).
3. Register the template in [`templates/manifest.json`](templates/manifest.json) with its `id`, `name`, `description`, `defaultEngine` (`pdflatex` or `xelatex`), `mainFile`, and `files` list. The list holds `main.tex` and `cvstyle.sty` (from `shared/cvstyle.sty`).
4. Use realistic placeholder contact details (e.g., `example.com`) and verify it compiles cleanly via `bash scripts/verify-templates.sh http://127.0.0.1:8094`.

## Pull Request Guidelines

- Keep PRs focused and scoped to a single fix or feature.
- Add or update unit tests for Go (`*_test.go`) or frontend (`web/test/*.test.mjs`) logic changes.
- Preserve existing sandbox hardening (`read_only`, `cap_drop: ALL`, `no-shell-escape`, `internal: true`, CSP headers) and privacy guarantees (no logging of `.tex` sources, asset names, or raw client IPs).
- Fill out the [Pull Request Template](.github/PULL_REQUEST_TEMPLATE.md) when opening your PR.
