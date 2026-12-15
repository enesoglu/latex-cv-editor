package api

import (
	"math"
	"sync"
	"time"
)

type tokenBucket struct {
	tokens float64
	last   time.Time
}

type ipBuckets struct {
	minute   tokenBucket
	hour     tokenBucket
	lastSeen time.Time
}

// RateLimiter enforces both per-minute (with burst) and per-hour token-bucket limits per client IP.
type RateLimiter struct {
	perMin       float64
	burst        float64
	perHour      float64
	now          func() time.Time
	mu           sync.Mutex
	clients      map[string]*ipBuckets
	opsSinceGC   int
}

// NewRateLimiter constructs a RateLimiter with perMin (burst) and perHour limits.
func NewRateLimiter(perMin, burst, perHour int) *RateLimiter {
	if perMin <= 0 {
		perMin = 6
	}
	if burst <= 0 {
		burst = 3
	}
	if perHour <= 0 {
		perHour = 60
	}
	return &RateLimiter{
		perMin:  float64(perMin),
		burst:   float64(burst),
		perHour: float64(perHour),
		now:     time.Now,
		clients: make(map[string]*ipBuckets),
	}
}

// Allow checks and consumes 1 compile token for clientKey.
// If denied, retryAfter reports how long the caller should wait before retrying.
func (rl *RateLimiter) Allow(clientKey string) (bool, time.Duration) {
	now := rl.now()

	rl.mu.Lock()
	defer rl.mu.Unlock()

	rl.opsSinceGC++
	if rl.opsSinceGC >= 256 {
		rl.opsSinceGC = 0
		rl.cleanupLocked(now)
	}

	b, exists := rl.clients[clientKey]
	if !exists {
		b = &ipBuckets{
			minute:   tokenBucket{tokens: rl.burst, last: now},
			hour:     tokenBucket{tokens: rl.perHour, last: now},
			lastSeen: now,
		}
		rl.clients[clientKey] = b
	}
	b.lastSeen = now

	refillBucket(&b.minute, rl.perMin/60.0, rl.burst, now)
	refillBucket(&b.hour, rl.perHour/3600.0, rl.perHour, now)

	if b.minute.tokens < 1.0 || b.hour.tokens < 1.0 {
		var waitMin, waitHour time.Duration
		if b.minute.tokens < 1.0 {
			needed := 1.0 - b.minute.tokens
			waitMin = time.Duration(math.Ceil(needed/(rl.perMin/60.0))) * time.Second
		}
		if b.hour.tokens < 1.0 {
			needed := 1.0 - b.hour.tokens
			waitHour = time.Duration(math.Ceil(needed/(rl.perHour/3600.0))) * time.Second
		}
		if waitHour > waitMin {
			return false, waitHour
		}
		if waitMin < time.Second {
			waitMin = time.Second
		}
		return false, waitMin
	}

	b.minute.tokens -= 1.0
	b.hour.tokens -= 1.0
	return true, 0
}

func refillBucket(b *tokenBucket, ratePerSec, capacity float64, now time.Time) {
	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens = math.Min(capacity, b.tokens+elapsed*ratePerSec)
		b.last = now
	}
}

func (rl *RateLimiter) cleanupLocked(now time.Time) {
	cutoff := now.Add(-2 * time.Hour)
	for k, b := range rl.clients {
		if b.lastSeen.Before(cutoff) {
			delete(rl.clients, k)
		}
	}
}
