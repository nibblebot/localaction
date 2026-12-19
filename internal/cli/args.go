package cli

import (
	"slices"
	"strconv"
	"strings"
)

// flagDef describes a flag; value is its metavar, empty for a boolean flag.
type flagDef struct {
	value string
	help  string
}

// flagTable is every client flag. A flag means the same thing, and takes a value or not, in every
// verb that accepts it, so arguments parse before the verb's form is known.
var flagTable = map[string]flagDef{
	// Global flags.
	"server":          {"URL", "server base URL (env LOCALACTION_SERVER, default " + defaultServer + ")"},
	"token":           {"T", "bearer token (env LOCALACTION_TOKEN, else the token file in the data directory)"},
	"json":            {"", "print one JSON document on stdout; errors as JSON on stderr"},
	"idempotency-key": {"K", "apply this write at most once: re-running with the same K reports the first result"},
	"help":            {"", "show help for the verb"},
	// Verb flags.
	"area":      {"ID", "area"},
	"inbox":     {"", "the Inbox (no area)"},
	"parent":    {"ID", "parent task (tasks) or parent area (areas)"},
	"top":       {"", "move an area to the top level"},
	"before":    {"ID", "place right before this sibling"},
	"after":     {"ID", "place right after this sibling"},
	"first":     {"", "place first among its siblings"},
	"last":      {"", "place last among its siblings"},
	"up":        {"", "swap with the previous sibling"},
	"down":      {"", "swap with the next sibling"},
	"indent":    {"", "move under the previous sibling, last among its children"},
	"outdent":   {"", "move to the parent's placement, right after the parent"},
	"title":     {"T", "title (items) or name (areas, people)"},
	"name":      {"T", "name (areas, people) or title (items)"},
	"body":      {"TEXT|-", "note text; - reads it from stdin"},
	"color":     {"C", "area colour: purple, blue, green, pink, amber, gray"},
	"no-color":  {"", "clear the area colour"},
	"icon":      {"I", "area icon: home, work, health, learn, money, shop, travel, star, nature, code, music, family"},
	"no-icon":   {"", "clear the area icon"},
	"avatar":    {"FILE", "person photo: a PNG, JPEG, or GIF file, cropped to its centred square"},
	"no-avatar": {"", "remove the person's photo"},
	"date":      {"D", "date: YYYY-MM-DD, today, tomorrow, or +N days"},
	"no-date":   {"", "clear the date"},
	"assignee":  {"ID", "person id"},
	"unassign":  {"", "clear the assignee"},
	"status":    {"S", "status"},
	"all":       {"", "include everything the default leaves out"},
	"date-from": {"D", "items dated on or after D"},
	"date-to":   {"D", "items dated on or before D"},
	"limit":     {"N", "changes per page, 1-1000 (default 100)"},
	"follow":    {"", "stream changes as they happen (one JSON change per line with --json)"},
}

var globalFlags = []string{"server", "token", "json", "help"}

// parsed holds a client verb's arguments: flags may appear anywhere, `--` ends them, and a lone
// `-` is a positional (stdin).
type parsed struct {
	flags      map[string]string
	order      []string // flag names in the order given
	positional []string
}

func parseArgs(args []string) (*parsed, error) {
	p := &parsed{flags: map[string]string{}}
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--":
			p.positional = append(p.positional, args[i+1:]...)
			return p, nil
		case a == "-h":
			a = "--help"
		case !strings.HasPrefix(a, "--") || a == "-":
			if strings.HasPrefix(a, "-") && a != "-" && !isNumber(a) {
				return nil, usageErr("unknown flag %s (flags are --long; use -- before arguments that start with -)", a)
			}
			p.positional = append(p.positional, a)
			continue
		}
		name, value, hasValue := strings.Cut(a[2:], "=")
		def, ok := flagTable[name]
		if !ok {
			return nil, usageErr("unknown flag --%s", name)
		}
		switch {
		case def.value == "" && hasValue:
			return nil, usageErr("--%s takes no value", name)
		case def.value != "" && !hasValue:
			if i+1 >= len(args) {
				return nil, usageErr("--%s needs a value (%s)", name, def.value)
			}
			i++
			value = args[i]
		}
		if _, seen := p.flags[name]; !seen {
			p.order = append(p.order, name)
		}
		p.flags[name] = value
	}
	return p, nil
}

func isNumber(s string) bool {
	_, err := strconv.ParseFloat(s, 64)
	return err == nil
}

// check rejects flags the form does not accept.
func (p *parsed) check(cmd *command) error {
	for _, name := range p.order {
		switch {
		case slices.Contains(globalFlags, name), slices.Contains(cmd.flags, name):
		case name == "idempotency-key" && cmd.write:
		case name == "idempotency-key":
			return usageErr("--idempotency-key applies to write verbs only")
		default:
			return usageErr("%s does not take --%s; run `localaction help %s`", cmd.path, name,
				strings.Fields(cmd.path)[0])
		}
	}
	return nil
}

func (p *parsed) has(name string) bool {
	_, ok := p.flags[name]
	return ok
}

func (p *parsed) get(name string) string { return p.flags[name] }

// exclusive fails when more than one of names was given, and returns the one given, if any.
func (p *parsed) exclusive(names ...string) (string, error) {
	var given []string
	for _, n := range names {
		if p.has(n) {
			given = append(given, "--"+n)
		}
	}
	switch len(given) {
	case 0:
		return "", nil
	case 1:
		return given[0][2:], nil
	}
	return "", usageErr("%s cannot be combined", strings.Join(given, " and "))
}
