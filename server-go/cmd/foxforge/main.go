// Command foxforge — FoxForge license server (Go port).
// Fail-closed boot, structured startup log — mirrors server/src/index.js.
package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/db"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/httpapi"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "[foxforge] FATAL: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load(true)
	if err != nil {
		return err
	}
	if cfg.Identity == nil || cfg.Identity.PrivateKeyPem == "" {
		return errors.New("server identity missing — refusing to boot (fail-closed)")
	}

	sdb, err := db.Open(cfg.DBPath)
	if err != nil {
		return err
	}
	defer sdb.Close()
	if err := db.Migrate(sdb); err != nil {
		return err
	}

	api, err := httpapi.New(cfg, sdb)
	if err != nil {
		return err
	}
	defer api.Stop()

	srv := &http.Server{
		Addr:              fmt.Sprintf("%s:%d", cfg.Host, cfg.Port),
		Handler:           api,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       5 * time.Second,
	}

	go func() {
		fmt.Printf("[foxforge] v1.0.0 · %s · Go %s\n", cfg.Mode, runtime.Version())
		fmt.Printf("[foxforge] listening on http://%s:%d\n", cfg.Host, cfg.Port)
		fmt.Println("[foxforge] landing → /  ·  docs → /docs/  ·  panel → /panel/  ·  health → /api/health")
		fmt.Printf("[foxforge] db → %s\n", cfg.DBPath)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintf(os.Stderr, "[foxforge] FATAL: %v\n", err)
			os.Exit(1)
		}
	}()

	// hard shutdown: SIGINT/SIGTERM → drain3s then force-exit (Node parity)
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh
	fmt.Printf("[foxforge] %s — shutting down\n", sig)

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "[foxforge] shutdown: %v\n", err)
	}
	return nil
}
