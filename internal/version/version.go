// Package version reports the build version of the localaction binary.
package version

import "runtime/debug"

// override is set with -ldflags "-X …/internal/version.override=v1.2.3" by builds that have no VCS
// state, such as the container image.
var override string

// String returns the override when the build set one, else the main module version the Go toolchain
// stamped from VCS state at build time, or "(devel)" when the binary carries no build info.
func String() string {
	if override != "" {
		return override
	}
	if info, ok := debug.ReadBuildInfo(); ok && info.Main.Version != "" {
		return info.Main.Version
	}
	return "(devel)"
}
