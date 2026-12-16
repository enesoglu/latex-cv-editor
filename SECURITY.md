# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch and published via the `:latest` and commit-SHA container images on GitHub Container Registry (`ghcr.io/enesoglu/latex-cv-editor-api` and `ghcr.io/enesoglu/latex-cv-editor-worker`).

| Version / Branch | Supported |
| :--- | :--- |
| `main` (latest images) | :white_check_mark: |
| Older commits / tags | :x: |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities, sandbox escapes, or denial-of-service bypasses.**

Instead, report vulnerabilities privately through GitHub Security Advisories:

- **Private Advisory Form:** [Report a vulnerability on GitHub](https://github.com/enesoglu/latex-cv-editor/security/advisories/new)

When reporting, please include:
1. A clear description of the issue and its potential impact.
2. Minimal reproduction steps, `.tex` payload, or HTTP request demonstrating the issue (against a local Docker Compose setup if possible—please avoid disrupting the live public instance).
3. Any relevant logs or configuration assumptions.

## Scope & Security Boundaries

We especially welcome reports involving:
- **TeX / Container Sandbox Escapes:** Reading host or container files outside the job workspace, writing outside `/work`, or bypassing `openin_any=p`, `openout_any=p`, or `-no-shell-escape`.
- **Network Isolation Bypasses:** Reaching external hosts or metadata services from the `worker` container (`internal: true` `jobs` network).
- **Resource & DoS Bypasses:** Bypassing `prlimit` caps, job wall timeouts, per-IP concurrency limits, CPU budgets, or rate limiting (including `CLIENT_IP_HEADER` spoofing).
- **Web & Browser Security:** Cross-site scripting (XSS), Content Security Policy (CSP) bypasses, or PDF.js / zip-import parsing vulnerabilities.

## Response Targets

- **Initial acknowledgment:** Within 72 hours.
- **Triage & assessment:** Within 7 days.
- **Fix & coordinated disclosure:** As soon as a verified patch is built and tested in CI.
