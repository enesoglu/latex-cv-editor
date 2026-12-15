package worker

import (
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

// Config holds runtime settings for the worker service.
type Config struct {
	ListenAddr      string
	WorkDir         string
	CompileTimeout  time.Duration
	KillGrace       time.Duration
	PrlimitASBytes  int64
	PrlimitCPUSec   int
	PrlimitFSize    int64
	PrlimitNProc    int
	MaxPasses       int
	MaxRequestBytes int64
	MaxAssetBytes   int64
	MaxFiles        int
	MaxPDFBytes     int64
	MaxLogBytes     int
	LogLevel        string
}

// LoadConfigFromEnv builds a Config from environment variables with safe defaults.
func LoadConfigFromEnv() Config {
	return Config{
		ListenAddr:      envString("WORKER_LISTEN_ADDR", ":8081"),
		WorkDir:         envString("WORK_DIR", "/work"),
		CompileTimeout:  time.Duration(envInt("COMPILE_TIMEOUT_SEC", 30)) * time.Second,
		KillGrace:       time.Duration(envInt("COMPILE_KILL_GRACE_SEC", 5)) * time.Second,
		PrlimitASBytes:  int64(envInt("PRLIMIT_AS_MB", 512)) << 20,
		PrlimitCPUSec:   envInt("PRLIMIT_CPU_SEC", 20),
		PrlimitFSize:    int64(envInt("PRLIMIT_FSIZE_MB", 50)) << 20,
		PrlimitNProc:    envInt("PRLIMIT_NPROC", 64),
		MaxPasses:       clampInt(envInt("MAX_PASSES", 2), 1, 2),
		MaxRequestBytes: int64(envInt("MAX_REQUEST_MB", 10)) << 20,
		MaxAssetBytes:   int64(envInt("MAX_ASSET_MB", 5)) << 20,
		MaxFiles:        envInt("MAX_FILES", protocol.DefaultMaxFiles),
		MaxPDFBytes:     int64(envInt("MAX_PDF_MB", 10)) << 20,
		MaxLogBytes:     envInt("MAX_LOG_KB", 200) << 10,
		LogLevel:        envString("LOG_LEVEL", "info"),
	}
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

func clampInt(v, minV, maxV int) int {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}
