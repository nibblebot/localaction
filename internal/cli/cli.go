// Package cli dispatches localaction's verbs. Each verb is one entry in the verb table.
package cli

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"strings"
)

// Env is what a verb may touch of its process.
type Env struct {
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	Getenv func(string) string
	// Assets is the embedded web client served by `serve`.
	Assets fs.FS
}

type verb struct {
	name    string
	summary string
	run     func(ctx context.Context, env *Env, args []string) int
}

// Exit codes (contract §12).
const (
	exitOK       = 0
	exitInternal = 1
	exitUsage    = 2
)

func verbs() []verb {
	return []verb{
		{"serve", "run the server: --addr HOST:PORT, --db PATH, --token T", runServe},
		{"version", "print the version", runVersion},
	}
}

func usage() string {
	var b strings.Builder
	b.WriteString("usage: localaction <verb> [args]\n\nverbs:\n")
	for _, v := range verbs() {
		fmt.Fprintf(&b, "  %-8s %s\n", v.name, v.summary)
	}
	return b.String()
}

// Run runs the verb named by args[0] and returns the process exit code. Cancelling ctx asks a
// long-running verb (serve) to shut down gracefully.
func Run(ctx context.Context, args []string, env *Env) int {
	if len(args) == 0 {
		fmt.Fprint(env.Stderr, usage())
		return exitUsage
	}
	for _, v := range verbs() {
		if v.name == args[0] {
			return v.run(ctx, env, args[1:])
		}
	}
	fmt.Fprintf(env.Stderr, "localaction: unknown verb %q\n\n%s", args[0], usage())
	return exitUsage
}
