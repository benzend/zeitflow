# syntax=docker/dockerfile:1
#
# Build context is this directory (`engine/`), not the Next.js repo root.
#   docker build -t zf-worker engine
#   fly deploy   # from engine/, using engine/fly.toml

FROM rust:1.99-bookworm AS builder

WORKDIR /src

# Compile-time sqlx checks read engine/.sqlx; no live database is required.
ENV SQLX_OFFLINE=true

COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY .sqlx ./.sqlx

RUN cargo build --release --locked -p zf-worker

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 999 --no-create-home --shell /usr/sbin/nologin zfworker

COPY --from=builder /src/target/release/zf-worker /usr/local/bin/zf-worker

USER zfworker
ENV RUST_LOG=info

# Exec form so this process is PID 1 and receives Fly.io SIGTERM directly.
ENTRYPOINT ["/usr/local/bin/zf-worker"]
