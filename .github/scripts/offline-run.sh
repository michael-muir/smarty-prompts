#!/usr/bin/env bash
# Runs a command with outbound network blocked except loopback (#178), and fails if it tried to reach out at all.
#
#   sudo env PATH="$PATH" HOME="$HOME" … .github/scripts/offline-run.sh <user> '<command>'
#
# The command runs as <user> in its own network and mount namespace: loopback works; any other connection and any
# DNS lookup is rejected at once and counted. Exit status: the command's, or 3 when an outbound attempt was made.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: offline-run.sh <user> '<command>'" >&2
  exit 2
fi

if [ "${OFFLINE_INSIDE:-}" != 1 ]; then
  # Lets the namespace's LOG rule reach the kernel log, so a failure can say where it tried to go.
  sysctl -q -w net.netfilter.nf_log_all_netns=1 || true
  exec env OFFLINE_INSIDE=1 unshare --net --mount -- "$0" "$@"
fi

user="$1"
command="$2"

ip link set lo up
# A dummy network with a default route: an outbound packet reaches the firewall (and is counted) instead of failing
# with "network unreachable" before anything sees it.
ip link add offline0 type dummy
# The kernel's own IPv6 housekeeping on the new link (router solicitations) isn't an attempt by the command.
sysctl -q -w net.ipv6.conf.offline0.router_solicitations=0 net.ipv6.conf.offline0.accept_ra=0
ip link set offline0 up
ip addr add 10.255.0.1/24 dev offline0
ip route add default via 10.255.0.2 dev offline0
ip -6 addr add fd00:ff::1/64 dev offline0 nodad
ip -6 route add default via fd00:ff::2 dev offline0

for t in iptables ip6tables; do
  "$t" -A OUTPUT -o lo -j ACCEPT
  if [ "$t" = ip6tables ]; then
    # Neighbour discovery (router and neighbour solicitations and adverts) is the kernel's, never the command's.
    for type in 133 134 135 136 143; do ip6tables -A OUTPUT -p icmpv6 --icmpv6-type "$type" -j ACCEPT; done
  fi
  "$t" -A OUTPUT -j LOG --log-prefix "offline-attempt: "
  "$t" -A OUTPUT -j NFLOG --nflog-group 5
  "$t" -A OUTPUT -j REJECT
done

# Lookups go to the dummy network too: the host's resolver listens on loopback, where they'd go unseen.
resolv="$(mktemp)"
echo "nameserver 10.255.0.53" > "$resolv"
chmod 644 "$resolv"
mount --bind "$resolv" /etc/resolv.conf

# Every attempt's packet, decoded (a lookup shows the name it asked for), for the report on failure.
capture="$(mktemp)"
tcpdump -n -l -i nflog:5 > "$capture" 2> /dev/null &
tcpdump_pid=$!
sleep 1

status=0
runuser -u "$user" -m -- bash -c "$command" || status=$?

kill "$tcpdump_pid" 2> /dev/null || true
wait "$tcpdump_pid" 2> /dev/null || true

attempts=0
for t in iptables ip6tables; do
  n="$("$t" -L OUTPUT -v -n -x | awk '$3 == "REJECT" { s += $1 } END { print s + 0 }')"
  attempts=$((attempts + n))
done

if [ "$attempts" -gt 0 ]; then
  echo "::error::${attempts} outbound packet(s) were attempted while offline. Rules and counters:" >&2
  iptables -L OUTPUT -v -n -x >&2
  ip6tables -L OUTPUT -v -n -x >&2
  echo "Where they went (kernel log):" >&2
  dmesg | grep "offline-attempt:" | tail -n 50 >&2 || true
  echo "The packets:" >&2
  tail -n 50 "$capture" >&2 || true
  exit 3
fi
if [ "$status" -ne 0 ]; then
  echo "::error::The command failed offline (exit code $status)." >&2
fi
exit "$status"
