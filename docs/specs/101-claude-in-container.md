# #101 Bot containers: Claude Code runs inside the bot's container

Issue: #101 (part 2 of #27) · Milestone: Phase 4 · Bot's computer · Requirements: BX-1 · Story: US-17

## Goal

A Claude bot's tools (Bash, file reads and edits, search) run inside its container, as the built-in loop's did in
#100. Its app tools (cards, secrets, `run_command`) keep working.

## Design

### Claude Code in the image (`container/box/Dockerfile`)

The Agent SDK runs Claude Code as a native binary, one per platform; ours is `claude-agent-sdk-win32-x64`. The
container needs the Linux build of the same version: `@anthropic-ai/claude-agent-sdk-linux-<arch>@0.3.331`.

- **Download.** The image takes it from npm's tarball, for the build's architecture (`TARGETARCH`: amd64 or arm64).
- **Checking.** The tarball is checked against the sha512 the registry publishes, and the build fails on a
  mismatch.
- **Where it goes.** The binary is installed as `/usr/local/bin/claude`.
- **The version follows the SDK.** A test fails when the Dockerfile's version differs from the installed SDK's, so
  updating the SDK means updating the image. A changed Dockerfile gets a new tag (#100), so the image is rebuilt.

### Starting it in the container (`server/src/providers/claude-sandbox.ts`)

With a sandbox, the provider sets the SDK's `spawnClaudeCodeProcess`. The SDK then calls it with the command it
would have run on the host, its arguments, a working directory and an environment:

- **The command.** Replaced by `claude`, inside the container: `<cli> exec -i -w /home/box [-e NAME]… <container>
  claude <args>`, through `sandboxSpawn` (#100).
- **The arguments.** Passed on as they are: they're Claude Code's own flags (`--output-format stream-json`,
  `--model`, `--resume`…). Any argument equal to the host workspace path is mapped to `/home/box`.
- **The environment.** Only what Claude Code needs from it goes in:
  - `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL`;
  - the variables the SDK adds for its own use (`CLAUDE_CODE_*`, `CLAUDE_AGENT_*`);
  - `HOME=/home/box`.

  The host's PATH, user profile and other variables stay out. Values reach the container through the CLI's
  environment, never its command line (#100).
- **Stop.** The SDK stops the process by closing its stdin, then, after its grace period, by killing it. The kill
  also ends everything tagged for this run inside the container (`sandboxKill`), so nothing Claude Code started
  keeps running.

### Claude Code's state lives in the workspace

In the container, Claude Code's home is the workspace, so its sessions are in `/home/box/.claude`. They're files in
the bot's folder, kept across restarts and recreation (#100); resume and fork work as before.

- **Visible to the bot.** The bot can see its own session files. They hold only its own conversation.
- **Moving old sessions.** On the host, a Claude bot's sessions were in the user's
  `~/.claude/projects/<encoded workspace>/`. On a bot's first resume in a container, its session file (and its
  `<session>/` folder, if any) is copied into the workspace's `.claude/projects/-home-box/`. Only that bot's own
  session moves, never anything else of the user's. Without this, an existing conversation would fail to resume.

### The app's tools and labels

- **`run_command`.** The in-process MCP tool for commands with secrets runs through the shell tool, with the run's
  sandbox, so it runs inside the container too.
- **Labels.** Tool paths come from inside the container (`/home/box/notes.md`), so status rows and approval cards
  show them relative to `/home/box`.
- **The system prompt.** It tells Claude its computer is Linux, with the workspace as its home.
- **Settings.** The "Bot computers" description no longer lists Claude among the bots still on this computer.

### Review changes

- **Claude Code's stderr** is drained, so a full pipe can't stall it. Its last lines are logged when it stops with
  an error (a stopped container, a missing binary); the SDK doesn't read stderr from a custom process.
- **Moving a session** can't throw out of the run: a failure is logged, and Claude Code says plainly if it can't find
  the session.
- **Sessions move both ways.** A bot back on a plain folder (no runtime any more) has its container session copied
  out to the user's `~/.claude`, where Claude Code on the host looks.
- **Long workspace paths.** Where Claude Code shortened a long folder name, the session is found in the project
  folder that starts like it.
- **Labels.** Container paths are normalized (`..` resolved) before mapping. One that leaves home shows as the
  container path it is, never as a file on this computer.
- **Stop while starting.** A run already stopped as Claude Code starts kills it at once, and the abort listener goes
  when it exits.
- **Proxies.** `HTTP(S)_PROXY`, `NO_PROXY` and `ALL_PROXY` pass in, matched in any case. A CA bundle named by path
  doesn't: that path is on the host.
- **Host paths in arguments.** Arguments under the workspace map to `/home/box/…` too.

**Accepted: the bot can edit its own session history.** Claude Code's sessions live in the workspace (its home), so
the bot can read and change them, which it couldn't when they were in the user's `~/.claude`.

- **Why keep them there.** Keeping them in the container instead, outside the mount, would lose every conversation
  whenever the container is recreated (a new image, #100).
- **What's at stake.** They hold only that bot's own conversation, and the bot already shapes its context through
  its own files. A tampered history affects only that bot's next replies.

## Interfaces

```ts
claudeSpawner(sandbox: SandboxRef, workspaceDir: string): Options["spawnClaudeCodeProcess"]
containerEnv(env: Record<string, string | undefined>): Record<string, string>
moveSessionIn(workspaceDir: string, sessionId: string, claudeHome?: string): boolean
```

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| A Claude bot's tools run inside its container | `claude-sandbox.test.ts`: the spawner runs `exec … claude <args>` with only the allowed environment; the provider passes it when there's a sandbox; live check |
| The app's own tools keep working | `claude-sandbox.test.ts`: `run_command` gets the sandbox; live check: a card in a container run |
| Can't read or write the host outside its container | live check: Claude asked to read a host path gets "No such file" |

Also tested:

- the Dockerfile's version equals the SDK's;
- an old session is moved in once, and nothing else is touched.

**Live check:** a Claude bot in container mode (the owner's key, a few cents). Ask it to run `uname -a; pwd` (with
the card approved), to write a file, and to read `/mnt/c/Windows/win.ini`.

## Manual check (2026-11-28)

Through a gateway in container mode on the owner's Podman, with a Claude bot on `claude-haiku-5-5` and the owner's
key (a few cents):

1. **The image.** It rebuilt with Claude Code once (a new tag), and the checksum passed.
2. **"Run `uname -s; whoami; pwd; ls /mnt; cat /mnt/c/Windows/win.ini`, then write hello.txt".**
   - Approval cards came for both the command and the write.
   - Output: `Linux`, `root`, `/home/box`, and "`/mnt/c/Windows/win.ini`: No such file or directory".
   - `hello.txt` ("box") appeared in the bot's workspace folder on the host.
3. **A second message** ("what word did you write?", no tools) resumed the session and answered "box".
   - The session is in the workspace's `.claude/projects/-home-box/`.
   - Nothing was written to the owner's `~/.claude/projects` for this bot.

