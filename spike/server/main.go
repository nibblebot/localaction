// Command localaction-spike is a throwaway prototype of the v2 sync protocol: commands up,
// row changes down, over one SQLite file.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:0", "listen address; port 0 lets the OS pick")
	dbPath := flag.String("db", "", "SQLite file (required; never a real data file)")
	exitOnEOF := flag.Bool("exit-on-stdin-eof", false, "exit when stdin closes (owner watchdog)")
	flag.Parse()
	token := os.Getenv("SPIKE_TOKEN")
	if *dbPath == "" || token == "" {
		fmt.Fprintln(os.Stderr, "usage: SPIKE_TOKEN=... localaction-spike --db PATH [--addr HOST:PORT]")
		os.Exit(2)
	}

	store, err := Open(*dbPath)
	if err != nil {
		log.Fatal(err)
	}
	defer store.Close()
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Handler:           (&api{store: store, token: token}).routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *exitOnEOF {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			stop()
		}()
	}
	go func() {
		<-ctx.Done()
		_ = srv.Close() // also ends open SSE streams
	}()

	fmt.Printf("listening on http://%s\n", ln.Addr())
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
