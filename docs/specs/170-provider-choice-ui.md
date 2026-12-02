# #170 Where bots' computers run: the UI

Issue: #170 · Builds on `docs/specs/170-provider-choice.md` (server, merged in #240) · Design: TRD §2.6

## Goal

The person can:

- see where bots' computers can run;
- add or remove the cloud vendors' keys;
- move one bot's computer to another provider, after a clear confirmation.

## Design

### Calls

These go through the client, the call table and the desktop IPC checks:

| Call | Route | What it does |
| --- | --- | --- |
| `sandboxes()` | `GET /sandboxes` | Returns `{default, providers: [{id, label, needsKey, hasKey}]}` |
| `setSandboxKey(vendor, key)` | `PUT /sandboxes/:vendor/key` | Saves a vendor's key |
| `removeSandboxKey(vendor)` | `DELETE /sandboxes/:vendor/key` | Removes a vendor's key |
| `botSandbox(botId)` | `GET /bots/:id/sandbox` | Reads a bot's provider |
| `setBotSandbox(botId, provider)` | `PUT /bots/:id/sandbox` | Moves the bot, which can take minutes |

### Settings › Computer, "Where bots' computers run"

- A new section after "Bot's computer" lists every provider. Each row shows its name, "Default" for the
  gateway's default, and its key state.
- A cloud vendor (`needsKey`) gets:
  - a password field and **Save** while there's no key;
  - "Key saved" and **Remove** once there is one.
- A key is never shown back.
- Errors are shown plainly in the section. A 503 says the keychain is unavailable.

### Bot panel, Computer card

The card gets a "Runs on" row with a **Move** button. Pressing it opens a small dialog:

- **Choosing:** the dialog lists the providers. Those that need a key and have none are disabled, with "Add its
  key in Settings › Computer".
- **Confirming:** picking one shows the confirmation "Files move to <provider>. The bot can't work until the
  move is done; this can take a few minutes." with **Move** and **Cancel**.
- **Moving:** the dialog shows "Moving…" and keeps focus. Escape doesn't cancel a move under way, since the
  gateway would stop it halfway.
- **Errors** are shown in the dialog in the server's own words, so the person can act:
  - 400: the provider is unknown, or its key is missing;
  - 409: the bot is working, or a move is already under way;
  - 502: the move failed, and the files stay where they were.
- **Success:** the row updates and the computer card refreshes.

### Visibility and styling

- Both parts appear only when the gateway answers `GET /sandboxes`. In the review fixtures that's only the new
  scenes, so every earlier capture is unchanged.
- Tokens only. Focus is kept inside the dialog. Escape and focus return work as in the other dialogs.

### Review

- **New scenes:** `settings-sandboxes` (Settings › Computer with the section) and `bot-sandbox` (the move
  dialog at its confirm step).
- **References:** neither has a reference shot.

## Test plan

| Check | Shown by |
| --- | --- |
| Pure labels and states (key state, confirm text, which providers can be picked) | `packages/ui/test/sandbox-choice.test.ts` |
| IPC checks the new calls | `ipc: sandbox calls are checked` |
| Scenes and unchanged captures | `review-scenes.test.ts`; manual look at `npm run review` |
