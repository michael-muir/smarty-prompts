# #178 Offline CI (first half: the suite and smoke launch with no network)

Issue: #178 · Milestone: Phase 7 · Every device, any backend · Requirements: VR-7, FR-IND-1 (in part) · Design: TRD §3

## Goal

Prove in CI that the test suite and the desktop app's smoke launch need nothing beyond loopback, and catch any
change that starts reaching out.

## Scope

- In: a Linux workflow, `.github/workflows/verify-offline.yml`, and its script `.github/scripts/offline-run.sh`. The
  workflow installs dependencies with the network on, then runs `npm run verify` and the smoke launch in a network
  namespace that allows loopback only. It fails if any outbound connection or DNS query is attempted, even when the
  code under test swallows the error.
- Out (later, in this issue or its follow-up):
  - The nightly computer replay of the shared desktop against a local fixture site (VR-6). It needs the shared
    desktop (7-11).
  - A full offline session with a local model, local sandbox and own integrations (the rest of FR-IND-1). It needs
    the Pi runtime and the sandbox providers wired in.
  - Windows and macOS: there's no equivalent namespace there, and the code paths in question aren't OS-specific.

## Design

The runner's own agent needs the network to report results, so the host can't be firewalled. Instead the checks run
inside `unshare --net --mount`:

1. `lo` is brought up.
2. A dummy interface with a default route (IPv4 and IPv6) gives outbound packets somewhere to go, so an attempt
   reaches the firewall instead of failing with "network unreachable" before it can be counted.
3. `iptables` and `ip6tables` in the namespace accept `lo` and REJECT everything else, so attempts fail at once
   rather than hanging.
4. `/etc/resolv.conf` is bind-mounted, in the namespace only, to point at an address on the dummy network. A DNS
   lookup therefore counts as an attempt too (the host's resolver listens on loopback, which would otherwise hide
   lookups).
5. The checks run as the runner user (`runuser`), with its environment kept.
6. Afterwards the REJECT rules' packet counters are read. If any are above zero, the job fails and prints the rules.
   The checks' own exit status fails it as well.

Triggers: nightly, the Run workflow button, and pull requests that change the workflow or its script.

## Interfaces

- `.github/scripts/offline-run.sh <command…>`: runs the command offline as described and exits non-zero if the
  command fails or any outbound attempt was made.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| The suite runs with outbound network blocked except loopback | `verify-offline` job, "Offline verify" step |
| The smoke launch does too | `verify-offline` job, "Offline smoke launch" step |
| Any outbound attempt fails the job | The script's self-check step: a `curl` to a public host and a DNS lookup, each run through the script, must make it fail |
| Computer replay | Not in this half (see Scope) |

## Risks and open questions

- Spell-check is the one exception, and the user can switch it off (FR-IND-2). The owner chose to keep the
  common default: spell-check is on, and on Linux the spell checker downloads its dictionaries; none are bundled. The
  offline smoke launch runs with "Check spelling while typing" off (Settings › General). With it off, no dictionary
  is downloaded, and the job must show zero outbound attempts. There is no exemption in the check.
- Bot computers: with Docker present, the first start builds the bot image, which needs the network by design. The
  gateway launcher tests and the offline smoke launch use folder computers (`BOT_COMPUTER=folder`).
- Any other start-up connection the smoke launch makes is fixed in the app, not exempted in the check.
