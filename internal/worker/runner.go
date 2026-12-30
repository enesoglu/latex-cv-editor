package worker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/enesoglu/latex-cv-editor/internal/logparse"
	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

// Runner executes sandboxed TeX compilation jobs inside isolated /work subdirectories.
type Runner struct {
	cfg    Config
	logger *slog.Logger
}

// NewRunner creates a Runner with the supplied config and logger.
func NewRunner(cfg Config, logger *slog.Logger) *Runner {
	return &Runner{
		cfg:    cfg,
		logger: logger,
	}
}

// Compile validates the request, writes files into a fresh job directory under WorkDir,
// runs up to cfg.MaxPasses passes with timeout + prlimit + texmf hardening, and cleans up.
func (r *Runner) Compile(ctx context.Context, req protocol.CompileRequest) protocol.CompileResponse {
	start := time.Now()
	jobID := sanitizeJobID(req.JobID)
	if jobID == "" {
		jobID = newJobID()
	}

	resp := protocol.CompileResponse{
		JobID:  jobID,
		Engine: req.Engine,
		Errors: []protocol.CompileError{},
	}

	if err := protocol.ValidateEngine(req.Engine); err != nil {
		resp.ExitReason = "invalid_request"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}
	if err := protocol.ValidateMainTexPath(req.MainFile); err != nil {
		resp.ExitReason = "invalid_request"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}
	if len(req.Files) == 0 || len(req.Files) > r.cfg.MaxFiles {
		resp.ExitReason = "invalid_request"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: fmt.Sprintf("file count %d out of range (1..%d)", len(req.Files), r.cfg.MaxFiles)}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}

	if err := os.MkdirAll(r.cfg.WorkDir, 0o755); err != nil {
		resp.ExitReason = "work_dir_error"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: fmt.Sprintf("prepare work dir: %v", err)}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}

	jobDir, err := os.MkdirTemp(r.cfg.WorkDir, "job-"+jobID+"-")
	if err != nil {
		resp.ExitReason = "work_dir_error"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: fmt.Sprintf("create job dir: %v", err)}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}
	defer func() {
		_ = os.RemoveAll(jobDir)
	}()

	srcDir := filepath.Join(jobDir, "src")
	homeDir := filepath.Join(jobDir, "home")
	texmfVarDir := filepath.Join(homeDir, "texmf-var")
	if err := os.MkdirAll(srcDir, 0o700); err != nil {
		resp.ExitReason = "work_dir_error"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}
	if err := os.MkdirAll(texmfVarDir, 0o700); err != nil {
		resp.ExitReason = "work_dir_error"
		resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
		resp.DurationMs = time.Since(start).Milliseconds()
		return resp
	}

	for _, f := range req.Files {
		if err := protocol.ValidateRelativePath(f.Path); err != nil {
			resp.ExitReason = "invalid_request"
			resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
			resp.DurationMs = time.Since(start).Milliseconds()
			return resp
		}
		if err := protocol.ValidateFileContent(f.Path, f.Data, r.cfg.MaxAssetBytes); err != nil {
			resp.ExitReason = "invalid_request"
			resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
			resp.DurationMs = time.Since(start).Milliseconds()
			return resp
		}

		dst := filepath.Join(srcDir, filepath.FromSlash(f.Path))
		if !isWithinDir(srcDir, dst) {
			resp.ExitReason = "invalid_request"
			resp.Errors = []protocol.CompileError{{Line: 0, Message: "path escapes job directory"}}
			resp.DurationMs = time.Since(start).Milliseconds()
			return resp
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
			resp.ExitReason = "work_dir_error"
			resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
			resp.DurationMs = time.Since(start).Milliseconds()
			return resp
		}
		if err := os.WriteFile(dst, f.Data, 0o600); err != nil {
			resp.ExitReason = "work_dir_error"
			resp.Errors = []protocol.CompileError{{Line: 0, Message: err.Error()}}
			resp.DurationMs = time.Since(start).Milliseconds()
			return resp
		}
	}

	var combinedOutput bytes.Buffer
	var lastExitCode int
	var lastErr error
	var wallTimedOut bool
	var diskKilled bool
	var peakRSSKB int64
	var totalCPUMs int64
	var lastPassCPUMs int64
	var lastPassCPUBudgetSec = r.cfg.PrlimitCPUSec
	passes := 0

	mainSubdir := path.Dir(req.MainFile)
	pdfRel := strings.TrimSuffix(req.MainFile, path.Ext(req.MainFile)) + ".pdf"
	logRel := strings.TrimSuffix(req.MainFile, path.Ext(req.MainFile)) + ".log"

	totalBudget := r.cfg.CompileTimeout + r.cfg.KillGrace + 5*time.Second
	jobCtx, cancelJob := context.WithTimeout(ctx, totalBudget)
	defer cancelJob()

	for pass := 1; pass <= r.cfg.MaxPasses; pass++ {
		passes = pass
		remaining := time.Until(start.Add(r.cfg.CompileTimeout))
		if remaining < 1*time.Second {
			wallTimedOut = true
			break
		}

		passTimeout := int(remaining.Seconds())
		if passTimeout < 1 {
			passTimeout = 1
		}
		passCPUSec := r.cfg.PrlimitCPUSec - int(totalCPUMs/1000)
		if passCPUSec < 1 {
			passCPUSec = 1
		}
		lastPassCPUBudgetSec = passCPUSec

		out, exitCode, rssKB, cpuMs, passWallTimedOut, passDiskKilled, err := r.runPass(jobCtx, jobDir, srcDir, homeDir, texmfVarDir, req.Engine, req.MainFile, mainSubdir, passTimeout, passCPUSec)
		if rssKB > peakRSSKB {
			peakRSSKB = rssKB
		}
		totalCPUMs += cpuMs
		lastPassCPUMs = cpuMs
		if len(out) > 0 {
			if combinedOutput.Len() > 0 {
				combinedOutput.WriteString("\n")
			}
			// Bound in-memory buffer so an output flood cannot exhaust worker RAM.
			appendCapped(&combinedOutput, out, r.cfg.MaxLogBytes*2)
		}
		lastExitCode = exitCode
		lastErr = err
		if passDiskKilled {
			diskKilled = true
			// The job directory is already over the cap (the watchdog flagged
			// it just as this pass exited); never launch another pass on it.
			break
		}
		if passWallTimedOut {
			wallTimedOut = true
			break
		}

		// Read pass log to decide if a second pass is needed (only if pass 1 succeeded).
		if exitCode != 0 || err != nil {
			break
		}
		if pass < r.cfg.MaxPasses {
			passLog := readCappedFile(filepath.Join(srcDir, filepath.FromSlash(logRel)), r.cfg.MaxLogBytes)
			if !logparse.NeedsRerun(passLog) {
				break
			}
		}
	}

	logPath := filepath.Join(srcDir, filepath.FromSlash(logRel))
	logText := readCappedFile(logPath, r.cfg.MaxLogBytes)
	if logText == "" {
		logText = strings.TrimSpace(combinedOutput.String())
	} else if combinedOutput.Len() > 0 && len(logparse.ParseErrors(logText)) == 0 && lastExitCode != 0 {
		logText = logText + "\n" + strings.TrimSpace(combinedOutput.String())
	}
	logText = truncateToMaxBytes(logText, r.cfg.MaxLogBytes)

	errs := logparse.ParseErrors(logText)
	pages := logparse.ParsePages(logText)

	exitReason, rlimitType := classifyOutcome(wallTimedOut, lastExitCode, lastErr, lastPassCPUMs, lastPassCPUBudgetSec, logText+"\n"+combinedOutput.String())
	if diskKilled {
		// The disk-usage watchdog killed the job for exceeding the per-job
		// total output cap; classify it like a per-file FSIZE kill.
		exitReason, rlimitType = "fsize_exceeded", "fsize"
	}
	if len(errs) == 0 {
		switch exitReason {
		case "cpu_limit":
			errs = append(errs, protocol.CompileError{
				Line:    0,
				Message: fmt.Sprintf("compilation exceeded CPU limit (%ds)", r.cfg.PrlimitCPUSec),
			})
		case "wall_timeout":
			errs = append(errs, protocol.CompileError{
				Line:    0,
				Message: fmt.Sprintf("compilation exceeded wall timeout (%s)", r.cfg.CompileTimeout),
			})
		case "fsize_exceeded":
			errs = append(errs, protocol.CompileError{
				Line:    0,
				Message: fmt.Sprintf("compilation exceeded output file size limit (%d MiB)", r.cfg.PrlimitFSize>>20),
			})
		case "as_limit":
			errs = append(errs, protocol.CompileError{
				Line:    0,
				Message: fmt.Sprintf("compilation exceeded address space limit (%d MiB)", r.cfg.PrlimitASBytes>>20),
			})
		default:
			if lastErr != nil {
				errs = append(errs, protocol.CompileError{
					Line:    0,
					Message: firstErrorLine(combinedOutput.String(), lastErr.Error()),
				})
			}
		}
	}

	pdfPath := filepath.Join(srcDir, filepath.FromSlash(pdfRel))
	var pdfBytes []byte
	if rlimitType == "" && exitReason == "ok" {
		data, pdfErr := readSafeRegularPDF(srcDir, pdfPath, r.cfg.MaxPDFBytes)
		if pdfErr != nil {
			if errors.Is(pdfErr, protocol.ErrPayloadTooLarge) {
				exitReason = "output_too_large"
			} else {
				exitReason = "missing_pdf"
			}
			errs = append(errs, protocol.CompileError{Line: 0, Message: pdfErr.Error()})
		} else {
			pdfBytes = data
			if pages == 0 {
				pages = logparse.CountPDFPages(pdfPath)
			}
		}
	}

	ok := exitReason == "ok" && len(pdfBytes) > 0 && len(errs) == 0
	if ok {
		resp.PDFBase64 = base64.StdEncoding.EncodeToString(pdfBytes)
		resp.PDFBytes = int64(len(pdfBytes))
	}

	resp.OK = ok
	resp.DurationMs = time.Since(start).Milliseconds()
	resp.CPUMs = totalCPUMs
	resp.Pages = pages
	resp.Passes = passes
	resp.PeakRSSKB = peakRSSKB
	resp.ExitReason = exitReason
	resp.RlimitType = rlimitType
	resp.Errors = errs
	resp.LogTail = logparse.TailLines(logText, 80, 16384)
	if !ok {
		resp.FullLog = logText
	}

	if r.logger != nil {
		if rlimitType != "" {
			r.logger.Warn("rlimit_kill",
				"job_id", jobID,
				"engine", req.Engine,
				"exit_reason", exitReason,
				"rlimit_type", rlimitType,
				"duration_ms", resp.DurationMs,
				"cpu_ms", totalCPUMs,
				"peak_rss_kb", peakRSSKB,
				"prlimit_as_mb", r.cfg.PrlimitASBytes>>20,
				"prlimit_cpu_sec", r.cfg.PrlimitCPUSec,
				"prlimit_fsize_mb", r.cfg.PrlimitFSize>>20,
			)
		}
		r.logger.Info("compile_job",
			"job_id", jobID,
			"engine", req.Engine,
			"ok", resp.OK,
			"exit_reason", resp.ExitReason,
			"rlimit_type", resp.RlimitType,
			"duration_ms", resp.DurationMs,
			"cpu_ms", resp.CPUMs,
			"passes", resp.Passes,
			"pages", resp.Pages,
			"peak_rss_kb", resp.PeakRSSKB,
			"pdf_bytes", resp.PDFBytes,
			"file_count", len(req.Files),
		)
	}

	return resp
}

// diskUsageWatchInterval is how often the per-job disk watchdog re-measures
// total job directory usage while a TeX pass runs.
const diskUsageWatchInterval = 100 * time.Millisecond

func (r *Runner) runPass(
	ctx context.Context,
	jobDir string,
	srcDir string,
	homeDir string,
	texmfVarDir string,
	engine string,
	mainFile string,
	mainSubdir string,
	timeoutSec int,
	cpuSec int,
) ([]byte, int, int64, int64, bool, bool, error) {
	texArgs := []string{
		"-interaction=nonstopmode",
		"-file-line-error",
		"-no-shell-escape",
	}
	if mainSubdir != "." && mainSubdir != "" {
		texArgs = append(texArgs, "-output-directory="+mainSubdir)
	}
	texArgs = append(texArgs, mainFile)

	cmdName, cmdArgs := r.buildSandboxedCommand(engine, texArgs, timeoutSec, cpuSec)
	cmd := exec.Command(cmdName, cmdArgs...)
	cmd.Dir = srcDir
	cmd.Env = cleanTexEnv(homeDir, texmfVarDir)
	configureCmdProcessGroup(cmd)

	var outBuf cappedBuffer
	outBuf.max = r.cfg.MaxLogBytes * 2
	cmd.Stdout = &outBuf
	cmd.Stderr = &outBuf

	exitCode, rssKB, cpuMs, wallTimedOut, diskKilled, err := r.runWatchedCmd(ctx, jobDir, cmd)
	if exitCode == 124 {
		wallTimedOut = true
	}
	return outBuf.buf.Bytes(), exitCode, rssKB, cpuMs, wallTimedOut, diskKilled, err
}

// runWatchedCmd runs cmd until it exits, ctx is canceled (wall timeout), or
// the total page-rounded size of regular files under jobDir exceeds
// cfg.PrlimitFSize. In the latter two cases the whole process group is
// killed. The disk watchdog
// complements RLIMIT_FSIZE, which only caps a single file: every job shares
// the /work tmpfs, so a payload writing many files below the per-file cap
// could otherwise fill the mount and starve concurrent jobs.
func (r *Runner) runWatchedCmd(ctx context.Context, jobDir string, cmd *exec.Cmd) (exitCode int, rssKB, cpuMs int64, wallTimedOut, diskKilled bool, waitErr error) {
	if err := cmd.Start(); err != nil {
		return -1, 0, 0, false, false, err
	}

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- cmd.Wait()
	}()

	var diskOverCh chan struct{}
	var stopWatchCh chan struct{}
	var watchDoneCh chan struct{}
	if r.cfg.PrlimitFSize > 0 {
		diskOverCh = make(chan struct{}, 1)
		stopWatchCh = make(chan struct{})
		watchDoneCh = make(chan struct{})
		go watchJobDiskUsage(jobDir, r.cfg.PrlimitFSize, stopWatchCh, diskOverCh, watchDoneCh)
	}

	select {
	case waitErr = <-doneCh:
		// Ensure no stray background process remains in the process group.
		killCmdProcessGroup(cmd)
		// The watchdog may have flagged overage just as the process exited.
		if diskOverCh != nil {
			select {
			case <-diskOverCh:
				diskKilled = true
			default:
			}
		}
	case <-ctx.Done():
		wallTimedOut = true
		killCmdProcessGroup(cmd)
		waitErr = <-doneCh
	case <-diskOverCh:
		diskKilled = true
		killCmdProcessGroup(cmd)
		waitErr = <-doneCh
	}
	if stopWatchCh != nil {
		close(stopWatchCh)
		// Join the watchdog so it never outlives this call: a lingering walk
		// would race with the caller removing jobDir, and anything the
		// watchdog did after cmd was reaped could hit a reused process group.
		<-watchDoneCh
	}

	rssKB = extractMaxRSSKB(cmd)
	cpuMs = extractCPUMs(cmd)
	exitCode = 0
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = -1
		}
	}
	return exitCode, rssKB, cpuMs, wallTimedOut, diskKilled, waitErr
}

// watchJobDiskUsage periodically sums the page-rounded sizes of all regular
// files under jobDir; once the total exceeds limit it signals over once and
// returns. It never kills the process group itself: only the caller, which
// owns cmd, may kill, so a kill can never fire after cmd was reaped and its
// pid handed to another process group. It closes done when it returns.
func watchJobDiskUsage(jobDir string, limit int64, stop <-chan struct{}, over chan<- struct{}, done chan<- struct{}) {
	ticker := time.NewTicker(diskUsageWatchInterval)
	defer ticker.Stop()
	defer close(done)
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			if jobDirUsageBytes(jobDir) > limit {
				select {
				case over <- struct{}{}:
				default:
				}
				return
			}
		}
	}
}

// jobDirUsageBytes sums the disk space the /work tmpfs charges for all regular
// files under dir: every non-empty file occupies at least one page, and sizes
// are rounded up to whole pages. Summing logical sizes instead would let a job
// create thousands of tiny files that exhaust the shared tmpfs while their
// logical total stays far below the cap. Entries that vanish mid-walk are
// skipped; the watchdog re-measures on the next tick.
func jobDirUsageBytes(dir string) int64 {
	page := int64(os.Getpagesize())
	var total int64
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if info, infoErr := d.Info(); infoErr == nil && info.Size() > 0 {
				total += (info.Size() + page - 1) / page * page
			}
		}
		return nil
	})
	return total
}

func (r *Runner) buildSandboxedCommand(engine string, texArgs []string, timeoutSec int, cpuSec int) (string, []string) {
	graceSec := int(r.cfg.KillGrace.Seconds())
	if graceSec < 1 {
		graceSec = 5
	}
	if cpuSec < 1 {
		cpuSec = 1
	}
	cpuArg := fmt.Sprintf("%d:%d", cpuSec, cpuSec+1)

	args := []string{
		"-k", strconv.Itoa(graceSec),
		strconv.Itoa(timeoutSec),
		"prlimit",
		"--as=" + strconv.FormatInt(r.cfg.PrlimitASBytes, 10),
		"--cpu=" + cpuArg,
		"--fsize=" + strconv.FormatInt(r.cfg.PrlimitFSize, 10),
		"--nproc=" + strconv.Itoa(r.cfg.PrlimitNProc),
		"--",
		engine,
	}
	args = append(args, texArgs...)
	return "timeout", args
}

func cleanTexEnv(homeDir, texmfVarDir string) []string {
	pathEnv := os.Getenv("PATH")
	if pathEnv == "" {
		pathEnv = "/usr/local/texlive/2025/bin/x86_64-linux:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	}
	return []string{
		"PATH=" + pathEnv,
		"HOME=" + homeDir,
		"TMPDIR=" + homeDir,
		"XDG_CACHE_HOME=" + homeDir,
		"TEXMFVAR=" + texmfVarDir,
		"openin_any=p",
		"openout_any=p",
		"shell_escape=f",
		"LC_ALL=C.UTF-8",
		"LANG=C.UTF-8",
	}
}

func classifyOutcome(wallTimedOut bool, exitCode int, err error, passCPUMs int64, passCPUSec int, outputText string) (string, string) {
	sigKind := extractTermSignalKind(err)
	if exitCode == 152 || sigKind == "sigxcpu" {
		return "cpu_limit", "cpu"
	}
	if exitCode == 153 || sigKind == "sigxfsz" {
		return "fsize_exceeded", "fsize"
	}
	if wallTimedOut || exitCode == 124 {
		return "wall_timeout", "wall"
	}
	if exitCode == 137 || sigKind == "sigkill" {
		if passCPUSec > 0 && passCPUMs >= int64(passCPUSec)*1000-250 {
			return "cpu_limit", "cpu"
		}
		if hasASLimitHint(outputText) {
			return "as_limit", "as"
		}
		return "wall_timeout", "wall"
	}
	if (err != nil || exitCode != 0) && hasASLimitHint(outputText) {
		return "as_limit", "as"
	}
	if sigKind == "sigterm" {
		return "wall_timeout", "wall"
	}
	if err != nil || exitCode != 0 {
		return "compile_error", ""
	}
	return "ok", ""
}

func hasASLimitHint(output string) bool {
	lower := strings.ToLower(output)
	return strings.Contains(lower, "cannot allocate memory") ||
		strings.Contains(lower, "out of memory") ||
		strings.Contains(lower, "memory exhausted") ||
		strings.Contains(lower, "bad_alloc") ||
		strings.Contains(lower, "failed to allocate")
}

func readSafeRegularPDF(srcDir, pdfPath string, maxPDFBytes int64) ([]byte, error) {
	if !isWithinDir(srcDir, pdfPath) {
		return nil, errors.New("pdf path escapes job directory")
	}
	info, err := os.Lstat(pdfPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("compilation did not produce a PDF file")
		}
		return nil, fmt.Errorf("stat compiled PDF: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, errors.New("compiled PDF is not a regular file")
	}
	if info.Size() == 0 {
		return nil, errors.New("compiled PDF is empty")
	}
	if info.Size() > maxPDFBytes {
		return nil, fmt.Errorf("%w: compiled PDF (%d bytes) exceeds %d byte limit", protocol.ErrPayloadTooLarge, info.Size(), maxPDFBytes)
	}
	data, err := os.ReadFile(pdfPath)
	if err != nil {
		return nil, fmt.Errorf("read compiled PDF: %w", err)
	}
	if int64(len(data)) > maxPDFBytes {
		return nil, fmt.Errorf("%w: compiled PDF exceeds %d byte limit", protocol.ErrPayloadTooLarge, maxPDFBytes)
	}
	return data, nil
}

func isWithinDir(base, target string) bool {
	absBase, err := filepath.Abs(base)
	if err != nil {
		return false
	}
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(absBase, absTarget)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func readCappedFile(p string, maxBytes int) string {
	f, err := os.Open(p)
	if err != nil {
		return ""
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	buf := make([]byte, maxBytes+1)
	n, _ := f.Read(buf)
	if n <= 0 {
		return ""
	}
	return string(buf[:n])
}

func truncateToMaxBytes(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	const notice = "\n... [log truncated] ...\n"
	if maxBytes <= len(notice) {
		return s[:maxBytes]
	}
	keep := maxBytes - len(notice)
	head := keep / 2
	tail := keep - head
	return s[:head] + notice + s[len(s)-tail:]
}

func appendCapped(dst *bytes.Buffer, src []byte, maxBytes int) {
	if dst.Len() >= maxBytes {
		return
	}
	rem := maxBytes - dst.Len()
	if len(src) > rem {
		dst.Write(src[:rem])
		return
	}
	dst.Write(src)
}

type cappedBuffer struct {
	buf bytes.Buffer
	max int
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	appendCapped(&c.buf, p, c.max)
	return len(p), nil
}

func firstErrorLine(output, fallback string) string {
	for _, raw := range strings.Split(strings.ReplaceAll(output, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(raw)
		if line != "" && (strings.HasPrefix(line, "!") || strings.Contains(strings.ToLower(line), "error") || strings.Contains(strings.ToLower(line), "killed")) {
			return line
		}
	}
	return fallback
}

func sanitizeJobID(id string) string {
	if id == "" {
		return ""
	}
	var b strings.Builder
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
			if b.Len() >= 24 {
				break
			}
		}
	}
	return b.String()
}

func newJobID() string {
	var raw [6]byte
	_, _ = rand.Read(raw[:])
	return hex.EncodeToString(raw[:])
}
