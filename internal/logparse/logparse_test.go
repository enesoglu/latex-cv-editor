package logparse

import (
	"slices"
	"testing"

	"github.com/enesoglu/latex-cv-editor/internal/protocol"
)

func TestParsePages(t *testing.T) {
	cases := []struct {
		name string
		log  string
		want int
	}{
		{
			name: "single page",
			log:  "Output written on main.pdf (1 page).\nTranscript written on main.log.",
			want: 1,
		},
		{
			name: "multi page with byte size",
			log:  "Output written on resume.pdf (2 pages, 12345 bytes).",
			want: 2,
		},
		{
			name: "missing",
			log:  "! Emergency stop.",
			want: 0,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ParsePages(tc.log); got != tc.want {
				t.Fatalf("ParsePages() = %d, want %d", got, tc.want)
			}
		})
	}
}

// The logs are cut from real TeX Live 2025 runs with -file-line-error.
func TestParseErrors(t *testing.T) {
	const fontspec = "/usr/local/texlive/2025/texmf-dist/tex/latex/fontspec/fontspec.sty:101: "
	cases := []struct {
		name string
		log  string
		want []protocol.CompileError
	}{
		{
			name: "inside a package file",
			log: fontspec + `Fatal Package fontspec Error: The fontspec package requires either XeTeX or
(fontspec)                      LuaTeX.

l.101 \msg_fatal:nn {fontspec} {cannot-use-pdftex}

` + fontspec + `Emergency stop.
<read *>

l.101 \msg_fatal:nn {fontspec} {cannot-use-pdftex}
` + fontspec + ` ==> Fatal error occurred, no output PDF file produced!
`,
			want: []protocol.CompileError{
				{Message: "Fatal Package fontspec Error: The fontspec package requires either XeTeX or"},
			},
		},
		{
			name: "in main.tex",
			log: `./main.tex:4: Undefined control sequence.
l.4 \badcommand
                here
./main.tex:9: Missing $ inserted.
`,
			want: []protocol.CompileError{
				{File: "main.tex", Line: 4, Message: "Undefined control sequence."},
				{File: "main.tex", Line: 9, Message: "Missing $ inserted."},
			},
		},
		{
			name: "in an included .tex",
			log: `(./sections/exp.tex
./sections/exp.tex:2: Undefined control sequence.
l.2 \badinner
`,
			want: []protocol.CompileError{
				{File: "sections/exp.tex", Line: 2, Message: "Undefined control sequence."},
			},
		},
		{
			name: "in a generated file",
			log:  "./main.aux:3: Undefined control sequence.\n",
			want: []protocol.CompileError{{Message: "Undefined control sequence."}},
		},
		{
			name: "missing package",
			log: "! LaTeX Error: File `nosuchpkg.sty' not found.\n" + `
Enter file name:
./main.tex:3: Emergency stop.
<read *>

l.3 \begin
          {document}^^M
./main.tex:3:  ==> Fatal error occurred, no output PDF file produced!
`,
			want: []protocol.CompileError{{Message: "LaTeX Error: File `nosuchpkg.sty' not found."}},
		},
		{
			name: "nothing but follow-up lines",
			log: `! Emergency stop.
<*> main.tex

*** (job aborted, no legal \end found)

!  ==> Fatal error occurred, no output PDF file produced!
`,
			want: []protocol.CompileError{{Message: "Emergency stop."}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ParseErrors(tc.log); !slices.Equal(got, tc.want) {
				t.Fatalf("ParseErrors() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestNeedsRerun(t *testing.T) {
	if !NeedsRerun("LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.") {
		t.Fatal("expected NeedsRerun to be true")
	}
	if NeedsRerun("Output written on main.pdf (1 page).") {
		t.Fatal("expected NeedsRerun to be false")
	}
}

func TestTailLines(t *testing.T) {
	input := "line1\nline2\nline3\nline4\n"
	if got := TailLines(input, 2, 1024); got != "line3\nline4" {
		t.Fatalf("unexpected TailLines: %q", got)
	}
}
