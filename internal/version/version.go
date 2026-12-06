// Package version reports the build version of the localaction binary.
package version

import "runtime/debug"

// String returns the main module version the Go toolchain stamped from VCS state at build time,
// or "(devel)" when the binary carries no build info.
func String() string {
	if info, ok := debug.ReadBuildInfo(); ok && info.Main.Version != "" {
		return info.Main.Version
	}
	return "(devel)"
}
