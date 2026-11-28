# A bot's computer (#100): a small Debian with the everyday tools its commands need. Its home, /home/box, is the
# bot's workspace, mounted from the host. #28 adds the desktop and VNC.
FROM docker.io/library/debian@sha256:311f7a192fd9a92b165a86b32fa3aae9005b11849bfb1db2d4fd784559ee464f

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      bash coreutils findutils grep sed git curl ca-certificates python3 procps less nano unzip \
 && rm -rf /var/lib/apt/lists/*

# Claude Code (#101): the Linux build of the version the gateway's Agent SDK runs, checked against npm's sha512. The
# version must match server/package.json's @anthropic-ai/claude-agent-sdk (a test checks it).
ARG CLAUDE_SDK_VERSION=0.3.331
ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=x64; sum=9df1d288b25d929b15005b174eb8b25b7afae204b5b29e73c6f6a817676636a2a2c51e2b7fd2120c38bcd6017d2f5ba4fdb004701191c77e14e88b70f8d60812 ;; \
      arm64) arch=arm64; sum=c62471071a0cf106b97e78c2164e6216178be4652ba0bb873c9ed49c3e2fd92bf5b56c46a122faec0627319e8e763320b992b4f57e169603a7d672f59ba34438 ;; \
      *) echo "no Claude Code build for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/claude.tgz "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-${arch}/-/claude-agent-sdk-linux-${arch}-${CLAUDE_SDK_VERSION}.tgz"; \
    echo "${sum}  /tmp/claude.tgz" | sha512sum -c -; \
    tar -xzf /tmp/claude.tgz -C /tmp; \
    install -m 0755 /tmp/package/claude /usr/local/bin/claude; \
    rm -rf /tmp/claude.tgz /tmp/package

ENV HOME=/home/box LANG=C.UTF-8
WORKDIR /home/box
CMD ["sleep", "infinity"]
