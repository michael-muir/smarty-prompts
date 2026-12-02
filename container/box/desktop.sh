#!/bin/bash
# A bot's desktop (#106): an X display with a window manager and a taskbar, served over VNC (password from
# VNC_PASSWORD, inside the container only) and over a WebSocket on 6080 for the app. If any part exits, so does this
# script, and the container stops; the gateway starts it again when it's next needed. It runs as whichever user the
# container does (Docker on Linux: the host user), so it only writes under /tmp.
set -eu

export DISPLAY=:1
# The desktop's own settings and caches stay out of the bot's workspace (its home).
export XDG_CONFIG_HOME=/tmp/desktop/config XDG_CACHE_HOME=/tmp/desktop/cache
mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
vnc=$(mktemp -d /tmp/vnc.XXXXXX)
chmod 700 "$vnc"
x11vnc -storepasswd "${VNC_PASSWORD:?VNC_PASSWORD is required}" "$vnc/passwd" >/dev/null 2>&1
unset VNC_PASSWORD

# A container restart keeps /tmp: a lock left from the last run would make Xvfb think :1 is taken, and exit.
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
Xvfb :1 -screen 0 1280x800x24 -nolisten tcp &
# Wait for the display before starting what draws on it.
for _ in $(seq 1 50); do [ -e /tmp/.X11-unix/X1 ] && break; sleep 0.1; done

openbox &
# A soft grey background, as in the reference, not X's black. After openbox, which paints it black as it starts;
# in the foreground, since a finished background helper would end `wait -n` below.
sleep 1
xsetroot -solid "#5a5a5a" || true
tint2 >/dev/null 2>&1 &
x11vnc -display :1 -localhost -rfbport 5900 -rfbauth "$vnc/passwd" -forever -shared -quiet -noxdamage &
websockify 6080 localhost:5900 >/dev/null 2>&1 &
# The bot's browser (#169): DevTools on this container's loopback only, its profile kept in the workspace. Started
# again if it's closed, so closing it doesn't stop the desktop.
(
  while true; do
    chromium --no-first-run --no-default-browser-check --disable-dev-shm-usage --no-sandbox \
      --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
      --user-data-dir="$HOME/.browser-profile" about:blank >/dev/null 2>&1 || true
    sleep 2
  done
) &

# Ends (and so stops the container) as soon as any of them exits.
wait -n
