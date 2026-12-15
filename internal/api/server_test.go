package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/logging"
	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

func testConfig(workerURL string) Config {
	return Config{
		ListenAddr:        ":8080",
		WorkerURL:         workerURL,
		ClientIPHeader:    "X-CV-Client-IP",
		TrustedProxyCIDRs: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/8"), netip.MustParsePrefix("172.16.0.0/12")},
		MaxConcurrent:     2,
		MaxQueue:          8,
		QueueWaitTimeout:  200 * time.Millisecond,
		RateLimitPerMin:   6,
		RateLimitBurst:    3,
		RateLimitPerHour:  60,
		HealthzCacheTTL:   60 * time.Second,
		MaxRequestBytes:   protocol.DefaultMaxRequestBytes,
		MaxAssetBytes:     protocol.DefaultMaxAssetBytes,
		MaxFiles:          protocol.DefaultMaxFiles,
		MaxPDFBytes:       protocol.DefaultMaxPDFBytes,
		LogLevel:          "info",
	}
}

func TestLivezAndCachedHealthz(t *testing.T) {
	var compileCalls atomic.Int32
	workerMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/livez":
			writeJSON(w, http.StatusOK, protocol.HealthResponse{Status: "ok", Checks: map[string]string{"process": "ok"}})
		case "/compile":
			compileCalls.Add(1)
			writeJSON(w, http.StatusOK, protocol.CompileResponse{
				OK:         true,
				Engine:     "pdflatex",
				Pages:      1,
				ExitReason: "ok",
				PDFBase64:  base64.StdEncoding.EncodeToString([]byte("%PDF-1.4\n")),
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer workerMock.Close()

	srv, err := NewServer(testConfig(workerMock.URL), nil)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	// /livez
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/livez", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/livez status = %d", rec.Code)
	}

	// /healthz twice within TTL -> worker /compile called once
	for i := 0; i < 3; i++ {
		hRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
		if hRec.Code != http.StatusOK {
			t.Fatalf("/healthz #%d status = %d, body = %s", i, hRec.Code, hRec.Body.String())
		}
	}
	if got := compileCalls.Load(); got != 1 {
		t.Fatalf("expected cached healthz to call worker compile once, got %d", got)
	}
}

func TestClientIPTrust(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("127.0.0.1/8"), netip.MustParsePrefix("172.16.0.0/12")}

	// Untrusted peer spoofing X-CV-Client-IP -> ignored
	req1 := httptest.NewRequest(http.MethodPost, "/api/compile", nil)
	req1.RemoteAddr = "198.51.100.44:51234"
	req1.Header.Set("X-CV-Client-IP", "203.0.113.9")
	if got := ResolveClientIP(req1, "X-CV-Client-IP", trusted); got != "198.51.100.44" {
		t.Fatalf("untrusted peer spoof accepted: got %q", got)
	}

	// Loopback proxy setting X-CV-Client-IP -> accepted
	req2 := httptest.NewRequest(http.MethodPost, "/api/compile", nil)
	req2.RemoteAddr = "127.0.0.1:41000"
	req2.Header.Set("X-CV-Client-IP", "203.0.113.9")
	if got := ResolveClientIP(req2, "X-CV-Client-IP", trusted); got != "203.0.113.9" {
		t.Fatalf("trusted loopback proxy rejected: got %q", got)
	}

	// Docker bridge gateway proxy setting X-CV-Client-IP -> accepted
	req3 := httptest.NewRequest(http.MethodPost, "/api/compile", nil)
	req3.RemoteAddr = "172.18.0.1:41000"
	req3.Header.Set("X-CV-Client-IP", "203.0.113.77")
	if got := ResolveClientIP(req3, "X-CV-Client-IP", trusted); got != "203.0.113.77" {
		t.Fatalf("trusted docker bridge proxy rejected: got %q", got)
	}
}

func TestRateLimiterBurstAndHourLimits(t *testing.T) {
	now := time.Unix(1700000000, 0)
	rl := NewRateLimiter(6, 3, 60)
	rl.now = func() time.Time { return now }

	for i := 0; i < 3; i++ {
		ok, _ := rl.Allow("203.0.113.5")
		if !ok {
			t.Fatalf("burst request #%d unexpectedly denied", i+1)
		}
	}
	ok, retry := rl.Allow("203.0.113.5")
	if ok || retry <= 0 {
		t.Fatalf("4th burst request should be denied with retry > 0, got ok=%v retry=%v", ok, retry)
	}

	// Advance 10s -> 1 token refilled
	now = now.Add(10 * time.Second)
	ok, _ = rl.Allow("203.0.113.5")
	if !ok {
		t.Fatal("expected 1 refilled token after 10s")
	}

	// Separate client IP is unaffected
	ok, _ = rl.Allow("203.0.113.99")
	if !ok {
		t.Fatal("distinct IP should not share bucket")
	}
}

func TestCompileGateQueueAndTimeout(t *testing.T) {
	gate := NewCompileGate(1, 1, 80*time.Millisecond)
	rel1, err := gate.Acquire(t.Context())
	if err != nil {
		t.Fatalf("slot 1 acquire failed: %v", err)
	}
	defer rel1()

	var wg sync.WaitGroup
	wg.Add(1)
	var err2 error
	go func() {
		defer wg.Done()
		_, err2 = gate.Acquire(t.Context())
	}()

	time.Sleep(15 * time.Millisecond)
	// Queue is now full (maxQueue=1) -> immediate ErrQueueFull
	if _, err3 := gate.Acquire(t.Context()); err3 != ErrQueueFull {
		t.Fatalf("expected ErrQueueFull, got %v", err3)
	}

	wg.Wait()
	if err2 != ErrQueueTimeout {
		t.Fatalf("expected ErrQueueTimeout for queued waiter, got %v", err2)
	}
}

func TestCompileLogRedactionAndValidation(t *testing.T) {
	workerMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, protocol.CompileResponse{
			OK:         true,
			JobID:      "job-x",
			Engine:     "pdflatex",
			DurationMs: 120,
			Pages:      1,
			Passes:     1,
			PeakRSSKB:  42000,
			ExitReason: "ok",
			PDFBytes:   128,
			PDFBase64:  base64.StdEncoding.EncodeToString([]byte("%PDF-1.4\n")),
		})
	}))
	defer workerMock.Close()

	var logBuf bytes.Buffer
	logger := logging.NewJSONLogger("info", &logBuf)
	srv, err := NewServer(testConfig(workerMock.URL), logger)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	secretContent := "SECRET_LATEX_BODY_DO_NOT_LOG"
	secretAssetName := "private-asset-name.png"
	clientIP := "203.0.113.88"

	body, ct, err := protocol.EncodeCompileMultipart(protocol.CompileRequest{
		Engine:   "pdflatex",
		MainFile: "main.tex",
		Files: []protocol.ProjectFile{
			{Path: "main.tex", Data: []byte(secretContent)},
			{Path: secretAssetName, Data: []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 1}},
		},
	})
	if err != nil {
		t.Fatalf("encode: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/compile", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:45678"
	req.Header.Set("Content-Type", ct)
	req.Header.Set("X-CV-Client-IP", clientIP)

	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("compile status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var parsed protocol.CompileResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !parsed.OK || parsed.Pages != 1 {
		t.Fatalf("unexpected compile response: %+v", parsed)
	}

	logged := logBuf.String()
	for _, forbidden := range []string{secretContent, secretAssetName, clientIP} {
		if strings.Contains(logged, forbidden) {
			t.Fatalf("log output leaked sensitive string %q: %s", forbidden, logged)
		}
	}
	if !strings.Contains(logged, `"ip_hash"`) || !strings.Contains(logged, `"compile_completed"`) {
		t.Fatalf("expected structured JSON log with ip_hash, got: %s", logged)
	}
}
