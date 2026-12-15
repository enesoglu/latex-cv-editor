package worker

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

// Server exposes the internal HTTP API for the TeX worker container.
type Server struct {
	cfg    Config
	runner *Runner
	logger *slog.Logger
	mux    *http.ServeMux
}

// NewServer constructs a worker HTTP Server.
func NewServer(cfg Config, runner *Runner, logger *slog.Logger) *Server {
	s := &Server{
		cfg:    cfg,
		runner: runner,
		logger: logger,
		mux:    http.NewServeMux(),
	}
	s.mux.HandleFunc("/livez", s.handleLivez)
	s.mux.HandleFunc("/healthz", s.handleHealthz)
	s.mux.HandleFunc("/compile", s.handleCompile)
	return s
}

// Handler returns the root http.Handler.
func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) handleLivez(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, protocol.HealthResponse{
		Status: "ok",
		Checks: map[string]string{"process": "ok"},
	})
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	s.handleLivez(w, r)
}

func (s *Server) handleCompile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed; use POST")
		return
	}

	req, err := protocol.ParseCompileMultipart(r, protocol.Limits{
		MaxRequestBytes: s.cfg.MaxRequestBytes,
		MaxAssetBytes:   s.cfg.MaxAssetBytes,
		MaxFiles:        s.cfg.MaxFiles,
	})
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, protocol.ErrPayloadTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeJSONError(w, status, err.Error())
		return
	}

	resp := s.runner.Compile(r.Context(), req)
	writeJSON(w, http.StatusOK, resp)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
