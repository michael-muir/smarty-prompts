# #386 Email bridge: allow list, authentication and loop guard

Issue: #386 · Milestone: Phase 13 · Requirements: FR-MAIL-2, NFR-SEC-1 · Design: TRD §12 (13-3)

## Goal

Only the people the owner names reach a bot by email, forged mail and robots never do, and two bots can't answer
each other forever. The owner sees what was ignored.

## Scope

- In: address and `@domain` allow list entries; the ignored-senders log in the bridge status (50 at most); dropping
  an explicit SPF, DKIM or DMARC `fail`; ignoring the bridge's own mail, `Auto-Submitted`, `Precedence: bulk` (and
  junk, list, auto_reply) and `List-Id` mail; at most 20 emails per thread per hour.
- Out: the log's place in Settings (#387); replies (#385, which records sent Message-IDs in `state.sent`).

## Design

- `bridges/allow.ts` `onAllowList(bridge, userId)`: exact match for every app, as before; for `email`, also a
  case-insensitive address or the sender's `@domain` (no subdomains). The core's allow check uses it, so the adapter
  and the core agree.
- `AdapterHost` gains `bridge()` (the bridge as saved now, so allow-list changes apply without a restart) and
  `ignored(mail)`. The manager keeps each bridge's `IgnoredMail[]` in memory, newest first, `MAX_IGNORED` = 50, and
  shows it as `BridgeStatus.ignored`.
- The email adapter, for each email addressed to the bot:
  1. From the bot's own address, or a Message-ID the bridge sent: skipped silently (the owner may still write from
     the mailbox's own address to its alias).
  2. A sender not on the allow list: logged `not-allowed` before the message is read when the list gave the
     recipients. Mail is never marked read, so it stays unread in the mailbox.
  3. `failedAuth`: `spf=fail`, `dkim=fail` or `dmarc=fail` in Authentication-Results (`softfail`, `none`, `neutral`
     pass): logged `failed-auth`.
  4. `autoReply`: `Auto-Submitted` other than `no`, `Precedence` bulk/junk/list/auto_reply, or a `List-Id`: logged
     `auto-reply`.
  5. More than `MAX_PER_THREAD_HOUR` (20) in the thread within an hour: logged `too-many`.
  Each is remembered as seen, so it isn't looked at again.

## Interfaces

- `IgnoredMail { from, subject, at, reason: "not-allowed" | "failed-auth" | "auto-reply" | "too-many" }`;
  `BridgeStatus.ignored?: IgnoredMail[]`.
- `AdapterHost.bridge?()`, `AdapterHost.ignored?(mail)`.
- `onAllowList`, `failedAuth`, `autoReply`, `MAX_PER_THREAD_HOUR`, `MAX_IGNORED`.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Address and `@domain` allow list | `allow lists take addresses and @domains…` |
| Ignored senders logged (max 50), mail left unread | `strangers, forged mail…` (never fetched), `the bridge status lists at most 50…` |
| SPF/DKIM/DMARC fail dropped | `authentication failures…`, `strangers, forged mail…` |
| Own replies, Auto-Submitted, Precedence bulk ignored | same two tests |
| 20 per thread per hour | `strangers, forged mail…` (22 sent, 20 handed over, 2 logged) |

## Risks and open questions

- Authentication-Results is trusted as the provider wrote it; a sender could add a fake `fail` only to hurt
  themselves. A forged `pass` from an upstream hop isn't trusted for anything.
- The log is in memory: a restart clears it, as with recent chats.
