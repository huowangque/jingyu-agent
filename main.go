package main

import (
	"embed"
	"io/fs"
	"net/http"
	"time"
)

//go:embed all:dist
var bundle embed.FS

func assets() fs.FS {
	f, err := fs.Sub(bundle, "dist")
	if err != nil {
		panic(err)
	}
	return f
}

func newHTTPServer(handler http.Handler) *http.Server {
	return &http.Server{
		Handler: handler, ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 45 * time.Second,
		WriteTimeout: 5 * time.Minute, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32 << 10,
	}
}

func main() { launch() }
