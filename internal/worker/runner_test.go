package worker

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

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

func TestJobDirUsageBytes(t *testing.T) {
	dir := t.TempDir()
	assets := filepath.Join(dir, "src", "assets")
	if err := os.MkdirAll(assets, 0o700); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "src", "main.tex"), []byte("hello"), 0o600); err != nil {
		t.Fatalf("write main.tex: %v", err)
	}
	if err := os.WriteFile(filepath.Join(assets, "logo.png"), bytes.Repeat([]byte{0x89}, 4096), 0o600); err != nil {
		t.Fatalf("write logo.png: %v", err)
	}
	page := int64(os.Getpagesize())
	if got := jobDirUsageBytes(dir); got != 2*page {
		t.Fatalf("expected %d bytes (one page per non-empty file), got %d", 2*page, got)
	}
	if got := jobDirUsageBytes(filepath.Join(dir, "does-not-exist")); got != 0 {
		t.Fatalf("expected 0 bytes for missing directory, got %d", got)
	}
}

// TestJobDirUsageBytesCountsAllocatedPages reproduces the many-tiny-files
// tmpfs exhaustion: a tmpfs charges one page per non-empty file, so thousands
// of 2-byte files can fill the mount while their logical sizes stay far below
// the cap. Usage must therefore count page-rounded sizes, not logical bytes.
func TestJobDirUsageBytesCountsAllocatedPages(t *testing.T) {
	dir := t.TempDir()
	const tinyFiles = 300
	for i := 0; i < tinyFiles; i++ {
		p := filepath.Join(dir, fmt.Sprintf("tiny-%d.dat", i))
		if err := os.WriteFile(p, []byte("ab"), 0o600); err != nil {
			t.Fatalf("write tiny file %d: %v", i, err)
		}
	}
	// Empty files occupy no tmpfs page and must not be charged.
	if err := os.WriteFile(filepath.Join(dir, "empty.dat"), nil, 0o600); err != nil {
		t.Fatalf("write empty file: %v", err)
	}
	page := int64(os.Getpagesize())
	got := jobDirUsageBytes(dir)
	if want := int64(tinyFiles) * page; got != want {
		t.Fatalf("usage of %d tiny files: got %d bytes, want %d (one %d-byte page per non-empty file)", tinyFiles, got, want, page)
	}
	if logical := int64(tinyFiles) * 2; got <= logical {
		t.Fatalf("page-rounded usage %d should exceed the logical sum %d", got, logical)
	}
}

// TestWatchJobDiskUsageSignalsOnceAndStops pins the watchdog contract: signal
// over exactly once when usage crosses the limit, return without being killed
// (the caller owns the process-group kill), and never outlive stop.
func TestWatchJobDiskUsageSignalsOnceAndStops(t *testing.T) {
	dir := t.TempDir()
	page := int64(os.Getpagesize())

	// Below the limit: no signal, and a closed stop channel must end the
	// watcher promptly.
	stop := make(chan struct{})
	over := make(chan struct{}, 1)
	done := make(chan struct{})
	go watchJobDiskUsage(dir, 2<<20, stop, over, done)
	close(stop)
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("watcher did not exit after stop was closed")
	}
	select {
	case <-over:
		t.Fatal("watcher signaled overage below the limit")
	default:
	}

	// Over the limit: two tiny files charge two pages against a one-page
	// limit, so the watcher must signal once and return on its own.
	for i := 0; i < 2; i++ {
		p := filepath.Join(dir, fmt.Sprintf("hog-%d.dat", i))
		if err := os.WriteFile(p, []byte("ab"), 0o600); err != nil {
			t.Fatalf("write hog file %d: %v", i, err)
		}
	}
	stop = make(chan struct{})
	over = make(chan struct{}, 1)
	done = make(chan struct{})
	go watchJobDiskUsage(dir, page, stop, over, done)
	select {
	case <-over:
	case <-time.After(10 * time.Second):
		t.Fatal("watcher did not signal overage above the limit")
	}
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("watcher did not exit after signaling overage")
	}
	select {
	case <-over:
		t.Fatal("watcher signaled overage more than once")
	default:
	}
}

// TestRunWatchedCmdKillsDiskHog reproduces the shared /work tmpfs exhaustion:
// RLIMIT_FSIZE only caps a single file, so a job that writes many files, each
// below the per-file cap, can fill the whole tmpfs and starve concurrent jobs.
// runWatchedCmd must kill the job once total job-directory usage exceeds the
// cap, while a job that stays below the cap runs to completion.
func TestRunWatchedCmdKillsDiskHog(t *testing.T) {
	const capBytes = 2 << 20
	r := NewRunner(Config{PrlimitFSize: capBytes}, nil)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// Phase 1: the hog writes 8 files round-robin, each staying far below any
	// per-file limit; only their combined size crosses the cap. Its own
	// 128 MiB ceiling is far above the cap, so only the watchdog can stop it.
	hogJobDir := t.TempDir()
	hogSrcDir := filepath.Join(hogJobDir, "src")
	if err := os.MkdirAll(hogSrcDir, 0o700); err != nil {
		t.Fatalf("mkdir hog src dir: %v", err)
	}
	exitCode, _, _, wallTimedOut, diskKilled, err := r.runWatchedCmd(ctx, hogJobDir, diskHogCommand(t, hogSrcDir, 128<<20))
	if !diskKilled {
		t.Fatalf("expected job exceeding %d total bytes to be killed for disk usage (exitCode=%d, wallTimedOut=%v, err=%v)", capBytes, exitCode, wallTimedOut, err)
	}
	if wallTimedOut {
		t.Fatal("expected disk-usage kill, not a wall timeout")
	}
	if used := jobDirUsageBytes(hogJobDir); used > capBytes+(16<<20) {
		t.Fatalf("hog wrote %d bytes before the kill; expected it to stay near the %d byte cap", used, capBytes)
	}

	// Phase 2: a job that stays below the cap must complete normally.
	okJobDir := t.TempDir()
	okSrcDir := filepath.Join(okJobDir, "src")
	if err := os.MkdirAll(okSrcDir, 0o700); err != nil {
		t.Fatalf("mkdir ok src dir: %v", err)
	}
	exitCode, _, _, wallTimedOut, diskKilled, err = r.runWatchedCmd(ctx, okJobDir, diskHogCommand(t, okSrcDir, 512<<10))
	if diskKilled || wallTimedOut || err != nil || exitCode != 0 {
		t.Fatalf("job below the cap should complete normally: exitCode=%d wallTimedOut=%v diskKilled=%v err=%v", exitCode, wallTimedOut, diskKilled, err)
	}
}

// diskHogCommand re-executes the test binary as a child process that writes
// files into dir until it has written maxBytes or is killed.
func diskHogCommand(t *testing.T, dir string, maxBytes int64) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestHelperProcess$")
	cmd.Env = append(os.Environ(),
		"GO_WORKER_DISK_HOG_DIR="+dir,
		"GO_WORKER_DISK_HOG_MAX="+strconv.FormatInt(maxBytes, 10),
	)
	configureCmdProcessGroup(cmd)
	return cmd
}

// TestHelperProcess is not a standalone test: TestRunWatchedCmdKillsDiskHog
// re-executes the test binary with -test.run=^TestHelperProcess$ and the
// GO_WORKER_DISK_HOG_* variables set to simulate a TeX job writing many output
// files, none of which is large on its own.
func TestHelperProcess(t *testing.T) {
	dir := os.Getenv("GO_WORKER_DISK_HOG_DIR")
	if dir == "" {
		return
	}
	maxBytes, err := strconv.ParseInt(os.Getenv("GO_WORKER_DISK_HOG_MAX"), 10, 64)
	if err != nil || maxBytes <= 0 {
		return
	}
	chunk := bytes.Repeat([]byte("A"), 64<<10)
	var files []*os.File
	for i := 0; i < 8; i++ {
		f, ferr := os.Create(filepath.Join(dir, fmt.Sprintf("hog-%d.dat", i)))
		if ferr != nil {
			return
		}
		files = append(files, f)
	}
	defer func() {
		for _, f := range files {
			_ = f.Close()
		}
	}()
	var written int64
	for written < maxBytes {
		for _, f := range files {
			if _, werr := f.Write(chunk); werr != nil {
				return
			}
			// Flush so the write is visible to the parent's size probe even on
			// filesystems (NTFS) that hide growing sizes of open files.
			if serr := f.Sync(); serr != nil {
				return
			}
			written += int64(len(chunk))
			if written >= maxBytes {
				break
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
}
