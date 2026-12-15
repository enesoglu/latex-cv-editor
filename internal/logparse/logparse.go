package logparse

import (
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

var (
	reOutputPages   = regexp.MustCompile(`Output written on .+?\((\d+)\s+page`)
	reLineNum       = regexp.MustCompile(`^l\.(\d+)\b`)
	reFileLineError = regexp.MustCompile(`^([^:\s][^:]*\.tex):(\d+):\s+(.+)$`)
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

// ParseErrors extracts TeX `! ...` errors with their `l.<line>` line numbers
// and `file.tex:line: message` errors.
func ParseErrors(logText string) []protocol.CompileError {
	normalized := strings.ReplaceAll(logText, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")

	errs := make([]protocol.CompileError, 0)
	seen := make(map[string]struct{})

	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if strings.HasPrefix(trimmed, "! ") {
			msg := strings.TrimSpace(strings.TrimPrefix(trimmed, "! "))
			lineNum := 0
			for j := i + 1; j < len(lines) && j <= i+25; j++ {
				next := strings.TrimSpace(lines[j])
				if strings.HasPrefix(next, "! ") {
					break
				}
				if m := reLineNum.FindStringSubmatch(next); m != nil {
					if n, err := strconv.Atoi(m[1]); err == nil {
						lineNum = n
						break
					}
				}
			}
			key := strconv.Itoa(lineNum) + ":" + msg
			if _, ok := seen[key]; !ok {
				seen[key] = struct{}{}
				errs = append(errs, protocol.CompileError{Line: lineNum, Message: msg})
			}
			continue
		}

		if m := reFileLineError.FindStringSubmatch(trimmed); m != nil {
			lineNum, err := strconv.Atoi(m[2])
			if err != nil {
				lineNum = 0
			}
			msg := strings.TrimSpace(m[3])
			key := strconv.Itoa(lineNum) + ":" + msg
			if _, ok := seen[key]; !ok {
				seen[key] = struct{}{}
				errs = append(errs, protocol.CompileError{Line: lineNum, Message: msg})
			}
		}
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
