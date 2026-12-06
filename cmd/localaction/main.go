// Command localaction is the LocalAction server and CLI.
package main

import (
	"fmt"
	"os"

	"github.com/nibblebot/localaction/internal/version"
)

const usage = "usage: localaction version"

func main() {
	if len(os.Args) == 2 && os.Args[1] == "version" {
		fmt.Println("localaction", version.String())
		return
	}
	fmt.Fprintln(os.Stderr, usage)
	os.Exit(2)
}
