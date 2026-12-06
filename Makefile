# Gate and build for the rewrite (cmd/, internal/, web/). The current app keeps its bun scripts.
# Each target runs once per make invocation, so shared prerequisites never repeat.

.PHONY: gate go-gate web-gate web-install web-check web-build build e2e

gate: go-gate web-gate

# web/embed.go embeds web/dist, so Go compilation needs the web build first. Tests and tools that
# only need the API can build with -tags noassets instead.
go-gate: web-build
	@unformatted="$$(gofmt -l cmd internal $(wildcard web/*.go))" || exit 1; \
	if [ -n "$$unformatted" ]; then echo "gofmt: unformatted files:"; echo "$$unformatted"; exit 1; fi
	go vet ./...
	go test ./...

web-gate: web-check web-build

web-install:
	cd web && bun install --frozen-lockfile

web-check: web-install
	cd web && bun run typecheck && bun run lint && bun run format:check && bun run test

web-build: web-install
	cd web && bun run build

build: web-build
	go build -o bin/localaction ./cmd/localaction

# Playwright end to end (web/e2e): its global setup builds the web client and a binary embedding it
# into a temp dir, and every test starts its own server on a free port with a throwaway database.
e2e: web-install
	cd web && bun run test:e2e
