// Package cli dispatches localaction's verbs: `serve`, `version`, and the client verbs of
// contract §12, which talk to a server over HTTP and never touch a database.
package cli

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"slices"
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

// command is one client verb form: `add task`, `ls`, `conflict ls`, … Its path is matched against
// the first positional arguments.
type command struct {
	path    string
	args    string // argument synopsis, e.g. "<id>…"
	summary string
	flags   []string // accepted flags beyond the global ones; each must be in flagTable
	write   bool     // accepts --idempotency-key
	run     func(c *call) error
}

// commands lists every client verb form, in help order.
func commands() []*command {
	return []*command{
		{path: "add area", args: "<name>", summary: "create an area", write: true, run: runAddArea,
			flags: []string{"color", "body"}},
		{path: "add project", args: "<title>", summary: "create a project", write: true, run: runAddItem,
			flags: []string{"area", "date", "assignee", "status", "body", "before", "after"}},
		{path: "add task", args: "<title>", summary: "create a task in the Inbox, an area, or under a parent",
			write: true, run: runAddItem,
			flags: []string{"parent", "area", "date", "assignee", "status", "body", "before", "after"}},
		{path: "add person", args: "<name>", summary: "create a person", write: true, run: runAddPerson},
		{path: "ls", args: "[type]", summary: "list rows; default: open items as a tree by area", run: runLs,
			flags: []string{"area", "inbox", "parent", "status", "assignee", "date-from", "date-to", "all"}},
		{path: "show", args: "<id>", summary: "show a row with its children, contents, or assigned items",
			run: runShow},
		{path: "set", args: "<id>", summary: "rename, edit the note, colour, date, assignee, status, kind",
			write: true, run: runSet,
			flags: []string{"title", "name", "body", "color", "no-color", "date", "no-date", "assignee",
				"unassign", "status", "kind"}},
		{path: "mv", args: "<id>", summary: "move to an area, the Inbox, or a parent; reorder; indent, outdent",
			write: true, run: runMv,
			flags: []string{"area", "inbox", "parent", "before", "after", "first", "last", "up", "down",
				"indent", "outdent"}},
		{path: "done", args: "<id>…", summary: "mark projects or tasks done", write: true, run: runStatus("done")},
		{path: "reopen", args: "<id>…", summary: "mark projects or tasks open", write: true, run: runStatus("open")},
		{path: "rm", args: "<id>…", summary: "move rows to Trash (undo: restore)", write: true, run: runDelete("delete")},
		{path: "restore", args: "<id>…", summary: "bring rows back from Trash", write: true, run: runDelete("restore")},
		{path: "log", summary: "read or follow the change log", flags: []string{"after", "limit", "follow"},
			run: runLog},
		{path: "conflict ls", summary: "list conflict-rule resolutions", flags: []string{"all"}, run: runConflictLs},
		{path: "query", args: "<sql|-> [args…]", summary: "run read-only SQL", run: runQuery},
		{path: "schema", summary: "show tables, columns, enums, schema version", run: runSchema},
	}
}

// localVerbs run without a server and parse their own arguments.
var localVerbs = map[string]func(ctx context.Context, env *Env, args []string) int{
	"serve":   runServe,
	"version": runVersion,
}

// verbNames lists every verb (first word), in help order.
func verbNames() []string {
	var names []string
	for _, c := range commands() {
		if v, _, _ := strings.Cut(c.path, " "); !slices.Contains(names, v) {
			names = append(names, v)
		}
	}
	return append(names, "serve", "version", "help")
}

// Run runs the verb in args and returns the process exit code. Cancelling ctx stops a
// long-running verb (serve, log --follow) gracefully.
func Run(ctx context.Context, args []string, env *Env) int {
	jsonOut := wantsJSON(args)
	// Global flags may precede the verb.
	var lead []string
	for len(args) > 0 && strings.HasPrefix(args[0], "-") && args[0] != "-" && args[0] != "--" {
		name, _, hasValue := strings.Cut(strings.TrimLeft(args[0], "-"), "=")
		lead = append(lead, args[0])
		args = args[1:]
		if f, ok := flagTable[name]; ok && f.value != "" && !hasValue && len(args) > 0 {
			lead = append(lead, args[0])
			args = args[1:]
		}
	}
	if len(args) == 0 {
		if slices.ContainsFunc(lead, isHelpFlag) {
			fmt.Fprint(env.Stdout, overviewHelp())
			return exitOK
		}
		if len(lead) > 0 {
			return report(env, jsonOut, usageErr("missing verb; run `localaction help`"))
		}
		fmt.Fprint(env.Stderr, overviewHelp())
		return exitUsage
	}
	verb := args[0]
	if run, ok := localVerbs[verb]; ok {
		if len(lead) > 0 {
			return report(env, jsonOut, usageErr("%s takes its own flags after the verb", verb))
		}
		return run(ctx, env, args[1:])
	}
	if verb == "help" {
		return runHelp(env, jsonOut, append(lead, args[1:]...))
	}
	if !slices.Contains(verbNames(), verb) {
		return report(env, jsonOut, usageErr("unknown verb %q; run `localaction help`", verb))
	}
	return runClient(ctx, env, jsonOut, verb, append(lead, args[1:]...))
}

// runClient parses a client verb's arguments, finds its form, and runs it.
func runClient(ctx context.Context, env *Env, jsonOut bool, verb string, args []string) int {
	p, err := parseArgs(args)
	if err != nil {
		return report(env, jsonOut, err)
	}
	cmd, pos := findCommand(verb, p.positional)
	if p.has("help") {
		fmt.Fprint(env.Stdout, verbHelp(verb))
		return exitOK
	}
	if cmd == nil {
		return report(env, jsonOut, usageErr("%s needs one of: %s; run `localaction help %s`",
			verb, strings.Join(subcommands(verb), ", "), verb))
	}
	if err := p.check(cmd); err != nil {
		return report(env, jsonOut, err)
	}
	c := &call{ctx: ctx, env: env, cmd: cmd, p: p, args: pos, json: p.has("json")}
	if err := cmd.run(c); err != nil {
		return report(env, c.json, err)
	}
	return exitOK
}

// findCommand returns the form named by verb plus the leading positionals, and the remaining
// positionals.
func findCommand(verb string, positional []string) (*command, []string) {
	for _, c := range commands() {
		words := strings.Fields(c.path)
		if words[0] != verb {
			continue
		}
		if len(words) == 1 {
			return c, positional
		}
		if len(positional) > 0 && positional[0] == words[1] {
			return c, positional[1:]
		}
	}
	return nil, positional
}

// subcommands lists the second words of verb's forms.
func subcommands(verb string) []string {
	var out []string
	for _, c := range commands() {
		if words := strings.Fields(c.path); words[0] == verb && len(words) > 1 {
			out = append(out, words[1])
		}
	}
	return out
}

// wantsJSON reports whether --json appears among the flags, so even argument errors come out as
// JSON when the caller asked for it.
func wantsJSON(args []string) bool {
	for _, a := range args {
		if a == "--" {
			return false
		}
		if a == "--json" {
			return true
		}
	}
	return false
}

func isHelpFlag(a string) bool { return a == "--help" || a == "-h" }
