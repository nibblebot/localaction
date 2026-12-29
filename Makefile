# Gate, build, and formatting for the Go server and CLI (cmd/, internal/), the Solid client (web/),
# and the root Markdown (*.md, docs/). Each target runs once per make invocation, so shared
# prerequisites never repeat.

.PHONY: gate go-gate web-gate docs-gate web-install web-check web-build build e2e fmt release

GO_SOURCES := cmd internal $(wildcard web/*.go)
# Root Markdown is formatted by web/'s oxfmt under the root .oxfmtrc.json (100-column prose wrap).
OXFMT := web/node_modules/.bin/oxfmt
DOCS := $(wildcard *.md) docs

gate: go-gate web-gate docs-gate

# web/embed.go embeds web/dist, so Go compilation needs the web build first. Tests and tools that
# only need the API can build with -tags noassets instead.
go-gate: web-build
	@unformatted="$$(gofmt -l $(GO_SOURCES))" || exit 1; \
	if [ -n "$$unformatted" ]; then echo "gofmt: unformatted files:"; echo "$$unformatted"; exit 1; fi
	go vet ./...
	go test ./...

web-gate: web-check web-build

docs-gate: web-install
	$(OXFMT) --check $(DOCS)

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

# make release VERSION=X.Y.Z: runs the gate and e2e, then tags main and pushes it to both remotes,
# which publishes the release, and waits for the GitHub workflow (CONTRIBUTING.md, Releasing).
release:
	@scripts/release.sh "$(VERSION)"

# Formats everything the gate checks: Go, web/, and the root Markdown.
fmt: web-install
	gofmt -w $(GO_SOURCES)
	cd web && bun run format
	$(OXFMT) $(DOCS)
