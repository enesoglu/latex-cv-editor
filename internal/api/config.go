package api

import (
	"net/netip"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

// Config holds runtime settings for the public-facing API service.
type Config struct {
	ListenAddr         string
	WorkerURL          string
	ClientIPHeader     string
	TrustedProxyCIDRs  []netip.Prefix
	MaxConcurrent      int
	MaxQueue           int
	QueueWaitTimeout   time.Duration
	MaxConcurrentPerIP int
	RateLimitPerMin    int
	RateLimitBurst     int
	RateLimitPerHour   int
	CPUBudget          time.Duration
	CPUBudgetWindow    time.Duration
	HealthzCacheTTL    time.Duration
	MaxRequestBytes    int64
	MaxAssetBytes      int64
	MaxFiles           int
	MaxPDFBytes        int64
	LogLevel           string
}

// LoadConfigFromEnv loads API configuration from environment variables with safe defaults.
func LoadConfigFromEnv() Config {
	cidrs := parseCIDRList(envString("TRUSTED_PROXY_CIDRS", "127.0.0.1/8,::1/128"))
	return Config{
		ListenAddr:         envString("LISTEN_ADDR", ":8080"),
		WorkerURL:          strings.TrimRight(envString("WORKER_URL", "http://worker:8081"), "/"),
		ClientIPHeader:     envString("CLIENT_IP_HEADER", "X-CV-Client-IP"),
		TrustedProxyCIDRs:  cidrs,
		MaxConcurrent:      envInt("MAX_CONCURRENT_COMPILES", 2),
		MaxQueue:           envInt("MAX_COMPILE_QUEUE", 8),
		QueueWaitTimeout:   time.Duration(envInt("QUEUE_WAIT_TIMEOUT_SEC", 15)) * time.Second,
		MaxConcurrentPerIP: envInt("MAX_CONCURRENT_PER_IP", 1),
		RateLimitPerMin:    envInt("RATE_LIMIT_PER_MIN", 6),
		RateLimitBurst:     envInt("RATE_LIMIT_BURST", 3),
		RateLimitPerHour:   envInt("RATE_LIMIT_PER_HOUR", 60),
		CPUBudget:          time.Duration(envInt("CPU_BUDGET_SEC", 60)) * time.Second,
		CPUBudgetWindow:    time.Duration(envInt("CPU_BUDGET_WINDOW_SEC", 600)) * time.Second,
		HealthzCacheTTL:    time.Duration(envInt("HEALTHZ_CACHE_TTL_SEC", 60)) * time.Second,
		MaxRequestBytes:    int64(envInt("MAX_REQUEST_MB", 10)) << 20,
		MaxAssetBytes:      int64(envInt("MAX_ASSET_MB", 5)) << 20,
		MaxFiles:           envInt("MAX_FILES", protocol.DefaultMaxFiles),
		MaxPDFBytes:        int64(envInt("MAX_PDF_MB", 10)) << 20,
		LogLevel:           envString("LOG_LEVEL", "info"),
	}
}

func parseCIDRList(raw string) []netip.Prefix {
	var out []netip.Prefix
	for _, part := range strings.Split(raw, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			continue
		}
		if p, err := netip.ParsePrefix(trimmed); err == nil {
			out = append(out, p)
			continue
		}
		if addr, err := netip.ParseAddr(trimmed); err == nil {
			out = append(out, netip.PrefixFrom(addr, addr.BitLen()))
		}
	}
	return out
}

func envString(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return def
	}
	return n
}
