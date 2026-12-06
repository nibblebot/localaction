// Command localaction is the LocalAction server and CLI.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/nibblebot/localaction/internal/cli"
	"github.com/nibblebot/localaction/web"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := cli.Run(ctx, os.Args[1:], &cli.Env{
		Stdin:  os.Stdin,
		Stdout: os.Stdout,
		Stderr: os.Stderr,
		Getenv: os.Getenv,
		Assets: web.Dist(),
	})
	stop()
	os.Exit(code)
}
