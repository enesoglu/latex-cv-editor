package api

import "net/http"

// handlePrivacy serves web/privacy.html, which is built with the editor so that
// both share one look and theme.
func (s *Server) handlePrivacy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	page := r.Clone(r.Context())
	page.URL.Path = privacyPage
	s.handleUI(w, page)
}
