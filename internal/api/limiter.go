package api

import (
	"context"
	"errors"
	"sync"
	"time"
)

var (
	// ErrQueueFull is returned when active + queued jobs reach capacity.
	ErrQueueFull = errors.New("compile queue is full, please retry shortly")
	// ErrQueueTimeout is returned when a queued request waits longer than the slot timeout.
	ErrQueueTimeout = errors.New("server is busy compiling other jobs, please retry")
)

// CompileGate bounds active concurrent compilations and waiting queue depth.
type CompileGate struct {
	sem         chan struct{}
	waitTimeout time.Duration

	mu       sync.Mutex
	maxQueue int
	waiting  int
}

// NewCompileGate creates a CompileGate allowing maxConcurrent active jobs and maxQueue waiters.
func NewCompileGate(maxConcurrent, maxQueue int, waitTimeout time.Duration) *CompileGate {
	if maxConcurrent <= 0 {
		maxConcurrent = 2
	}
	if maxQueue < 0 {
		maxQueue = 0
	}
	if waitTimeout <= 0 {
		waitTimeout = 15 * time.Second
	}
	return &CompileGate{
		sem:         make(chan struct{}, maxConcurrent),
		waitTimeout: waitTimeout,
		maxQueue:    maxQueue,
	}
}

// Acquire obtains a compile slot or returns ErrQueueFull / ErrQueueTimeout / ctx.Err().
// The returned release function MUST be called exactly once when Acquire succeeds.
func (g *CompileGate) Acquire(ctx context.Context) (func(), error) {
	// Fast path: immediate slot available.
	select {
	case g.sem <- struct{}{}:
		return g.releaseFunc(), nil
	default:
	}

	g.mu.Lock()
	if g.waiting >= g.maxQueue {
		g.mu.Unlock()
		return nil, ErrQueueFull
	}
	g.waiting++
	g.mu.Unlock()

	defer func() {
		g.mu.Lock()
		g.waiting--
		g.mu.Unlock()
	}()

	timer := time.NewTimer(g.waitTimeout)
	defer timer.Stop()

	select {
	case g.sem <- struct{}{}:
		return g.releaseFunc(), nil
	case <-timer.C:
		return nil, ErrQueueTimeout
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (g *CompileGate) releaseFunc() func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			<-g.sem
		})
	}
}
