package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/builds"
)

/* ── POST /api/builds · GET /api/builds/:id · GET /api/builds/:id/artifact
   (Node routes/builds.js parity — auth + per-IP 'bld' rate guard).       */

func (s *Server) registerBuilds() {
	s.mux.Handle("/api/builds", wrap(s.authGuard(s.rateAdminGuard("bld", s.handleBuilds))))
	s.mux.Handle("/api/builds/", wrap(s.authGuard(s.rateAdminGuard("bld", s.handleBuildSub))))
}

func (s *Server) handleBuilds(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	var body struct {
		Slug   string `json:"slug"`
		Lang   string `json:"lang"`
		Source string `json:"source"`
	}
	if err := json.Unmarshal(Body(r), &body); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	res, err := s.Builds.Enqueue(body.Slug, body.Lang, body.Source)
	if err != nil {
		var berr *builds.Err
		if errors.As(err, &berr) {
			if berr.Code == "QUEUE_FULL" {
				return &SrvError{Code: "QUEUE_FULL", Status: http.StatusTooManyRequests,
					RetryAfter: "5", cause: err}
			}
			return errf(berr.Code, http.StatusBadRequest, err)
		}
		return err
	}
	writeJSON(w, http.StatusCreated, res)
	return nil
}

func (s *Server) handleBuildSub(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	rest := strings.TrimPrefix(r.URL.Path, "/api/builds/")
	if rest == "" || strings.Contains(rest, "..") {
		notFound(w, r)
		return nil
	}
	parts := strings.Split(rest, "/")
	id := parts[0]

	// GET /api/builds/:id — view (no filesystem paths, Node parity)
	if len(parts) == 1 {
		view := s.Builds.Get(id)
		if view == nil {
			return errf("NOT_FOUND", http.StatusNotFound, errors.New("build not found"))
		}
		writeJSON(w, http.StatusOK, view)
		return nil
	}

	// GET /api/builds/:id/artifact — finished artifact download
	if len(parts) == 2 && parts[1] == "artifact" {
		return s.serveBuildArtifact(w, r, id)
	}
	notFound(w, r)
	return nil
}

// serveBuildArtifact — attachment download of a finished build. Files serve
// as-is; engine output directories (js/go/rust `out` is a dist folder) are
// zipped in memory so the endpoint always yields a real payload.
func (s *Server) serveBuildArtifact(w http.ResponseWriter, r *http.Request, id string) error {
	path := s.Builds.ArtifactPath(id)
	if path == "" {
		return errf("NOT_FOUND", http.StatusNotFound, errors.New("no artifact"))
	}
	fi, err := os.Stat(path)
	if err != nil {
		return errf("NOT_FOUND", http.StatusNotFound, errors.New("no artifact"))
	}
	if !fi.IsDir() {
		serveAttachment(w, r, path, id+filepath.Ext(path))
		return nil
	}
	zipBytes, err := zipDir(path)
	if err != nil {
		return errf("INTERNAL", http.StatusInternalServerError, err)
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+id+`.zip"`)
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(zipBytes)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(zipBytes)
	return nil
}

func serveAttachment(w http.ResponseWriter, r *http.Request, path, name string) {
	ct := mime.TypeByExtension(filepath.Ext(path))
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	http.ServeFile(w, r, path)
}

// zipDir — in-memory zip of an engine output directory (sorted walk).
func zipDir(dir string) ([]byte, error) {
	var files []string
	err := filepath.Walk(dir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if !info.IsDir() {
			files = append(files, p)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, p := range files {
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return nil, err
		}
		w, err := zw.Create(filepath.ToSlash(rel))
		if err != nil {
			return nil, err
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		if _, err := w.Write(data); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
