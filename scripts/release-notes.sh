#!/bin/sh
# Prints the CHANGELOG.md section of a version: scripts/release-notes.sh 0.2.0
# GitHub renders newlines in release bodies as line breaks, so wrapped lines are joined.
# Exits 1 when the version has no section or an empty one.
set -eu

version=${1:?usage: scripts/release-notes.sh VERSION}
cd "$(dirname "$0")/.."

awk -v version="${version#v}" '
	function flush() { if (line != "") { print line; line = ""; found = 1 } }
	/^```/ && section { flush(); print; fence = !fence; next }
	fence { print; next }
	/^## / { flush(); section = ($2 == version); next }
	!section { next }
	/^[ \t]*$/ { flush(); if (found) print ""; next }
	/^(#|\||[ \t]*([-*]|[0-9]+\.) )/ { flush(); line = $0; next }
	{ sub(/^[ \t]+/, ""); line = (line == "" ? $0 : line " " $0) }
	END {
		flush()
		if (!found) {
			print "CHANGELOG.md has no notes for " version > "/dev/stderr"
			exit 1
		}
	}
' CHANGELOG.md
