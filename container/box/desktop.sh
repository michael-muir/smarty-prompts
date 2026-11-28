#!/bin/sh
# A bot's desktop (#106): an X display with a window manager and a taskbar, served over VNC (password from
# VNC_PASSWORD, inside the container only) and over a WebSocket on 6080 for the app. If any part exits, so does this
# script, and the container stops; the gateway starts it again when it's next needed.
set -eu

export DISPLAY=:1
mkdir -p /run/vnc && chmod 700 /run/vnc
x11vnc -storepasswd "${VNC_PASSWORD:?VNC_PASSWORD is required}" /run/vnc/passwd >/dev/null 2>&1
unset VNC_PASSWORD

Xvfb :1 -screen 0 1280x800x24 -nolisten tcp &
# Wait for the display before starting what draws on it.
for _ in $(seq 1 50); do [ -e /tmp/.X11-unix/X1 ] && break; sleep 0.1; done

openbox &
tint2 >/dev/null 2>&1 &
x11vnc -display :1 -localhost -rfbport 5900 -rfbauth /run/vnc/passwd -forever -shared -quiet -noxdamage &
websockify 6080 localhost:5900 >/dev/null 2>&1 &

# Ends (and so stops the container) as soon as any of them exits.
wait -n 2>/dev/null || wait
