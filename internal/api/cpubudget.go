package api

import (
	"sync"
	"time"
)

type cpuSample struct {
	at  time.Time
	cpu time.Duration
}

// CPUBudgetLimiter enforces a rolling per-IP CPU time budget (e.g. 60s per 10 min).
type CPUBudgetLimiter struct {
	budget     time.Duration
	window     time.Duration
	now        func() time.Time
	mu         sync.Mutex
	samples    map[string][]cpuSample
	opsSinceGC int
}

// NewCPUBudgetLimiter constructs a rolling-window CPU budget limiter per IP.
func NewCPUBudgetLimiter(budget, window time.Duration) *CPUBudgetLimiter {
	if budget <= 0 {
		budget = 60 * time.Second
	}
	if window <= 0 {
		window = 10 * time.Minute
	}
	return &CPUBudgetLimiter{
		budget:  budget,
		window:  window,
		now:     time.Now,
		samples: make(map[string][]cpuSample),
	}
}

// Allow reports whether clientKey still has remaining CPU budget in the rolling window.
// When denied, retryAfter reports how long until enough samples expire to allow a new job.
func (c *CPUBudgetLimiter) Allow(clientKey string) (bool, time.Duration) {
	now := c.now()

	c.mu.Lock()
	defer c.mu.Unlock()

	c.maybeGCLocked(now)
	list := pruneSamples(c.samples[clientKey], now, c.window)
	if len(list) == 0 {
		delete(c.samples, clientKey)
		return true, 0
	}
	c.samples[clientKey] = list

	var used time.Duration
	for _, s := range list {
		used += s.cpu
	}
	if used < c.budget {
		return true, 0
	}

	// Calculate wait until oldest samples age out enough so used < budget.
	excess := used - c.budget + time.Millisecond
	var freed time.Duration
	var wait time.Duration
	for _, s := range list {
		freed += s.cpu
		expiry := s.at.Add(c.window)
		if expiry.After(now) {
			wait = expiry.Sub(now)
		}
		if freed >= excess {
			break
		}
	}
	if wait < time.Second {
		wait = time.Second
	}
	return false, wait
}

// Record charges cpu time against clientKey at the current timestamp.
func (c *CPUBudgetLimiter) Record(clientKey string, cpu time.Duration) {
	if cpu <= 0 {
		return
	}
	now := c.now()

	c.mu.Lock()
	defer c.mu.Unlock()

	c.maybeGCLocked(now)
	list := pruneSamples(c.samples[clientKey], now, c.window)
	list = append(list, cpuSample{at: now, cpu: cpu})
	c.samples[clientKey] = list
}

func pruneSamples(list []cpuSample, now time.Time, window time.Duration) []cpuSample {
	if len(list) == 0 {
		return nil
	}
	cutoff := now.Add(-window)
	idx := 0
	for idx < len(list) && !list[idx].at.After(cutoff) {
		idx++
	}
	if idx == 0 {
		return list
	}
	if idx >= len(list) {
		return nil
	}
	kept := make([]cpuSample, len(list)-idx)
	copy(kept, list[idx:])
	return kept
}

func (c *CPUBudgetLimiter) maybeGCLocked(now time.Time) {
	c.opsSinceGC++
	if c.opsSinceGC < 256 {
		return
	}
	c.opsSinceGC = 0
	for k, list := range c.samples {
		pruned := pruneSamples(list, now, c.window)
		if len(pruned) == 0 {
			delete(c.samples, k)
		} else {
			c.samples[k] = pruned
		}
	}
}
