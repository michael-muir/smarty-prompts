# #346 Background-process shell test: deterministic on Windows

Issue: #346 · Found during #342 (`npm run verify` failed once on Windows, passed on rerun and in CI)

## Goal

The test "a command that leaves a background process running still returns" passes every time on every OS, and
really tests what its name says.

## Cause

- The command starts `node`, which starts a grandchild `node` that inherits the output pipes and waits 4 seconds.
- On Windows, Node (libuv) puts a non-detached child in a job object that kills it when its parent exits. So the
  grandchild died with the middle `node`, and the pipes usually closed at once (about 0.4 s). The test was not
  testing a surviving background process on Windows at all.
- Whether the pipes closed before or after the shell's `exit` event was a race. When they hadn't, `runShell` waited
  its 2 s grace period. With PowerShell and two Node startups on a busy machine (`npm run verify` runs test files in
  parallel), that added up to more than the test's 3.9 s wall-clock budget.

`runShell` itself is correct: it returns 2 s after the shell exits when a background process holds the pipes.

## Design

- The grandchild is spawned `detached`, so it survives on Windows too, and lives 60 s.
- The middle `node` writes the grandchild's pid to a file in the workspace.
- The test asserts exit code 0, no timeout, and that the grandchild is still alive when `runShell` returns. No
  wall-clock budget.
- The grandchild is killed in `finally`.

## Acceptance

- The test passes 100 times in a row on Windows (manual check, recorded in the PR).
- `npm run verify` passes; CI passes on Windows and Linux.
