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
		ListenAddr:         ":8080",
		WorkerURL:          workerURL,
		ClientIPHeader:     "X-CV-Client-IP",
		TrustedProxyCIDRs:  []netip.Prefix{netip.MustParsePrefix("127.0.0.1/8"), netip.MustParsePrefix("172.30.94.1/32")},
		MaxConcurrent:      2,
		MaxQueue:           8,
		QueueWaitTimeout:   200 * time.Millisecond,
		MaxConcurrentPerIP: 1,
		RateLimitPerMin:    6,
		RateLimitBurst:     3,
		RateLimitPerHour:   60,
		CPUBudget:          60 * time.Second,
		CPUBudgetWindow:    10 * time.Minute,
		HealthzCacheTTL:    60 * time.Second,
		MaxRequestBytes:    protocol.DefaultMaxRequestBytes,
		MaxAssetBytes:      protocol.DefaultMaxAssetBytes,
		MaxFiles:           protocol.DefaultMaxFiles,
		MaxPDFBytes:        protocol.DefaultMaxPDFBytes,
		LogLevel:           "info",
	}
}

func makeCompileHTTPRequest(remoteAddr, clientIPHeader string) *http.Request {
	body, ct, err := protocol.EncodeCompileMultipart(protocol.CompileRequest{
		Engine:   "pdflatex",
		MainFile: "main.tex",
		Files: []protocol.ProjectFile{
			{Path: "main.tex", Data: []byte(`\documentclass{article}\begin{document}ok\end{document}`)},
		},
	})
	if err != nil {
		panic(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/compile", bytes.NewReader(body))
	req.RemoteAddr = remoteAddr
	req.Header.Set("Content-Type", ct)
	if clientIPHeader != "" {
		req.Header.Set("X-CV-Client-IP", clientIPHeader)
	}
	return req
}

func TestLivezAndCachedHealthzAndSecurityHeaders(t *testing.T) {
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

	Version = "test-version"
	defer func() { Version = "" }()

	srv, err := NewServer(testConfig(workerMock.URL), nil)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	for _, path := range []string{"/livez", "/privacy", "/"} {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d", path, rec.Code)
		}
		csp := rec.Header().Get("Content-Security-Policy")
		if !strings.Contains(csp, "worker-src 'self' blob:") || !strings.Contains(csp, "frame-ancestors 'none'") {
			t.Fatalf("%s missing expected CSP directives: %q", path, csp)
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("%s missing nosniff", path)
		}
		if rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("%s missing Referrer-Policy", path)
		}
		if rec.Header().Get("X-Frame-Options") != "DENY" {
			t.Fatalf("%s missing X-Frame-Options", path)
		}
	}

	for i := 0; i < 3; i++ {
		hRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
		if hRec.Code != http.StatusOK {
			t.Fatalf("/healthz #%d status = %d, body = %s", i, hRec.Code, hRec.Body.String())
		}
		if !strings.Contains(hRec.Body.String(), `"version":"test-version"`) {
			t.Fatalf("/healthz #%d does not report the version: %s", i, hRec.Body.String())
		}
	}
	if got := compileCalls.Load(); got != 1 {
		t.Fatalf("expected cached healthz to call worker compile once, got %d", got)
	}
}

func TestClientIPTrustRejectsJobsSubnet(t *testing.T) {
	trusted := []netip.Prefix{
		netip.MustParsePrefix("127.0.0.1/8"),
		netip.MustParsePrefix("172.30.94.1/32"),
	}

	// Forged X-CV-Client-IP from worker container on jobs subnet (172.30.95.2) -> ignored
	reqJobs := httptest.NewRequest(http.MethodPost, "/api/compile", nil)
	reqJobs.RemoteAddr = "172.30.95.2:51234"
	reqJobs.Header.Set("X-CV-Client-IP", "203.0.113.9")
	if got := ResolveClientIP(reqJobs, "X-CV-Client-IP", trusted); got != "172.30.95.2" {
		t.Fatalf("jobs peer spoof accepted: got %q", got)
	}

	// Non-gateway address on edge subnet (172.30.94.50) -> ignored
	reqEdgeNonGW := httptest.NewRequest(http.MethodPost, "/api/compile", nil)
	reqEdgeNonGW.RemoteAddr = "172.30.94.50:51234"
	reqEdgeNonGW.Header.Set("X-CV-Client-IP", "203.0.113.9")
	if got := ResolveClientIP(reqEdgeNonGW, "X-CV-Client-IP", trusted); got != "172.30.94.50" {
		t.Fatalf("non-gateway edge spoof accepted: got %q", got)
	}

	// Pinned edge gateway (172.30.94.1) -> trusted
	reqGW := httptest.NewRequest(http.MethodPost, "/api/compile", nil)
	reqGW.RemoteAddr = "172.30.94.1:41000"
	reqGW.Header.Set("X-CV-Client-IP", "203.0.113.77")
	if got := ResolveClientIP(reqGW, "X-CV-Client-IP", trusted); got != "203.0.113.77" {
		t.Fatalf("pinned edge gateway rejected: got %q", got)
	}
}

func TestForgedHeaderFromJobsPeerRateLimitedAsOwnIP(t *testing.T) {
	workerMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, protocol.CompileResponse{
			OK:         true,
			Engine:     "pdflatex",
			DurationMs: 20,
			CPUMs:      20,
			Pages:      1,
			ExitReason: "ok",
			PDFBase64:  base64.StdEncoding.EncodeToString([]byte("%PDF-1.4\n")),
		})
	}))
	defer workerMock.Close()

	srv, err := NewServer(testConfig(workerMock.URL), nil)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	for i := 1; i <= 4; i++ {
		forged := "198.51.100." + string(rune('0'+i))
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, makeCompileHTTPRequest("172.30.95.2:41000", forged))
		if i <= 3 && rec.Code != http.StatusOK {
			t.Fatalf("request %d from jobs peer expected 200, got %d", i, rec.Code)
		}
		if i == 4 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("4th request from jobs peer with forged header should hit 429, got %d", rec.Code)
		}
	}
}

func TestPerIPConcurrencyOneDoesNotStarveOtherIPs(t *testing.T) {
	ip1Entered := make(chan struct{})
	releaseIP1 := make(chan struct{})
	var ip1Active atomic.Int32

	workerMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Distinguish via manifest or just block first call while letting concurrent second call pass
		n := ip1Active.Add(1)
		if n == 1 {
			close(ip1Entered)
			<-releaseIP1
			writeJSON(w, http.StatusOK, protocol.CompileResponse{
				OK:         false,
				Engine:     "pdflatex",
				DurationMs: 12000,
				CPUMs:      12000,
				ExitReason: "cpu_limit",
				RlimitType: "cpu",
			})
			return
		}
		writeJSON(w, http.StatusOK, protocol.CompileResponse{
			OK:         true,
			Engine:     "pdflatex",
			DurationMs: 50,
			CPUMs:      40,
			Pages:      1,
			ExitReason: "ok",
			PDFBase64:  base64.StdEncoding.EncodeToString([]byte("%PDF-1.4\n")),
		})
	}))
	defer workerMock.Close()

	srv, err := NewServer(testConfig(workerMock.URL), nil)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	var wg sync.WaitGroup
	codesIP1 := make([]int, 3)

	// Start 1st slow request for IP1
	wg.Add(1)
	go func() {
		defer wg.Done()
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, makeCompileHTTPRequest("172.30.94.1:50001", "203.0.113.10"))
		codesIP1[0] = rec.Code
	}()

	<-ip1Entered

	// Fire 2nd and 3rd concurrent requests from SAME IP1 -> both must immediately get 429
	for idx := 1; idx <= 2; idx++ {
		wg.Add(1)
		go func(slot int) {
			defer wg.Done()
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, makeCompileHTTPRequest("172.30.94.1:50002", "203.0.113.10"))
			codesIP1[slot] = rec.Code
		}(idx)
	}

	// Meanwhile a SECOND IP (203.0.113.20) fires a compile and must still get the 2nd global slot!
	recIP2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recIP2, makeCompileHTTPRequest("172.30.94.1:50003", "203.0.113.20"))
	if recIP2.Code != http.StatusOK {
		close(releaseIP1)
		wg.Wait()
		t.Fatalf("second IP was starved while IP1 held slot: got status %d (%s)", recIP2.Code, recIP2.Body.String())
	}

	close(releaseIP1)
	wg.Wait()

	if codesIP1[0] != http.StatusOK || codesIP1[1] != http.StatusTooManyRequests || codesIP1[2] != http.StatusTooManyRequests {
		t.Fatalf("expected IP1 concurrent codes [200, 429, 429], got %v", codesIP1)
	}
}

func TestCPUBudgetLimiterRollingWindow(t *testing.T) {
	now := time.Unix(1700000000, 0)
	cb := NewCPUBudgetLimiter(60*time.Second, 10*time.Minute)
	cb.now = func() time.Time { return now }

	for i := 0; i < 5; i++ {
		ok, _ := cb.Allow("203.0.113.5")
		if !ok {
			t.Fatalf("unexpected deny before budget reached at step %d", i)
		}
		cb.Record("203.0.113.5", 12*time.Second)
		now = now.Add(5 * time.Second)
	}

	// 60s used -> next request denied with Retry-After
	ok, retry := cb.Allow("203.0.113.5")
	if ok || retry <= 0 {
		t.Fatalf("expected CPU budget denial after 60s used, got ok=%v retry=%v", ok, retry)
	}

	// Advance past oldest sample (10m) -> budget frees up
	now = now.Add(10 * time.Minute)
	ok, _ = cb.Allow("203.0.113.5")
	if !ok {
		t.Fatal("expected CPU budget to allow after rolling window elapsed")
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

	now = now.Add(10 * time.Second)
	ok, _ = rl.Allow("203.0.113.5")
	if !ok {
		t.Fatal("expected 1 refilled token after 10s")
	}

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
			CPUMs:      95,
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
	if !parsed.OK || parsed.Pages != 1 || parsed.CPUMs != 95 {
		t.Fatalf("unexpected compile response: %+v", parsed)
	}

	logged := logBuf.String()
	for _, forbidden := range []string{secretContent, secretAssetName, clientIP} {
		if strings.Contains(logged, forbidden) {
			t.Fatalf("log output leaked sensitive string %q: %s", forbidden, logged)
		}
	}
	if !strings.Contains(logged, `"ip_hash"`) || !strings.Contains(logged, `"cpu_ms":95`) {
		t.Fatalf("expected structured JSON log with ip_hash and cpu_ms, got: %s", logged)
	}
}
