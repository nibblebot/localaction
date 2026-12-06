package server

import (
	"bytes"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
)

const notBuiltPage = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>LocalAction</title>
<p>Web assets not built. This binary was compiled with <code>-tags noassets</code>; build it with
<code>make build</code> to serve the app. The API under <code>/api/v1/</code> works.</p>
</html>
`

// static serves the web client: files from the assets FS, index.html for every other path (the
// client routes itself). Hashed /assets/* files are immutable; everything else revalidates.
func (s *Server) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.built {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = io.WriteString(w, notBuiltPage)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" || !s.serveAsset(w, r, name) {
		s.serveAsset(w, r, "index.html")
	}
}

// serveAsset serves one regular file and reports whether it existed.
func (s *Server) serveAsset(w http.ResponseWriter, r *http.Request, name string) bool {
	f, err := s.assets.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		return false
	}
	h := w.Header()
	if strings.HasPrefix(name, "assets/") {
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	switch ext := path.Ext(name); ext {
	case ".webmanifest":
		h.Set("Content-Type", "application/manifest+json")
	default:
		if ct := mime.TypeByExtension(ext); ct != "" {
			h.Set("Content-Type", ct)
		}
	}
	content, ok := f.(io.ReadSeeker)
	if !ok {
		data, err := io.ReadAll(f)
		if err != nil {
			return false
		}
		content = bytes.NewReader(data)
	}
	http.ServeContent(w, r, name, info.ModTime(), content)
	return true
}
