package protocol

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestValidateRelativePath(t *testing.T) {
	valid := []string{
		"main.tex",
		"sections/experience.tex",
		"assets/photo.png",
		"assets/avatar.jpg",
		"assets/portfolio.pdf",
		"styles/custom.sty",
		"classes/resume.cls",
		"refs.bib",
	}
	for _, p := range valid {
		if err := ValidateRelativePath(p); err != nil {
			t.Errorf("ValidateRelativePath(%q) unexpected error: %v", p, err)
		}
	}

	invalid := []string{
		"",
		"/",
		"/etc/passwd",
		`\etc\passwd`,
		`a\b.tex`,
		"C:main.tex",
		"../secret.tex",
		"sections/../../secret.tex",
		"foo..bar/main.tex",
		".env",
		".hidden.tex",
		".git/config",
		"assets/.DS_Store",
		"assets//photo.png",
		"sections/",
		"a/b/c/d/e/main.tex",
		"script.sh",
		"binary.exe",
		"main.tex\x00.png",
	}
	for _, p := range invalid {
		if err := ValidateRelativePath(p); err == nil {
			t.Errorf("ValidateRelativePath(%q) expected error, got nil", p)
		}
	}
}

func TestValidateFileContentMagicBytes(t *testing.T) {
	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00}
	if err := ValidateFileContent("photo.png", pngBytes, DefaultMaxAssetBytes); err != nil {
		t.Fatalf("valid png rejected: %v", err)
	}
	if err := ValidateFileContent("photo.png", []byte("not-a-png"), DefaultMaxAssetBytes); err == nil {
		t.Fatal("fake png accepted")
	}

	jpgBytes := []byte{0xFF, 0xD8, 0xFF, 0xE0}
	if err := ValidateFileContent("photo.jpg", jpgBytes, DefaultMaxAssetBytes); err != nil {
		t.Fatalf("valid jpg rejected: %v", err)
	}
	if err := ValidateFileContent("photo.jpeg", []byte("JFIF"), DefaultMaxAssetBytes); err == nil {
		t.Fatal("fake jpeg accepted")
	}

	if err := ValidateFileContent("doc.pdf", []byte("%PDF-1.7\n"), DefaultMaxAssetBytes); err != nil {
		t.Fatalf("valid pdf rejected: %v", err)
	}
	if err := ValidateFileContent("doc.pdf", []byte("<html>"), DefaultMaxAssetBytes); err == nil {
		t.Fatal("fake pdf accepted")
	}

	if err := ValidateFileContent("main.tex", []byte{0xff, 0xfe, 0x00}, DefaultMaxAssetBytes); err == nil {
		t.Fatal("invalid utf8 tex accepted")
	}
}

func TestMultipartRoundTripAndLimits(t *testing.T) {
	reqPayload := CompileRequest{
		JobID:    "job-123",
		Engine:   "pdflatex",
		MainFile: "main.tex",
		Files: []ProjectFile{
			{Path: "main.tex", Data: []byte(`\documentclass{article}\begin{document}Hi\end{document}`)},
			{Path: "assets/photo.png", Data: []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 1, 2}},
		},
	}

	body, ct, err := EncodeCompileMultipart(reqPayload)
	if err != nil {
		t.Fatalf("EncodeCompileMultipart: %v", err)
	}

	httpReq := httptest.NewRequest(http.MethodPost, "/compile", bytes.NewReader(body))
	httpReq.Header.Set("Content-Type", ct)

	parsed, err := ParseCompileMultipart(httpReq, DefaultLimits())
	if err != nil {
		t.Fatalf("ParseCompileMultipart: %v", err)
	}
	if parsed.Engine != "pdflatex" || parsed.MainFile != "main.tex" || len(parsed.Files) != 2 {
		t.Fatalf("unexpected parsed request: %+v", parsed)
	}
	if parsed.Files[1].Path != "assets/photo.png" {
		t.Fatalf("expected nested relative path assets/photo.png, got %q", parsed.Files[1].Path)
	}

	// Oversized request rejected with ErrPayloadTooLarge
	oversizedReq := httptest.NewRequest(http.MethodPost, "/compile", bytes.NewReader(body))
	oversizedReq.Header.Set("Content-Type", ct)
	_, err = ParseCompileMultipart(oversizedReq, Limits{
		MaxRequestBytes: 32,
		MaxAssetBytes:   DefaultMaxAssetBytes,
		MaxFiles:        DefaultMaxFiles,
	})
	if !errors.Is(err, ErrPayloadTooLarge) {
		t.Fatalf("expected ErrPayloadTooLarge, got %v", err)
	}

	// Too many files rejected
	manyFiles := make([]ProjectFile, 5)
	for i := range manyFiles {
		manyFiles[i] = ProjectFile{
			Path: strings.ReplaceAll("fX.tex", "X", string(rune('a'+i))),
			Data: []byte("ok"),
		}
	}
	bodyMany, ctMany, err := EncodeCompileMultipart(CompileRequest{
		Engine:   "pdflatex",
		MainFile: "fa.tex",
		Files:    manyFiles,
	})
	if err != nil {
		t.Fatalf("encode many: %v", err)
	}
	manyReq := httptest.NewRequest(http.MethodPost, "/compile", bytes.NewReader(bodyMany))
	manyReq.Header.Set("Content-Type", ctMany)
	_, err = ParseCompileMultipart(manyReq, Limits{
		MaxRequestBytes: DefaultMaxRequestBytes,
		MaxAssetBytes:   DefaultMaxAssetBytes,
		MaxFiles:        3,
	})
	if err == nil {
		t.Fatal("expected error when file count exceeds MaxFiles")
	}
}
