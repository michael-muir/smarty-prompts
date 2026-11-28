# A bot's computer (#100): a small Debian with the everyday tools its commands need. Its home, /home/box, is the
# bot's workspace, mounted from the host. #28 adds the desktop and VNC.
FROM docker.io/library/debian@sha256:311f7a192fd9a92b165a86b32fa3aae9005b11849bfb1db2d4fd784559ee464f

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      bash coreutils findutils grep sed git curl ca-certificates python3 procps less nano unzip \
 && rm -rf /var/lib/apt/lists/*

ENV HOME=/home/box LANG=C.UTF-8
WORKDIR /home/box
CMD ["sleep", "infinity"]
