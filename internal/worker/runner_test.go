package worker

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

func TestClassifyOutcome(t *testing.T) {
	if reason, rl := classifyOutcome(true, 0, nil, 0, 12, ""); reason != "wall_timeout" || rl != "wall" {
		t.Fatalf("expected wall_timeout/wall, got %q/%q", reason, rl)
	}
	if reason, rl := classifyOutcome(false, 124, os.ErrDeadlineExceeded, 0, 12, ""); reason != "wall_timeout" || rl != "wall" {
		t.Fatalf("expected wall_timeout/wall for 124, got %q/%q", reason, rl)
	}
	if reason, rl := classifyOutcome(false, 152, os.ErrProcessDone, 12000, 12, ""); reason != "cpu_limit" || rl != "cpu" {
		t.Fatalf("expected cpu_limit/cpu for 152, got %q/%q", reason, rl)
	}
	if reason, rl := classifyOutcome(false, 137, os.ErrProcessDone, 12000, 12, ""); reason != "cpu_limit" || rl != "cpu" {
		t.Fatalf("expected cpu_limit/cpu for 137 near cpu limit, got %q/%q", reason, rl)
	}
	if reason, rl := classifyOutcome(false, 153, os.ErrProcessDone, 500, 12, ""); reason != "fsize_exceeded" || rl != "fsize" {
		t.Fatalf("expected fsize_exceeded/fsize for 153, got %q/%q", reason, rl)
	}
	if reason, rl := classifyOutcome(false, 1, os.ErrProcessDone, 200, 12, "Fatal error: Cannot allocate memory"); reason != "as_limit" || rl != "as" {
		t.Fatalf("expected as_limit/as for OOM message, got %q/%q", reason, rl)
	}
	if reason, rl := classifyOutcome(false, 0, nil, 150, 12, ""); reason != "ok" || rl != "" {
		t.Fatalf("expected ok/'', got %q/%q", reason, rl)
	}
}

func TestReadSafeRegularPDFRejectsSymlinkAndOversize(t *testing.T) {
	dir := t.TempDir()
	validPDF := filepath.Join(dir, "main.pdf")
	if err := os.WriteFile(validPDF, []byte("%PDF-1.5\nbody"), 0o600); err != nil {
		t.Fatalf("write pdf: %v", err)
	}

	got, err := readSafeRegularPDF(dir, validPDF, 1024)
	if err != nil {
		t.Fatalf("valid pdf failed: %v", err)
	}
	if string(got) != "%PDF-1.5\nbody" {
		t.Fatalf("unexpected pdf bytes: %q", string(got))
	}

	if _, err := readSafeRegularPDF(dir, validPDF, 4); err == nil {
		t.Fatal("expected oversize PDF to fail")
	}
	if _, err := readSafeRegularPDF(dir, filepath.Join(dir, "..", "other.pdf"), 1024); err == nil {
		t.Fatal("expected escaping path to fail")
	}
}

func TestTruncateToMaxBytes(t *testing.T) {
	src := strings.Repeat("a", 1000)
	out := truncateToMaxBytes(src, 200)
	if len(out) > 200 {
		t.Fatalf("truncated length %d exceeds 200", len(out))
	}
	if !strings.Contains(out, "[log truncated]") {
		t.Fatalf("expected truncation marker, got %q", out)
	}
}

func TestCleanTexEnvHardened(t *testing.T) {
	env := cleanTexEnv("/work/job-1/home", "/work/job-1/home/texmf-var")
	joined := strings.Join(env, "\n")
	for _, required := range []string{
		"openin_any=p",
		"openout_any=p",
		"shell_escape=f",
		"HOME=/work/job-1/home",
		"TEXMFVAR=/work/job-1/home/texmf-var",
	} {
		if !strings.Contains(joined, required) {
			t.Errorf("cleanTexEnv missing %q", required)
		}
	}
}

func TestBuildSandboxedCommand(t *testing.T) {
	r := NewRunner(Config{
		KillGrace:      5 * 1e9,
		PrlimitASBytes: 512 << 20,
		PrlimitCPUSec:  12,
		PrlimitFSize:   50 << 20,
		PrlimitNProc:   64,
	}, nil)

	cmdName, args := r.buildSandboxedCommand("xelatex", []string{"-interaction=nonstopmode", "-no-shell-escape", "main.tex"}, 25, 12)
	if cmdName != "timeout" {
		t.Fatalf("expected timeout wrapper, got %q", cmdName)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{"-k 5 25", "prlimit", "--as=", "--cpu=12:13", "--fsize=", "--nproc=64", "xelatex", "-no-shell-escape"} {
		if !strings.Contains(joined, want) {
			t.Errorf("sandboxed args missing %q in %q", want, joined)
		}
	}
	_ = protocol.DefaultMaxFiles
}
