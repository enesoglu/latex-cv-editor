package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/api"
	"github.com/enesoglu/latex-cv-editor/internal/logging"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe api /healthz and exit 0 if healthy")
	flag.Parse()

	cfg := api.LoadConfigFromEnv()
	if *healthcheck {
		os.Exit(runHealthcheck(cfg.ListenAddr))
	}

	logger := logging.NewJSONLogger(cfg.LogLevel, os.Stdout)
	srv, err := api.NewServer(cfg, logger)
	if err != nil {
		logger.Error("api_init_failed", "error", err.Error())
		os.Exit(1)
	}

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ln, err := net.Listen("tcp", cfg.ListenAddr)
	if err != nil {
		logger.Error("api_listen_failed", "addr", cfg.ListenAddr, "error", err.Error())
		os.Exit(1)
	}

	logger.Info("api_started",
		"addr", cfg.ListenAddr,
		"worker_url", cfg.WorkerURL,
		"max_concurrent", cfg.MaxConcurrent,
		"max_queue", cfg.MaxQueue,
		"max_concurrent_per_ip", cfg.MaxConcurrentPerIP,
		"rate_per_min", cfg.RateLimitPerMin,
		"rate_burst", cfg.RateLimitBurst,
		"rate_per_hour", cfg.RateLimitPerHour,
		"cpu_budget_sec", int(cfg.CPUBudget.Seconds()),
		"cpu_budget_window_sec", int(cfg.CPUBudgetWindow.Seconds()),
	)

	errCh := make(chan error, 1)
	go func() {
		errCh <- httpServer.Serve(ln)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		logger.Info("api_shutdown", "signal", sig.String())
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("api_serve_failed", "error", err.Error())
			os.Exit(1)
		}
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
}

func runHealthcheck(listenAddr string) int {
	_, port, err := net.SplitHostPort(listenAddr)
	if err != nil || port == "" {
		port = strings.TrimPrefix(listenAddr, ":")
		if port == "" {
			port = "8080"
		}
	}
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%s/healthz", port))
	if err != nil {
		return 1
	}
	_ = resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return 0
	}
	return 1
}
