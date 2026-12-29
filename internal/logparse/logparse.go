package logparse

import (
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

var (
	reOutputPages   = regexp.MustCompile(`Output written on .+?\((\d+)\s+page`)
	reFileLineError = regexp.MustCompile(`^(\.?/[^:]+):(\d+):\s+(.+)$`)
	rePDFPageObj    = regexp.MustCompile(`/Type\s*/Page(?:\b|[^s])`)
)

// ParsePages extracts the compiled page count from a TeX log ("Output written on ... (N page").
func ParsePages(logText string) int {
	matches := reOutputPages.FindAllStringSubmatch(logText, -1)
	if len(matches) == 0 {
		return 0
	}
	last := matches[len(matches)-1]
	n, err := strconv.Atoi(last[1])
	if err != nil {
		return 0
	}
	return n
}

// CountPDFPages is a lightweight standard-library fallback for PDFs whose engine log
// omits the TeX "Output written on ..." summary line.
func CountPDFPages(pdfPath string) int {
	data, err := os.ReadFile(pdfPath)
	if err != nil {
		return 0
	}
	return len(rePDFPageObj.FindAllIndex(data, -1))
}

// NeedsRerun inspects a LaTeX log and reports whether a second pass is needed
// for cross-references, page counts (lastpage), or PDF outlines.
func NeedsRerun(logText string) bool {
	lower := strings.ToLower(logText)
	return strings.Contains(lower, "rerun to get cross-references right") ||
		strings.Contains(lower, "label(s) may have changed") ||
		strings.Contains(lower, "rerun to get outlines right") ||
		strings.Contains(lower, "there were undefined references")
}

// ParseErrors extracts errors from the log of an engine run with -file-line-error:
// `file:line: message`, or `! message` when TeX has no file to name. Only an error
// in a project source file keeps its line. "Emergency stop" and "Fatal error
// occurred" only follow from other errors, so they are left out when there are any.
func ParseErrors(logText string) []protocol.CompileError {
	errs := make([]protocol.CompileError, 0)
	var followUps []protocol.CompileError
	seen := make(map[protocol.CompileError]struct{})

	for _, line := range strings.Split(logText, "\n") {
		line = strings.TrimSpace(line)
		var e protocol.CompileError
		if msg, ok := strings.CutPrefix(line, "! "); ok {
			e.Message = strings.TrimSpace(msg)
		} else if m := reFileLineError.FindStringSubmatch(line); m != nil {
			e.Message = m[3]
			// TeX prints project files relative to the job directory and its own files as absolute paths.
			if file, ok := strings.CutPrefix(m[1], "./"); ok && protocol.IsTextExtension(path.Ext(file)) {
				e.File = file
				e.Line, _ = strconv.Atoi(m[2])
			}
		} else {
			continue
		}

		if _, ok := seen[e]; ok {
			continue
		}
		seen[e] = struct{}{}
		if strings.HasPrefix(e.Message, "Emergency stop") || strings.HasPrefix(e.Message, "==> Fatal error occurred") {
			followUps = append(followUps, e)
		} else {
			errs = append(errs, e)
		}
	}

	if len(errs) == 0 && len(followUps) > 0 {
		return followUps[:1]
	}
	return errs
}

// TailLines returns up to maxLines trailing lines from text, capped to maxBytes.
func TailLines(text string, maxLines int, maxBytes int) string {
	normalized := strings.ReplaceAll(text, "\r\n", "\n")
	normalized = strings.TrimRight(normalized, "\n")
	if normalized == "" {
		return ""
	}
	lines := strings.Split(normalized, "\n")
	if maxLines > 0 && len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	out := strings.Join(lines, "\n")
	if maxBytes > 0 && len(out) > maxBytes {
		out = out[len(out)-maxBytes:]
		if idx := strings.IndexByte(out, '\n'); idx >= 0 && idx+1 < len(out) {
			out = out[idx+1:]
		}
	}
	return out
}
