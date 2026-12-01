# syntax=docker/dockerfile:1.7
# Build: docker build -t watchman/gateway .
FROM golang:1.24-bookworm AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-trimpath
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
RUN go build -ldflags="-s -w" -o /out/gateway ./cmd/gateway

# distroless, non-root (uid 65532), no shell
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/gateway /gateway
USER nonroot:nonroot
EXPOSE 8080
ENV WM_HTTP_ADDR=:8080
ENTRYPOINT ["/gateway"]
