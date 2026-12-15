package logparse

import "testing"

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

func TestParseErrors(t *testing.T) {
	texLog := `
! Undefined control sequence.
l.42 \badcommand
                {arg}
?
! Missing $ inserted.
<inserted text>
                $
l.107 \cventry{2024}{Role}{Co}
! Emergency stop.
`
	errs := ParseErrors(texLog)
	if len(errs) != 3 {
		t.Fatalf("expected 3 errors, got %d: %+v", len(errs), errs)
	}
	if errs[0].Line != 42 || errs[0].Message != "Undefined control sequence." {
		t.Fatalf("unexpected first error: %+v", errs[0])
	}
	if errs[1].Line != 107 || errs[1].Message != "Missing $ inserted." {
		t.Fatalf("unexpected second error: %+v", errs[1])
	}
	if errs[2].Line != 0 || errs[2].Message != "Emergency stop." {
		t.Fatalf("unexpected third error: %+v", errs[2])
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
