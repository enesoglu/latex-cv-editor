package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

const healthProbeTex = `\documentclass{article}\begin{document}ok\end{document}`

// Version is the commit SHA of a published image, set with -ldflags at build time.
var Version string

type healthCache struct {
	mu        sync.Mutex
	expiresAt time.Time
	code      int
	resp      protocol.HealthResponse
}

func (s *Server) handleLivez(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, protocol.HealthResponse{
		Status: "ok",
		Checks: map[string]string{"process": "ok"},
	})
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	now := s.now()
	s.health.mu.Lock()
	defer s.health.mu.Unlock()

	if now.Before(s.health.expiresAt) && s.health.code != 0 {
		writeJSON(w, s.health.code, s.health.resp)
		return
	}

	code, resp := s.probeWorkerHealth(r.Context())
	resp.Version = Version
	s.health.code = code
	s.health.resp = resp
	s.health.expiresAt = now.Add(s.cfg.HealthzCacheTTL)

	writeJSON(w, code, resp)
}

func (s *Server) probeWorkerHealth(parentCtx context.Context) (int, protocol.HealthResponse) {
	ctx, cancel := context.WithTimeout(parentCtx, 15*time.Second)
	defer cancel()

	checks := map[string]string{
		"worker":  "fail",
		"compile": "fail",
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.WorkerURL+"/livez", nil)
	if err != nil {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}
	checks["worker"] = "ok"

	body, ct, err := protocol.EncodeCompileMultipart(protocol.CompileRequest{
		JobID:    "healthz",
		Engine:   "pdflatex",
		MainFile: "healthz.tex",
		Files: []protocol.ProjectFile{
			{Path: "healthz.tex", Data: []byte(healthProbeTex)},
		},
	})
	if err != nil {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}

	cReq, err := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.WorkerURL+"/compile", bytes.NewReader(body))
	if err != nil {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}
	cReq.Header.Set("Content-Type", ct)

	cResp, err := s.httpClient.Do(cReq)
	if err != nil {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}
	defer cResp.Body.Close()

	if cResp.StatusCode != http.StatusOK {
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}

	var compileRes protocol.CompileResponse
	if err := json.NewDecoder(io.LimitReader(cResp.Body, 4<<20)).Decode(&compileRes); err != nil {
		checks["compile"] = fmt.Sprintf("fail: %v", err)
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}
	if !compileRes.OK {
		checks["compile"] = "fail: " + compileRes.ExitReason
		return http.StatusServiceUnavailable, protocol.HealthResponse{Status: "fail", Checks: checks}
	}

	checks["compile"] = "ok"
	return http.StatusOK, protocol.HealthResponse{
		Status: "ok",
		Checks: checks,
	}
}
