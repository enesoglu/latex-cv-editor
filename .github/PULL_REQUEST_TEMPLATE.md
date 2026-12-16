## Summary

<!-- Describe what this PR changes and why. -->

## Type of Change

- [ ] Bug fix
- [ ] New feature / UI improvement
- [ ] New or updated CV template
- [ ] Security / sandbox hardening
- [ ] Documentation / CI / operations

## Testing & Verification

- [ ] `cd web && npm run build && npm test`
- [ ] `go test -race ./...`
- [ ] `bash scripts/verify-templates.sh http://127.0.0.1:8094` (required if touching `templates/`, `Dockerfile`, or `internal/worker/`)
- [ ] `bash scripts/verify-security.sh http://127.0.0.1:8094 compose.yml` (required if touching `Dockerfile`, `compose*.yml`, `internal/api/`, or `internal/worker/`)

## Security & Privacy Notes

<!-- Confirm that no secrets, personal CV data, or weakening of sandbox/CSP/logging redaction rules were introduced. -->
