package api

import "sync"

// IPConcurrencyLimiter caps concurrent in-flight compile requests per client IP.
// Requests over the limit are rejected immediately rather than queued.
type IPConcurrencyLimiter struct {
	maxPerIP int
	mu       sync.Mutex
	active   map[string]int
}

// NewIPConcurrencyLimiter constructs an IPConcurrencyLimiter allowing maxPerIP active jobs.
func NewIPConcurrencyLimiter(maxPerIP int) *IPConcurrencyLimiter {
	if maxPerIP <= 0 {
		maxPerIP = 1
	}
	return &IPConcurrencyLimiter{
		maxPerIP: maxPerIP,
		active:   make(map[string]int),
	}
}

// TryAcquire attempts to reserve an active compile slot for clientKey without blocking.
// If allowed, the returned release function MUST be called once when the request ends.
func (l *IPConcurrencyLimiter) TryAcquire(clientKey string) (func(), bool) {
	l.mu.Lock()
	if l.active[clientKey] >= l.maxPerIP {
		l.mu.Unlock()
		return nil, false
	}
	l.active[clientKey]++
	l.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			if cur := l.active[clientKey]; cur <= 1 {
				delete(l.active, clientKey)
			} else {
				l.active[clientKey] = cur - 1
			}
			l.mu.Unlock()
		})
	}, true
}
