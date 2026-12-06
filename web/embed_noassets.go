//go:build noassets

// Package web embeds the built web client (web/dist) into the Go binary. This build carries none:
// tests and tools that only need the API compile with -tags noassets and need no web build.
package web

import "io/fs"

// Dist returns an empty file system; the server then answers with a "web assets not built" page.
func Dist() fs.FS { return emptyFS{} }

type emptyFS struct{}

func (emptyFS) Open(name string) (fs.File, error) {
	return nil, &fs.PathError{Op: "open", Path: name, Err: fs.ErrNotExist}
}
