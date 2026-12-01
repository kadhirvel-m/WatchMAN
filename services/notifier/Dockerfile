# syntax=docker/dockerfile:1.7
# Build: docker build -t watchman/notifier .
FROM golang:1.24-bookworm AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-trimpath
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
RUN go build -ldflags="-s -w" -o /out/notifier ./cmd/notifier

# distroless, non-root (uid 65532), no shell
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/notifier /notifier
USER nonroot:nonroot
EXPOSE 8081
ENV WM_HTTP_ADDR=:8081
ENTRYPOINT ["/notifier"]
