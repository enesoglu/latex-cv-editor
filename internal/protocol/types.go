package protocol

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"path"
	"strings"
	"unicode/utf8"
)

const (
	// DefaultMaxRequestBytes caps the total multipart request body at 10 MiB.
	DefaultMaxRequestBytes int64 = 10 << 20
	// DefaultMaxAssetBytes caps any single uploaded file at 5 MiB.
	DefaultMaxAssetBytes int64 = 5 << 20
	// DefaultMaxFiles caps the number of files per compile project.
	DefaultMaxFiles = 50
	// DefaultMaxPDFBytes caps the compiled PDF returned to clients at 10 MiB.
	DefaultMaxPDFBytes int64 = 10 << 20
	// DefaultMaxLogBytes caps the returned compile log at 200 KiB.
	DefaultMaxLogBytes = 200 << 10
)

const maxPathDepth = 4

// CompileError represents a single parsed LaTeX or engine error.
type CompileError struct {
	// File is the project file that Line counts in; empty when the error has no line there.
	File    string `json:"file,omitempty"`
	Line    int    `json:"line"`
	Message string `json:"message"`
}

// CompileResponse is returned by both worker /compile and api /api/compile.
type CompileResponse struct {
	OK         bool           `json:"ok"`
	JobID      string         `json:"jobId"`
	Engine     string         `json:"engine"`
	DurationMs int64          `json:"durationMs"`
	CPUMs      int64          `json:"cpuMs"`
	Pages      int            `json:"pages"`
	Passes     int            `json:"passes"`
	PeakRSSKB  int64          `json:"peakRssKb"`
	ExitReason string         `json:"exitReason"`
	RlimitType string         `json:"rlimitType,omitempty"`
	Errors     []CompileError `json:"errors"`
	LogTail    string         `json:"logTail"`
	FullLog    string         `json:"fullLog,omitempty"`
	PDFBase64  string         `json:"pdfBase64,omitempty"`
	PDFBytes   int64          `json:"pdfBytes,omitempty"`
}

// HealthResponse is returned by /livez and /healthz.
type HealthResponse struct {
	Status string            `json:"status"`
	Checks map[string]string `json:"checks"`
	// Version is the deployed commit SHA; only the api /healthz reports it.
	Version string `json:"version,omitempty"`
}

// ProjectFile represents one validated project file in memory.
type ProjectFile struct {
	Path string
	Data []byte
}

// CompileRequest holds a decoded and validated compilation payload.
type CompileRequest struct {
	JobID    string
	Engine   string
	MainFile string
	Files    []ProjectFile
}

// Limits configures payload validation limits.
type Limits struct {
	MaxRequestBytes int64
	MaxAssetBytes   int64
	MaxFiles        int
}

// DefaultLimits returns the standard payload limits from the deployment brief.
func DefaultLimits() Limits {
	return Limits{
		MaxRequestBytes: DefaultMaxRequestBytes,
		MaxAssetBytes:   DefaultMaxAssetBytes,
		MaxFiles:        DefaultMaxFiles,
	}
}

type manifestPayload struct {
	JobID    string   `json:"jobId,omitempty"`
	Engine   string   `json:"engine"`
	MainFile string   `json:"mainFile"`
	Paths    []string `json:"paths,omitempty"`
}

// ValidateEngine returns nil if engine is in the allowed whitelist ("pdflatex", "xelatex").
func ValidateEngine(engine string) error {
	switch engine {
	case "pdflatex", "xelatex":
		return nil
	default:
		return fmt.Errorf("unsupported engine %q (allowed: pdflatex, xelatex)", engine)
	}
}

// IsAllowedExtension reports whether ext (case-insensitive, with leading dot) is allowed.
func IsAllowedExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".tex", ".cls", ".sty", ".bib", ".png", ".jpg", ".jpeg", ".pdf":
		return true
	default:
		return false
	}
}

// IsTextExtension reports whether ext is a UTF-8 LaTeX text source extension.
func IsTextExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".tex", ".cls", ".sty", ".bib":
		return true
	default:
		return false
	}
}

// ValidateRelativePath ensures a project file path is safe, relative, non-dotfile, and uses an allowed extension.
func ValidateRelativePath(rel string) error {
	if rel == "" {
		return errors.New("file path must not be empty")
	}
	if strings.ContainsRune(rel, '\x00') {
		return errors.New("file path contains null byte")
	}
	if strings.Contains(rel, `\`) {
		return errors.New("file path must use forward slashes")
	}
	if strings.Contains(rel, ":") {
		return errors.New("file path must not contain drive letters or colons")
	}
	if strings.HasPrefix(rel, "/") || strings.HasSuffix(rel, "/") {
		return errors.New("file path must be relative without leading or trailing slash")
	}
	if strings.Contains(rel, "//") {
		return errors.New("file path must not contain empty segments")
	}

	segments := strings.Split(rel, "/")
	if len(segments) > maxPathDepth {
		return fmt.Errorf("file path depth %d exceeds maximum %d", len(segments), maxPathDepth)
	}
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, "..") {
			return fmt.Errorf("unsafe path segment %q", seg)
		}
		if strings.HasPrefix(seg, ".") {
			return fmt.Errorf("dotfiles and hidden directories are not allowed (%q)", seg)
		}
	}

	cleaned := path.Clean(rel)
	if cleaned != rel || cleaned == "." || strings.HasPrefix(cleaned, "..") {
		return fmt.Errorf("non-canonical relative path %q", rel)
	}

	base := segments[len(segments)-1]
	ext := path.Ext(base)
	if ext == "" || len(base) <= len(ext) {
		return fmt.Errorf("file %q must have a valid extension", rel)
	}
	if !IsAllowedExtension(ext) {
		return fmt.Errorf("disallowed file extension %q", ext)
	}
	return nil
}

// ValidateMainTexPath validates that mainFile is a safe relative .tex path.
func ValidateMainTexPath(mainFile string) error {
	if err := ValidateRelativePath(mainFile); err != nil {
		return fmt.Errorf("invalid mainFile: %w", err)
	}
	if !strings.EqualFold(path.Ext(mainFile), ".tex") {
		return fmt.Errorf("invalid mainFile %q: must end with .tex", mainFile)
	}
	return nil
}

// ValidateFileContent checks size limits, UTF-8 validity for text files, and magic bytes for binary assets.
func ValidateFileContent(rel string, data []byte, maxAssetBytes int64) error {
	if maxAssetBytes <= 0 {
		maxAssetBytes = DefaultMaxAssetBytes
	}
	if int64(len(data)) > maxAssetBytes {
		return fmt.Errorf("file %q exceeds %d byte limit", rel, maxAssetBytes)
	}

	ext := strings.ToLower(path.Ext(rel))
	switch ext {
	case ".tex", ".cls", ".sty", ".bib":
		if !utf8.Valid(data) {
			return fmt.Errorf("text source %q must be valid UTF-8", rel)
		}
	case ".png":
		pngMagic := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
		if !bytes.HasPrefix(data, pngMagic) {
			return fmt.Errorf("file %q is not a valid PNG (invalid header)", rel)
		}
	case ".jpg", ".jpeg":
		if len(data) < 3 || data[0] != 0xFF || data[1] != 0xD8 || data[2] != 0xFF {
			return fmt.Errorf("file %q is not a valid JPEG (invalid header)", rel)
		}
	case ".pdf":
		if !bytes.HasPrefix(data, []byte("%PDF-")) {
			return fmt.Errorf("file %q is not a valid PDF (invalid header)", rel)
		}
	default:
		return fmt.Errorf("unsupported file extension %q", ext)
	}
	return nil
}

// EncodeCompileMultipart serializes a CompileRequest as multipart/form-data.
func EncodeCompileMultipart(req CompileRequest) ([]byte, string, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)

	paths := make([]string, len(req.Files))
	for i, f := range req.Files {
		paths[i] = f.Path
	}
	manifestBytes, err := json.Marshal(manifestPayload{
		JobID:    req.JobID,
		Engine:   req.Engine,
		MainFile: req.MainFile,
		Paths:    paths,
	})
	if err != nil {
		return nil, "", fmt.Errorf("marshal manifest: %w", err)
	}
	if err := mw.WriteField("manifest", string(manifestBytes)); err != nil {
		return nil, "", fmt.Errorf("write manifest field: %w", err)
	}
	for _, f := range req.Files {
		part, err := mw.CreateFormFile("files", f.Path)
		if err != nil {
			return nil, "", fmt.Errorf("create form file: %w", err)
		}
		if _, err := part.Write(f.Data); err != nil {
			return nil, "", fmt.Errorf("write form file: %w", err)
		}
	}
	if err := mw.Close(); err != nil {
		return nil, "", fmt.Errorf("close multipart writer: %w", err)
	}
	return buf.Bytes(), mw.FormDataContentType(), nil
}

// ErrPayloadTooLarge indicates that the request or a file exceeded size limits.
var ErrPayloadTooLarge = errors.New("payload exceeds size limit")

// ParseCompileMultipart parses and validates a multipart/form-data compile request.
func ParseCompileMultipart(r *http.Request, limits Limits) (CompileRequest, error) {
	if limits.MaxRequestBytes <= 0 {
		limits.MaxRequestBytes = DefaultMaxRequestBytes
	}
	if limits.MaxAssetBytes <= 0 {
		limits.MaxAssetBytes = DefaultMaxAssetBytes
	}
	if limits.MaxFiles <= 0 {
		limits.MaxFiles = DefaultMaxFiles
	}

	if r.ContentLength > limits.MaxRequestBytes {
		return CompileRequest{}, fmt.Errorf("%w: request exceeds %d bytes", ErrPayloadTooLarge, limits.MaxRequestBytes)
	}

	limited := io.LimitReader(r.Body, limits.MaxRequestBytes+1)
	rawBody, err := io.ReadAll(limited)
	if err != nil {
		return CompileRequest{}, fmt.Errorf("read request body: %w", err)
	}
	if int64(len(rawBody)) > limits.MaxRequestBytes {
		return CompileRequest{}, fmt.Errorf("%w: request exceeds %d bytes", ErrPayloadTooLarge, limits.MaxRequestBytes)
	}

	mr, err := multipartReaderFromContentType(r.Header.Get("Content-Type"), bytes.NewReader(rawBody))
	if err != nil {
		return CompileRequest{}, err
	}

	var manifest manifestPayload
	var hasManifest bool
	var fallbackEngine string
	var fallbackMain string
	type rawPart struct {
		filename string
		data     []byte
	}
	var rawParts []rawPart

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return CompileRequest{}, fmt.Errorf("invalid multipart payload: %w", err)
		}

		name := part.FormName()
		switch name {
		case "manifest":
			data, err := io.ReadAll(io.LimitReader(part, 1<<20))
			_ = part.Close()
			if err != nil {
				return CompileRequest{}, fmt.Errorf("read manifest: %w", err)
			}
			if err := json.Unmarshal(data, &manifest); err != nil {
				return CompileRequest{}, fmt.Errorf("invalid manifest JSON: %w", err)
			}
			hasManifest = true
		case "engine":
			data, err := io.ReadAll(io.LimitReader(part, 64))
			_ = part.Close()
			if err != nil {
				return CompileRequest{}, fmt.Errorf("read engine: %w", err)
			}
			fallbackEngine = strings.TrimSpace(string(data))
		case "mainFile":
			data, err := io.ReadAll(io.LimitReader(part, 512))
			_ = part.Close()
			if err != nil {
				return CompileRequest{}, fmt.Errorf("read mainFile: %w", err)
			}
			fallbackMain = strings.TrimSpace(string(data))
		case "files", "file":
			if len(rawParts) >= limits.MaxFiles {
				_ = part.Close()
				return CompileRequest{}, fmt.Errorf("too many files (max %d)", limits.MaxFiles)
			}
			data, err := io.ReadAll(io.LimitReader(part, limits.MaxAssetBytes+1))
			fname := part.FileName()
			_ = part.Close()
			if err != nil {
				return CompileRequest{}, fmt.Errorf("read file part: %w", err)
			}
			if int64(len(data)) > limits.MaxAssetBytes {
				return CompileRequest{}, fmt.Errorf("%w: file exceeds %d byte limit", ErrPayloadTooLarge, limits.MaxAssetBytes)
			}
			rawParts = append(rawParts, rawPart{filename: fname, data: data})
		default:
			_ = part.Close()
		}
	}

	if !hasManifest {
		manifest.Engine = fallbackEngine
		manifest.MainFile = fallbackMain
	} else {
		if manifest.Engine == "" {
			manifest.Engine = fallbackEngine
		}
		if manifest.MainFile == "" {
			manifest.MainFile = fallbackMain
		}
	}

	if err := ValidateEngine(manifest.Engine); err != nil {
		return CompileRequest{}, err
	}
	if err := ValidateMainTexPath(manifest.MainFile); err != nil {
		return CompileRequest{}, err
	}
	if len(rawParts) == 0 {
		return CompileRequest{}, errors.New("at least one file must be provided")
	}
	if len(manifest.Paths) > 0 && len(manifest.Paths) != len(rawParts) {
		return CompileRequest{}, errors.New("manifest paths count does not match uploaded files")
	}

	seenPaths := make(map[string]struct{}, len(rawParts))
	files := make([]ProjectFile, 0, len(rawParts))
	hasMain := false
	for i, rp := range rawParts {
		rel := rp.filename
		if len(manifest.Paths) > 0 {
			rel = manifest.Paths[i]
		}
		if err := ValidateRelativePath(rel); err != nil {
			return CompileRequest{}, err
		}
		if _, dup := seenPaths[rel]; dup {
			return CompileRequest{}, fmt.Errorf("duplicate file path %q", rel)
		}
		seenPaths[rel] = struct{}{}

		if err := ValidateFileContent(rel, rp.data, limits.MaxAssetBytes); err != nil {
			if int64(len(rp.data)) > limits.MaxAssetBytes {
				return CompileRequest{}, fmt.Errorf("%w: %v", ErrPayloadTooLarge, err)
			}
			return CompileRequest{}, err
		}
		if rel == manifest.MainFile {
			hasMain = true
		}
		files = append(files, ProjectFile{Path: rel, Data: rp.data})
	}

	if !hasMain {
		return CompileRequest{}, fmt.Errorf("mainFile %q was not included in uploaded files", manifest.MainFile)
	}

	return CompileRequest{
		JobID:    manifest.JobID,
		Engine:   manifest.Engine,
		MainFile: manifest.MainFile,
		Files:    files,
	}, nil
}

func multipartReaderFromContentType(contentType string, r io.Reader) (*multipart.Reader, error) {
	if contentType == "" {
		return nil, errors.New("missing Content-Type header")
	}
	const prefix = "boundary="
	idx := strings.Index(strings.ToLower(contentType), prefix)
	if idx == -1 || !strings.Contains(strings.ToLower(contentType), "multipart/form-data") {
		return nil, errors.New("Content-Type must be multipart/form-data with boundary")
	}
	rest := contentType[idx+len(prefix):]
	if semi := strings.IndexByte(rest, ';'); semi >= 0 {
		rest = rest[:semi]
	}
	boundary := strings.Trim(strings.TrimSpace(rest), `"`)
	if boundary == "" {
		return nil, errors.New("missing multipart boundary")
	}
	return multipart.NewReader(r, boundary), nil
}
