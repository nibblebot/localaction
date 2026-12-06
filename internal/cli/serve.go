package cli

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nibblebot/localaction/internal/server"
	"github.com/nibblebot/localaction/internal/store"
	"github.com/nibblebot/localaction/internal/version"
)

// DefaultAddr is where `serve` listens without --addr.
const DefaultAddr = "127.0.0.1:7380"

const shutdownGrace = 10 * time.Second

// DataDir is $XDG_DATA_HOME/localaction, falling back to ~/.local/share/localaction.
func DataDir(getenv func(string) string) (string, error) {
	if xdg := getenv("XDG_DATA_HOME"); filepath.IsAbs(xdg) {
		return filepath.Join(xdg, "localaction"), nil
	}
	home := getenv("HOME")
	if home == "" {
		return "", errors.New("neither XDG_DATA_HOME nor HOME is set; pass --db")
	}
	return filepath.Join(home, ".local", "share", "localaction"), nil
}

// resolveToken picks --token, else LOCALACTION_TOKEN, else the token file, creating it (32 random
// bytes, hex, mode 0600) when missing.
func resolveToken(flagToken, envToken, file string) (string, error) {
	switch {
	case flagToken != "":
		return flagToken, nil
	case envToken != "":
		return envToken, nil
	}
	data, err := os.ReadFile(file)
	if err == nil {
		token := strings.TrimSpace(string(data))
		if token == "" {
			return "", fmt.Errorf("token file %s is empty", file)
		}
		return token, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	token := hex.EncodeToString(b[:])
	f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", fmt.Errorf("create token file: %w", err)
	}
	if _, err := f.WriteString(token + "\n"); err != nil {
		f.Close()
		return "", err
	}
	return token, f.Close()
}

func runServe(ctx context.Context, env *Env, args []string) int {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(env.Stderr)
	addr := flags.String("addr", DefaultAddr, "listen address HOST:PORT; port 0 picks a free port")
	dbPath := flags.String("db", "", "SQLite database (default <data dir>/localaction.sqlite)")
	tokenFlag := flags.String("token", "", "bearer token (default $LOCALACTION_TOKEN, else <db dir>/token)")
	if err := flags.Parse(args); err != nil {
		return exitUsage
	}
	if flags.NArg() > 0 {
		fmt.Fprintf(env.Stderr, "localaction: serve takes no arguments, got %q\n", flags.Args())
		return exitUsage
	}
	log := slog.New(slog.NewTextHandler(env.Stderr, nil))
	fail := func(err error) int {
		log.Error("serve", "err", err)
		return exitInternal
	}

	path := *dbPath
	if path == "" {
		dir, err := DataDir(env.Getenv)
		if err != nil {
			return fail(err)
		}
		path = filepath.Join(dir, "localaction.sqlite")
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fail(err)
	}
	token, err := resolveToken(*tokenFlag, env.Getenv("LOCALACTION_TOKEN"), filepath.Join(dir, "token"))
	if err != nil {
		return fail(err)
	}
	st, err := store.Open(ctx, path)
	if err != nil {
		return fail(err)
	}
	defer st.Close()
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		return fail(err)
	}

	api := server.New(server.Config{Store: st, Token: token, Assets: env.Assets, Logger: log})
	srv := &http.Server{
		Handler:           api,
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	srv.RegisterOnShutdown(api.Close)
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()

	base := "http://" + ln.Addr().String() + "/"
	fmt.Fprintf(env.Stdout, "listening %s\n", base)
	fmt.Fprintf(env.Stdout, "open %s#token=%s\n", base, token)
	log.Info("serving", "version", version.String(), "db", path, "schema_version", st.Version())

	select {
	case err := <-served:
		return fail(err)
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return fail(err)
	}
	log.Info("stopped")
	return exitOK
}

func runVersion(_ context.Context, env *Env, args []string) int {
	if len(args) > 0 {
		fmt.Fprintln(env.Stderr, "localaction: version takes no arguments")
		return exitUsage
	}
	fmt.Fprintln(env.Stdout, "localaction", version.String())
	return exitOK
}
