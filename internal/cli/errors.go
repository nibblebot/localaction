package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/nibblebot/localaction/internal/apiclient"
)

// Exit codes (contract §12).
const (
	exitOK           = 0
	exitInternal     = 1
	exitUsage        = 2
	exitNotFound     = 3
	exitReject       = 4
	exitConflict     = 5
	exitUnauthorized = 6
	exitUnavailable  = 7
)

// cliError is a failure with its contract error code and exit code.
type cliError struct {
	code    string
	message string
	exit    int
}

func (e *cliError) Error() string { return e.message }

func usageErr(format string, args ...any) error {
	return &cliError{code: "usage", message: fmt.Sprintf(format, args...), exit: exitUsage}
}

func notFoundErr(format string, args ...any) error {
	return &cliError{code: "not_found", message: fmt.Sprintf(format, args...), exit: exitNotFound}
}

// apiExit maps API error codes to exit codes; the reject codes of contract §3 all exit 4.
var apiExit = map[string]int{
	"unauthorized": exitUnauthorized,
	"bad_request":  exitReject,
	"too_large":    exitReject,
	"read_only":    exitReject,
	"query_error":  exitReject,
	"internal":     exitInternal,
}

// classify turns any error into a cliError.
func classify(err error) *cliError {
	if ce, ok := errors.AsType[*cliError](err); ok {
		return ce
	}
	if ae, ok := errors.AsType[*apiclient.Error](err); ok {
		if ae.Code == "not_found" { // an API route the server lacks; ids never reach the server
			return &cliError{code: "internal", exit: exitInternal,
				message: "the server does not offer this request (an older localaction?): " + ae.Message}
		}
		exit, known := apiExit[ae.Code]
		if !known {
			exit = exitInternal
		}
		msg := ae.Message
		if ae.Code == "unauthorized" {
			msg += " (pass --token, set LOCALACTION_TOKEN, or create the token file)"
		}
		return &cliError{code: ae.Code, message: msg, exit: exit}
	}
	if _, ok := errors.AsType[*apiclient.UnreachableError](err); ok {
		return &cliError{code: "unavailable", message: err.Error(), exit: exitUnavailable}
	}
	if errors.Is(err, context.Canceled) {
		return &cliError{code: "internal", message: "interrupted", exit: exitInternal}
	}
	return &cliError{code: "internal", message: err.Error(), exit: exitInternal}
}

// report prints err to stderr — JSON with --json, `localaction: <message>` otherwise — and
// returns its exit code.
func report(env *Env, jsonOut bool, err error) int {
	ce := classify(err)
	if jsonOut {
		enc := json.NewEncoder(env.Stderr)
		enc.SetEscapeHTML(false)
		_ = enc.Encode(map[string]any{"error": map[string]string{"code": ce.code, "message": ce.message}})
	} else {
		fmt.Fprintf(env.Stderr, "localaction: %s\n", ce.message)
	}
	return ce.exit
}
