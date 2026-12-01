# syntax=docker/dockerfile:1.7
# WatchMAN stream-gateway — multi-stage, non-root, ships an LGPL-only ffmpeg.
#
# ffmpeg is invoked as a separate child process (never linked). By default
# we install a static LGPL build (no --enable-gpl / --enable-nonfree) so no
# GPL code is shipped. Pin FFMPEG_LGPL_URL + FFMPEG_LGPL_SHA256 for
# reproducible builds (see README "ffmpeg licensing").
#   docker build -t watchman/stream-gateway .
#   docker build --build-arg FFMPEG_SOURCE=debian ...   # dev only (GPL build)

ARG RUST_VERSION=1.97
ARG DEBIAN=bookworm

# ---------------------------------------------------------------- build
FROM rust:${RUST_VERSION}-slim-${DEBIAN} AS build
WORKDIR /src
ENV CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0
COPY Cargo.toml Cargo.lock ./
# dependency layer cache
RUN mkdir src && echo 'fn main() {}' > src/main.rs && touch src/lib.rs \
 && cargo build --release --locked && rm -rf src target/release/deps/wm_stream_gateway* target/release/deps/stream_gateway*
COPY src ./src
RUN touch src/main.rs src/lib.rs && cargo build --release --locked && strip target/release/wm-stream-gateway

# ---------------------------------------------------------------- ffmpeg (LGPL)
FROM debian:${DEBIAN}-slim AS ffmpeg
ARG FFMPEG_SOURCE=lgpl
ARG FFMPEG_LGPL_URL=https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n7.1-latest-linux64-lgpl-7.1.tar.xz
ARG FFMPEG_LGPL_SHA256=
RUN set -eux; mkdir -p /out; \
    if [ "$FFMPEG_SOURCE" = "lgpl" ]; then \
      apt-get update; apt-get install -y --no-install-recommends ca-certificates curl xz-utils; \
      curl -fsSL "$FFMPEG_LGPL_URL" -o /tmp/ffmpeg.tar.xz; \
      if [ -n "$FFMPEG_LGPL_SHA256" ]; then echo "$FFMPEG_LGPL_SHA256  /tmp/ffmpeg.tar.xz" | sha256sum -c -; fi; \
      tar -xJf /tmp/ffmpeg.tar.xz -C /tmp; \
      cp /tmp/ffmpeg-*/bin/ffmpeg /tmp/ffmpeg-*/bin/ffprobe /out/; \
      cp /tmp/ffmpeg-*/LICENSE.txt /out/FFMPEG-LICENSE.txt 2>/dev/null || true; \
      /out/ffmpeg -hide_banner -buildconf | grep -q -- '--enable-gpl' && { echo 'GPL ffmpeg build rejected'; exit 1; } || true; \
    else \
      echo "placeholder" > /out/.debian; \
    fi

# ---------------------------------------------------------------- runtime
FROM debian:${DEBIAN}-slim
ARG FFMPEG_SOURCE=lgpl
RUN set -eux; apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates tini; \
    if [ "$FFMPEG_SOURCE" != "lgpl" ]; then apt-get install -y --no-install-recommends ffmpeg; fi; \
    rm -rf /var/lib/apt/lists/*; \
    groupadd --system --gid 10001 wm; \
    useradd --system --uid 10001 --gid wm --home-dir /nonexistent --shell /usr/sbin/nologin wm; \
    mkdir -p /var/lib/wm-stream-gateway; chown wm:wm /var/lib/wm-stream-gateway
COPY --from=ffmpeg /out/ /usr/local/bin/
COPY --from=build /src/target/release/wm-stream-gateway /usr/local/bin/wm-stream-gateway
ENV WM_HTTP_ADDR=0.0.0.0:8090 \
    WM_DATA_DIR=/var/lib/wm-stream-gateway \
    WM_LOG_FORMAT=json
USER 10001:10001
VOLUME ["/var/lib/wm-stream-gateway"]
EXPOSE 8090
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/wm-stream-gateway"]
