# A bot's computer (#100): a small Debian with the everyday tools its commands need. Its home, /home/box, is the
# bot's workspace, mounted from the host. It runs a desktop served over VNC (#106).
# debian:bookworm-20261123-slim as its multi-arch index (the amd64 image pinned before is its amd64 entry), so an
# arm64 machine (an Apple Silicon Mac, #117) gets arm64.
FROM docker.io/library/debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      bash coreutils findutils grep sed git curl ca-certificates python3 procps less nano unzip \
      xvfb openbox tint2 xterm x11vnc websockify dbus-x11 fonts-dejavu-core x11-utils x11-xserver-utils \
      xdotool imagemagick chromium \
 && rm -rf /var/lib/apt/lists/*

# Claude Code (#101): the Linux build of the version the gateway's Agent SDK runs, checked against npm's sha512. The
# version must match server/package.json's @anthropic-ai/claude-agent-sdk (a test checks it).
ARG CLAUDE_SDK_VERSION=0.3.331
# Set by BuildKit and Podman; a builder that leaves it out gets the image's own architecture, never a guess.
ARG TARGETARCH
RUN set -eu; \
    target="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$target" in \
      amd64) arch=x64; sum=9df1d288b25d929b15005b174eb8b25b7afae204b5b29e73c6f6a817676636a2a2c51e2b7fd2120c38bcd6017d2f5ba4fdb004701191c77e14e88b70f8d60812 ;; \
      arm64) arch=arm64; sum=c62471071a0cf106b97e78c2164e6216178be4652ba0bb873c9ed49c3e2fd92bf5b56c46a122faec0627319e8e763320b992b4f57e169603a7d672f59ba34438 ;; \
      *) echo "no Claude Code build for ${target}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/claude.tgz "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-${arch}/-/claude-agent-sdk-linux-${arch}-${CLAUDE_SDK_VERSION}.tgz"; \
    echo "${sum}  /tmp/claude.tgz" | sha512sum -c -; \
    tar -xzf /tmp/claude.tgz -C /tmp; \
    install -m 0755 /tmp/package/claude /usr/local/bin/claude; \
    rm -rf /tmp/claude.tgz /tmp/package

# Codex (#102): the owner's version, from its GitHub release (the musl builds), checked against the release's
# sha256 digests. codex-code-mode-host is its shell host and sits beside it, as on the host.
ARG CODEX_VERSION=0.172.0
RUN set -eu; \
    target="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$target" in \
      amd64) triple=x86_64-unknown-linux-musl; \
             codex_sum=a2342a8f7f68f088be30620ccfe9cb84162c93a6b56177855961cda3ed6be392; \
             host_sum=20b0a4bcf332415a5997914c943d04af6c3627af0c379fdbf65400550e352bb4 ;; \
      arm64) triple=aarch64-unknown-linux-musl; \
             codex_sum=0b99526c185a4425fe96a2214fb7b6a6a7f7c1471883b7afbebe97e15e83e79e; \
             host_sum=b6637ebaa353ea3a934d40e3751289a9a39ed81cf96fe3fa3afea11e3840dc68 ;; \
      *) echo "no Codex build for ${target}" >&2; exit 1 ;; \
    esac; \
    base="https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}"; \
    curl -fsSL -o /tmp/codex.tgz "${base}/codex-${triple}.tar.gz"; \
    curl -fsSL -o /tmp/host.tgz "${base}/codex-code-mode-host-${triple}.tar.gz"; \
    echo "${codex_sum}  /tmp/codex.tgz" | sha256sum -c -; \
    echo "${host_sum}  /tmp/host.tgz" | sha256sum -c -; \
    mkdir /tmp/codex; tar -xzf /tmp/codex.tgz -C /tmp/codex; tar -xzf /tmp/host.tgz -C /tmp/codex; \
    install -m 0755 "/tmp/codex/codex-${triple}" /usr/local/bin/codex; \
    install -m 0755 "/tmp/codex/codex-code-mode-host-${triple}" /usr/local/bin/codex-code-mode-host; \
    rm -rf /tmp/codex /tmp/codex.tgz /tmp/host.tgz

# Cursor's CLI (#102): the owner's version, from Cursor's CDN, checked against the sha256 of our own download (the CDN
# publishes none). It carries its own Node.
ARG CURSOR_AGENT_VERSION=2026.11.19-f005e9d
RUN set -eu; \
    target="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$target" in \
      amd64) arch=x64; sum=a25986eaf0c9330aeeec599a139711cb9f267c64562d073a72b751edf5161695 ;; \
      arm64) arch=arm64; sum=5ff05be0d7c0b7754574dbcd677c35254a3ff190ed6457e71bbee0f276237e29 ;; \
      *) echo "no Cursor build for ${target}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/cursor.tgz "https://downloads.cursor.com/lab/${CURSOR_AGENT_VERSION}/linux/${arch}/agent-cli-package.tar.gz"; \
    echo "${sum}  /tmp/cursor.tgz" | sha256sum -c -; \
    mkdir -p /opt/cursor-agent; tar -xzf /tmp/cursor.tgz -C /opt/cursor-agent --strip-components=1; \
    ln -s /opt/cursor-agent/cursor-agent /usr/local/bin/cursor-agent; \
    rm -f /tmp/cursor.tgz

# The desktop (#106): started as the container's command, served over VNC to the app.
COPY desktop.sh /usr/local/bin/box-desktop
RUN chmod 0755 /usr/local/bin/box-desktop
# The browser tools' DevTools client (#169), run through exec: DevTools stays on the container's loopback.
COPY cdp.py /opt/smarty/cdp.py

ENV HOME=/home/box LANG=C.UTF-8 DISPLAY=:1
WORKDIR /home/box
EXPOSE 6080
CMD ["/usr/local/bin/box-desktop"]
