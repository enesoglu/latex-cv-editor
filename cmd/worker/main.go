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

	"github.com/enesoglu/latex-cv-editor/internal/logging"
	"github.com/enesoglu/latex-cv-editor/internal/worker"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe worker /livez and exit 0 if healthy")
	flag.Parse()

	cfg := worker.LoadConfigFromEnv()
	if *healthcheck {
		os.Exit(runHealthcheck(cfg.ListenAddr))
	}

	logger := logging.NewJSONLogger(cfg.LogLevel, os.Stdout)
	runner := worker.NewRunner(cfg, logger)
	srv := worker.NewServer(cfg, runner, logger)

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ln, err := net.Listen("tcp", cfg.ListenAddr)
	if err != nil {
		logger.Error("worker_listen_failed", "addr", cfg.ListenAddr, "error", err.Error())
		os.Exit(1)
	}

	logger.Info("worker_started",
		"addr", cfg.ListenAddr,
		"work_dir", cfg.WorkDir,
		"timeout_sec", int(cfg.CompileTimeout.Seconds()),
		"prlimit_as_mb", cfg.PrlimitASBytes>>20,
		"prlimit_cpu_sec", cfg.PrlimitCPUSec,
		"prlimit_fsize_mb", cfg.PrlimitFSize>>20,
	)

	errCh := make(chan error, 1)
	go func() {
		errCh <- httpServer.Serve(ln)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		logger.Info("worker_shutdown", "signal", sig.String())
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("worker_serve_failed", "error", err.Error())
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
			port = "8081"
		}
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%s/livez", port))
	if err != nil {
		return 1
	}
	_ = resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return 0
	}
	return 1
}
