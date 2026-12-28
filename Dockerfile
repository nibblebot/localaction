# LocalAction server with the web client embedded. Data (database, token) in /data.
# Not the alpine variant: @solidjs/compiler fails to load there.
FROM docker.io/oven/bun:1.5.0-slim AS web
WORKDIR /src/web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
# web/src/contract.ts imports it from outside web/.
COPY internal/contract/contract.json ../internal/contract/
COPY web ./
RUN bun run build

FROM docker.io/library/golang:1.27.5-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd cmd
COPY internal internal
COPY web/*.go web/
COPY --from=web /src/web/dist web/dist
# The build context has no .git, so the version comes in as an argument; without it: "(devel)".
ARG VERSION=
RUN CGO_ENABLED=0 go build -trimpath \
	-ldflags="-s -X github.com/nibblebot/localaction/internal/version.override=$VERSION" \
	-o /localaction ./cmd/localaction

FROM docker.io/library/alpine:3.25
# A new named volume takes over this directory's owner, so uid 1000 can write to it.
RUN install -d -m 700 -o 1000 -g 1000 /data
COPY --from=build /localaction /usr/local/bin/localaction
USER 1000:1000
EXPOSE 7380
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s \
	CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:7380/api/v1/health"]
ENTRYPOINT ["localaction"]
CMD ["serve", "--addr", "0.0.0.0:7380", "--db", "/data/localaction.sqlite"]
