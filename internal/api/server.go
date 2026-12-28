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
	"math"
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

const contentSecurityPolicy = "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

const privacyPage = "/privacy.html"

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
	ipConc     *IPConcurrencyLimiter
	cpuBudget  *CPUBudgetLimiter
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
		cfg:       cfg,
		logger:    logger,
		ipHasher:  logging.NewIPHasher(),
		ipConc:    NewIPConcurrencyLimiter(cfg.MaxConcurrentPerIP),
		cpuBudget: NewCPUBudgetLimiter(cfg.CPUBudget, cfg.CPUBudgetWindow),
		limiter:   NewRateLimiter(cfg.RateLimitPerMin, cfg.RateLimitBurst, cfg.RateLimitPerHour),
		gate:      NewCompileGate(cfg.MaxConcurrent, cfg.MaxQueue, cfg.QueueWaitTimeout),
		httpClient: &http.Client{
			Timeout: 38 * time.Second,
		},
		mux:       http.NewServeMux(),
		now:       time.Now,
		templates: tpls,
	}
	s.routes()
	return s, nil
}

// Handler returns the HTTP handler wrapped with security headers.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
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

	// 1. Per-IP concurrency = 1 (reject immediately with 429, do not queue)
	releaseIP, concOK := s.ipConc.TryAcquire(clientIP)
	if !concOK {
		w.Header().Set("Retry-After", "5")
		if s.logger != nil {
			s.logger.Warn("compile_ip_concurrent_limit", "ip_hash", ipHash)
		}
		writeJSONError(w, http.StatusTooManyRequests, "a compile is already in progress for your IP; please wait before retrying")
		return
	}
	defer releaseIP()

	// 2. Per-IP rolling CPU budget (e.g. 60 CPU-seconds per 10 min)
	if budgetOK, budgetRetry := s.cpuBudget.Allow(clientIP); !budgetOK {
		secs := ceilSeconds(budgetRetry)
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		if s.logger != nil {
			s.logger.Warn("compile_cpu_budget_exceeded", "ip_hash", ipHash, "retry_after_sec", secs)
		}
		writeJSONError(w, http.StatusTooManyRequests, fmt.Sprintf("CPU budget exceeded; retry in %ds", secs))
		return
	}

	// 3. Per-IP request rate limit (6/min burst 3, 60/hour)
	allowed, retryAfter := s.limiter.Allow(clientIP)
	if !allowed {
		secs := ceilSeconds(retryAfter)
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

	workerCtx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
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
		elapsed := time.Since(start)
		s.cpuBudget.Record(clientIP, elapsed)
		if s.logger != nil {
			s.logger.Error("worker_request_failed", "job_id", jobID, "ip_hash", ipHash, "engine", req.Engine, "duration_ms", elapsed.Milliseconds(), "error", err.Error())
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

	cpuCharged := time.Duration(compileRes.CPUMs) * time.Millisecond
	if cpuCharged <= 0 && compileRes.DurationMs > 0 {
		cpuCharged = time.Duration(compileRes.DurationMs) * time.Millisecond
	}
	s.cpuBudget.Record(clientIP, cpuCharged)

	if s.logger != nil {
		if compileRes.RlimitType != "" {
			s.logger.Warn("compile_rlimit_kill",
				"job_id", jobID,
				"ip_hash", ipHash,
				"engine", compileRes.Engine,
				"exit_reason", compileRes.ExitReason,
				"rlimit_type", compileRes.RlimitType,
				"duration_ms", compileRes.DurationMs,
				"cpu_ms", compileRes.CPUMs,
				"peak_rss_kb", compileRes.PeakRSSKB,
			)
		}
		s.logger.Info("compile_completed",
			"job_id", jobID,
			"ip_hash", ipHash,
			"engine", compileRes.Engine,
			"ok", compileRes.OK,
			"exit_reason", compileRes.ExitReason,
			"rlimit_type", compileRes.RlimitType,
			"duration_ms", compileRes.DurationMs,
			"cpu_ms", compileRes.CPUMs,
			"pages", compileRes.Pages,
			"passes", compileRes.Passes,
			"peak_rss_kb", compileRes.PeakRSSKB,
			"pdf_bytes", compileRes.PDFBytes,
			"file_count", len(req.Files),
		)
	}

	writeJSON(w, http.StatusOK, compileRes)
}

func ceilSeconds(d time.Duration) int {
	secs := int(math.Ceil(d.Seconds()))
	if secs < 1 {
		return 1
	}
	return secs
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
	if r.URL.Path != "/" && r.URL.Path != privacyPage {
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
	if r.URL.Path == "/" || r.URL.Path == "/index.html" || r.URL.Path == privacyPage {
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
