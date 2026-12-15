package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/logging"
	"github.com/enesoglu/latex-cv-editor/internal/protocol"
	"github.com/enesoglu/latex-cv-editor/templates"
	webui "github.com/enesoglu/latex-cv-editor/web"
)

func init() {
	_ = mime.AddExtensionType(".mjs", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".js", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".css", "text/css; charset=utf-8")
	_ = mime.AddExtensionType(".wasm", "application/wasm")
}

// Server serves the web UI, templates API, health endpoints, and rate-limited compile proxy.
type Server struct {
	cfg        Config
	logger     *slog.Logger
	ipHasher   *logging.IPHasher
	limiter    *RateLimiter
	gate       *CompileGate
	httpClient *http.Client
	mux        *http.ServeMux
	health     healthCache
	now        func() time.Time
	templates  []templates.Template
}

// NewServer constructs an API Server with all routes and limiters initialized.
func NewServer(cfg Config, logger *slog.Logger) (*Server, error) {
	tpls, err := templates.LoadAll()
	if err != nil {
		return nil, fmt.Errorf("load bundled templates: %w", err)
	}

	s := &Server{
		cfg:      cfg,
		logger:   logger,
		ipHasher: logging.NewIPHasher(),
		limiter:  NewRateLimiter(cfg.RateLimitPerMin, cfg.RateLimitBurst, cfg.RateLimitPerHour),
		gate:     NewCompileGate(cfg.MaxConcurrent, cfg.MaxQueue, cfg.QueueWaitTimeout),
		httpClient: &http.Client{
			Timeout: 45 * time.Second,
		},
		mux:       http.NewServeMux(),
		now:       time.Now,
		templates: tpls,
	}
	s.routes()
	return s, nil
}

// Handler returns the HTTP handler wrapped with baseline security headers.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		s.mux.ServeHTTP(w, r)
	})
}

func (s *Server) routes() {
	s.mux.HandleFunc("/livez", s.handleLivez)
	s.mux.HandleFunc("/healthz", s.handleHealthz)
	s.mux.HandleFunc("/privacy", s.handlePrivacy)
	s.mux.HandleFunc("/api/templates", s.handleTemplates)
	s.mux.HandleFunc("/api/compile", s.handleCompile)
	s.mux.HandleFunc("/", s.handleUI)
}

func (s *Server) handleTemplates(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed; use GET")
		return
	}
	writeJSON(w, http.StatusOK, s.templates)
}

func (s *Server) handleCompile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed; use POST")
		return
	}

	clientIP := ResolveClientIP(r, s.cfg.ClientIPHeader, s.cfg.TrustedProxyCIDRs)
	ipHash := s.ipHasher.Hash(clientIP)

	allowed, retryAfter := s.limiter.Allow(clientIP)
	if !allowed {
		secs := int(retryAfter.Seconds())
		if secs < 1 {
			secs = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		if s.logger != nil {
			s.logger.Warn("compile_rate_limited", "ip_hash", ipHash, "retry_after_sec", secs)
		}
		writeJSONError(w, http.StatusTooManyRequests, fmt.Sprintf("rate limit exceeded; retry in %ds", secs))
		return
	}

	req, err := protocol.ParseCompileMultipart(r, protocol.Limits{
		MaxRequestBytes: s.cfg.MaxRequestBytes,
		MaxAssetBytes:   s.cfg.MaxAssetBytes,
		MaxFiles:        s.cfg.MaxFiles,
	})
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, protocol.ErrPayloadTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		if s.logger != nil {
			s.logger.Warn("compile_rejected", "ip_hash", ipHash, "status", status)
		}
		writeJSONError(w, status, err.Error())
		return
	}

	jobID := newJobID()
	req.JobID = jobID

	release, err := s.gate.Acquire(r.Context())
	if err != nil {
		if errors.Is(err, ErrQueueFull) || errors.Is(err, ErrQueueTimeout) {
			w.Header().Set("Retry-After", "5")
			if s.logger != nil {
				s.logger.Warn("compile_busy", "job_id", jobID, "ip_hash", ipHash, "reason", err.Error())
			}
			writeJSONError(w, http.StatusServiceUnavailable, "server is busy, please retry shortly")
			return
		}
		writeJSONError(w, http.StatusRequestTimeout, "request canceled")
		return
	}
	defer release()

	body, ct, err := protocol.EncodeCompileMultipart(req)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "failed to encode compile payload")
		return
	}

	workerCtx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	workerReq, err := http.NewRequestWithContext(workerCtx, http.MethodPost, s.cfg.WorkerURL+"/compile", bytes.NewReader(body))
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "failed to build worker request")
		return
	}
	workerReq.Header.Set("Content-Type", ct)

	start := time.Now()
	workerResp, err := s.httpClient.Do(workerReq)
	if err != nil {
		if s.logger != nil {
			s.logger.Error("worker_request_failed", "job_id", jobID, "ip_hash", ipHash, "engine", req.Engine, "duration_ms", time.Since(start).Milliseconds(), "error", err.Error())
		}
		writeJSONError(w, http.StatusBadGateway, "compiler worker unavailable")
		return
	}
	defer workerResp.Body.Close()

	maxWorkerResp := s.cfg.MaxPDFBytes*2 + (2 << 20)
	respBytes, err := io.ReadAll(io.LimitReader(workerResp.Body, maxWorkerResp))
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "failed to read compiler response")
		return
	}

	if workerResp.StatusCode != http.StatusOK {
		if s.logger != nil {
			s.logger.Warn("worker_rejected", "job_id", jobID, "ip_hash", ipHash, "status", workerResp.StatusCode)
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(workerResp.StatusCode)
		_, _ = w.Write(respBytes)
		return
	}

	var compileRes protocol.CompileResponse
	if err := json.Unmarshal(respBytes, &compileRes); err != nil {
		writeJSONError(w, http.StatusBadGateway, "invalid response from compiler worker")
		return
	}

	if s.logger != nil {
		s.logger.Info("compile_completed",
			"job_id", jobID,
			"ip_hash", ipHash,
			"engine", compileRes.Engine,
			"ok", compileRes.OK,
			"exit_reason", compileRes.ExitReason,
			"duration_ms", compileRes.DurationMs,
			"pages", compileRes.Pages,
			"passes", compileRes.Passes,
			"peak_rss_kb", compileRes.PeakRSSKB,
			"pdf_bytes", compileRes.PDFBytes,
			"file_count", len(req.Files),
		)
	}

	writeJSON(w, http.StatusOK, compileRes)
}

func (s *Server) handleUI(w http.ResponseWriter, r *http.Request) {
	if embedded, ok := webui.DistFS(); ok {
		serveStaticFS(embedded, w, r)
		return
	}
	if distDir := findWebDistDir(); distDir != "" {
		serveStaticFS(os.DirFS(distDir), w, r)
		return
	}
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LaTeX CV Editor</title></head><body><h1>LaTeX CV Editor</h1><p>Frontend assets are not built yet. Run <code>npm run build</code> in <code>web/</code>.</p></body></html>`))
}

func findWebDistDir() string {
	var candidates []string
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates, filepath.Join(wd, "web", "dist"))
	}
	if exePath, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exePath), "web", "dist"))
	}
	for _, dir := range candidates {
		if st, err := os.Stat(filepath.Join(dir, "index.html")); err == nil && !st.IsDir() {
			return dir
		}
	}
	return ""
}

func serveStaticFS(fsys fs.FS, w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/" || r.URL.Path == "/index.html" {
		w.Header().Set("Cache-Control", "no-cache")
	}
	if strings.HasSuffix(strings.ToLower(r.URL.Path), ".mjs") {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	}
	http.FileServer(http.FS(fsys)).ServeHTTP(w, r)
}

func newJobID() string {
	var raw [6]byte
	_, _ = rand.Read(raw[:])
	return hex.EncodeToString(raw[:])
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
