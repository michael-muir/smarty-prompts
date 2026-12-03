#!/bin/sh
# Installs SmartyPrompts with Docker Compose (#287): fetches compose.yaml, writes .env with random secrets unless
# one is there already (an existing .env is never changed), then starts the gateway.
#   curl -fsSL https://raw.githubusercontent.com/michael-muir/smarty-prompts/main/infra/compose/install.sh | sh
# Settings: SMARTY_DIR (default ./smartyprompts), SMARTY_VERSION (default latest), SMARTY_NO_START=1 to only write files.
set -eu

repo_raw="https://raw.githubusercontent.com/michael-muir/smarty-prompts/main/infra/compose"
dir="${SMARTY_DIR:-./smartyprompts}"
version="${SMARTY_VERSION:-latest}"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'install.sh: %s\n' "$*" >&2
  exit 1
}

# A random hex string of $1 bytes, from the kernel's generator.
random_hex() {
  od -An -N "$1" -tx1 /dev/urandom | tr -d ' \n'
}

compose() {
  if docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    fail "Docker Compose isn't installed. See https://docs.docker.com/compose/install/"
  fi
}

[ -r /dev/urandom ] || fail "/dev/urandom isn't readable, so no secrets can be made."
mkdir -p "$dir"
cd "$dir"

if [ -f compose.yaml ]; then
  say "Keeping compose.yaml."
elif [ -n "${SMARTY_COMPOSE_FILE:-}" ]; then
  cp "$SMARTY_COMPOSE_FILE" compose.yaml
else
  command -v curl >/dev/null 2>&1 || fail "curl isn't installed."
  curl -fsSL "$repo_raw/compose.yaml" -o compose.yaml.part || fail "Couldn't download compose.yaml."
  mv compose.yaml.part compose.yaml
fi

if [ -f .env ]; then
  say "Keeping the existing .env (its token and settings are unchanged)."
else
  umask 077
  token=$(random_hex 32)
  [ "${#token}" -eq 64 ] || fail "Couldn't make a random token."
  cat >.env.part <<EOF
# SmartyPrompts settings, made by install.sh. Keep this file private: the token opens the gateway.
GATEWAY_TOKEN=$token
SMARTY_VERSION=$version
# The address people use, once HTTPS is set up (docs/self-host.md), for example https://bots.example.com
# GATEWAY_PUBLIC_URL=
EOF
  mv .env.part .env
  say "Wrote .env with a new random token."
fi

if [ "${SMARTY_NO_START:-}" = "1" ]; then
  say "Files are ready in $(pwd). Start with: docker compose up -d"
  exit 0
fi

command -v docker >/dev/null 2>&1 || fail "Docker isn't installed. See https://docs.docker.com/engine/install/"
# up pulls the image when it isn't here; updating is `docker compose pull && docker compose up -d` (docs/self-host.md).
compose up -d
say "SmartyPrompts is starting on http://127.0.0.1:${SMARTY_PORT:-8787}"
say "The gateway token is in $(pwd)/.env (GATEWAY_TOKEN)."
