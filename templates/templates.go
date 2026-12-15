package templates

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
)

//go:embed manifest.json */*
var embeddedFS embed.FS

// FileSpec maps a project-relative path to an embedded file.
type FileSpec struct {
	Path string `json:"path"`
	File string `json:"file"`
}

// ManifestEntry describes a bundled CV template from manifest.json.
type ManifestEntry struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	Description   string     `json:"description"`
	DefaultEngine string     `json:"defaultEngine"`
	MainFile      string     `json:"mainFile"`
	Files         []FileSpec `json:"files"`
}

// TemplateFile holds a resolved template file's path and content.
type TemplateFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// Template is a fully loaded bundled CV template ready to serve or compile.
type Template struct {
	ID            string         `json:"id"`
	Name          string         `json:"name"`
	Description   string         `json:"description"`
	DefaultEngine string         `json:"defaultEngine"`
	MainFile      string         `json:"mainFile"`
	Files         []TemplateFile `json:"files"`
}

// LoadAll reads and returns all bundled CV templates from the embedded filesystem.
func LoadAll() ([]Template, error) {
	rawManifest, err := fs.ReadFile(embeddedFS, "manifest.json")
	if err != nil {
		return nil, fmt.Errorf("read template manifest: %w", err)
	}

	var entries []ManifestEntry
	if err := json.Unmarshal(rawManifest, &entries); err != nil {
		return nil, fmt.Errorf("parse template manifest: %w", err)
	}

	result := make([]Template, 0, len(entries))
	for _, entry := range entries {
		files := make([]TemplateFile, 0, len(entry.Files))
		for _, spec := range entry.Files {
			data, err := fs.ReadFile(embeddedFS, spec.File)
			if err != nil {
				return nil, fmt.Errorf("read template %q file %q: %w", entry.ID, spec.File, err)
			}
			files = append(files, TemplateFile{
				Path:    spec.Path,
				Content: string(data),
			})
		}
		result = append(result, Template{
			ID:            entry.ID,
			Name:          entry.Name,
			Description:   entry.Description,
			DefaultEngine: entry.DefaultEngine,
			MainFile:      entry.MainFile,
			Files:         files,
		})
	}
	return result, nil
}
