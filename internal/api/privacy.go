package api

import "net/http"

const privacyHTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Privacy — LaTeX CV Editor</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #18191c;
      --surface: #1e1f22;
      --border: #2f3238;
      --text: #dfe1e5;
      --muted: #8b949e;
      --accent: #4c8bf5;
    }
    body {
      margin: 0;
      padding: 32px 16px;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      line-height: 1.6;
    }
    main {
      max-width: 720px;
      margin: 0 auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 28px 32px;
    }
    h1 { margin-top: 0; font-size: 1.5rem; }
    h2 { font-size: 1.05rem; margin-top: 1.5rem; color: #fff; }
    p, li { color: var(--text); font-size: 0.95rem; }
    .muted { color: var(--muted); }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .back { display: inline-block; margin-top: 18px; font-weight: 500; }
  </style>
</head>
<body>
  <main>
    <h1>Privacy &amp; Data Handling</h1>
    <p class="muted">LaTeX CV Editor is designed to be stateless on the server and local-first in your browser.</p>

    <h2>1. Browser-Only Storage</h2>
    <p>Your CV projects, <code>.tex</code> source files, and uploaded images or assets are stored strictly in your browser&apos;s local <strong>IndexedDB</strong>. No account is required and there is no server-side database.</p>

    <h2>2. Ephemeral Compilation</h2>
    <p>When you click <strong>Recompile</strong> (or press <code>Ctrl+S</code>), your project files are sent to the compilation worker, written into a fresh temporary RAM-backed workspace (<code>tmpfs</code>), compiled inside an isolated container with no internet access, returned to your browser, and immediately deleted when the job completes or times out.</p>

    <h2>3. Minimal Operational Logs</h2>
    <p>Server logs record only operational metadata (job ID, LaTeX engine, duration, exit status, and byte/page counts) for reliability and abuse protection. The server does <strong>not</strong> log <code>.tex</code> contents, user asset filenames, or raw IP addresses (client IPs used for rate limiting are kept in memory with a per-process salted hash).</p>

    <a class="back" href="/">&larr; Back to Editor</a>
  </main>
</body>
</html>
`

func (s *Server) handlePrivacy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(privacyHTML))
}
