package logging

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"os"
	"strings"
)

// NewJSONLogger builds a structured JSON logger writing to w (defaults to os.Stdout).
func NewJSONLogger(levelStr string, w io.Writer) *slog.Logger {
	if w == nil {
		w = os.Stdout
	}
	level := parseLevel(levelStr)
	handler := slog.NewJSONHandler(w, &slog.HandlerOptions{
		Level: level,
	})
	return slog.New(handler)
}

func parseLevel(s string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// IPHasher produces salted, non-reversible 12-char hex hashes for client IP addresses
// so logs never store raw user IP addresses.
type IPHasher struct {
	salt []byte
}

// NewIPHasher initializes an IPHasher with a random 32-byte per-process salt.
func NewIPHasher() *IPHasher {
	salt := make([]byte, 32)
	_, _ = rand.Read(salt)
	return &IPHasher{salt: salt}
}

// Hash returns a 12-character hex digest of the salted IP string.
func (h *IPHasher) Hash(ip string) string {
	if ip == "" {
		return "unknown"
	}
	mac := sha256.New()
	mac.Write(h.salt)
	mac.Write([]byte(ip))
	sum := mac.Sum(nil)
	return hex.EncodeToString(sum[:6])
}
