# #31 Approvals and standing grants for local actions

Issue: #31 · Milestone: Phase 5 · Local executor · Requirements: LX-2, UI-2 · Story: US-21

## Goal

Nothing acts on the user's computer without the user's say-so. Each local request (#30) needs either a one-time
approval on a card, or a standing grant the user made earlier and can review and revoke in Settings. As in the
reference (BEHAVIOR.md §6, screens 23-settings-Computer and 23-settings-Permissions), the decision is `allow`, `ask`
or `refused`, and it's made **on the user's computer**, so a gateway elsewhere can't grant itself anything.

## Design

### Rules (`server/src/local/grants.ts`, shared types in `types.ts`)

A **rule** is a standing decision the user made:

```ts
type LocalKind = "exec" | "upload" | "download" | "list" | "open";
type LocalRule = {
  id: string;
  botId: string | "*";      // one bot, or every bot
  kind: LocalKind;
  match?: string;           // exec: the command, or a prefix ending in " *"; the others: a folder the path is in
  decision: "allow" | "refused";
  createdAt: string;
};
type LocalGrants = { execution: "ask" | "off"; rules: LocalRule[] };
```

**Where they're kept.** `<helper data>/local-grants.json`, next to the audit log, on the user's computer. The app's
main process writes the file (from a card's "Always allow", and from Settings). The helper reads it for each request,
so a change applies to the next one.

**`decide(grants, botId, action)`** is pure:

1. **Off.** With `execution: "off"`, every request is `refused`.
2. **The matching rules** are those for this bot or every bot, of this kind, whose `match` fits (or that have none).
3. **Refused wins.** If any matching rule is `refused`, the request is `refused`.
4. **Then allow.** Otherwise, if any is `allow`, the request is `allow`, and the result names that rule.
5. **Otherwise ask.** That's deny by default: nothing runs until the user says yes.

**Matching:**

- **exec:** `match` is the exact command, or a prefix ending in ` *`. For example, `git *` covers `git status` and
  `git log`, but not `gitk`.
- **Paths:** `match` is a folder, and a path inside it fits. Paths are compared after resolving them, ignoring case on
  Windows and macOS.

### The helper's check (`helper.ts`)

This replaces #30's shape check. A request runs only if one of these holds:

- **A grant.** `authorizedBy.grant` names a rule that exists now, and `decide` gives `allow` with that rule. A rule
  that has been revoked, or that a newer `refused` rule overrides, fails.
- **An approval.** `authorizedBy.approval` names an approval the app sent the helper over the IPC channel. It's for
  this bot and exactly this action, it's unused (each approval is good once), and it's at most 10 minutes old.
  `decide` must not give `refused`, so "off" and "never" still win.
  - A request can arrive a moment before its approval does, so the helper waits up to 2 s for it.

Anything else is refused: "No approval or standing grant allowed this."

**`check` requests.** These are a new kind, `{kind: "check", botId, action}`. The helper answers with
`{decision, rule?}` from `decide`, and runs nothing. The gateway uses the answer to decide whether to show a card. A
check isn't audited; the request that follows is.

### The gateway's side (`server/src/local/gate.ts`)

```ts
act(botId, action, run: { requestApproval; signal; onOutput? }): Promise<LocalResult>
```

This is what #112's bot tools will call.

1. `check`.
   - `refused`: the result says so ("You've set this not to be allowed.", or "Running things on your computer is
     turned off.").
   - `allow`: it runs with `{grant: rule}`.
2. `ask`: an approval card. It's `requestApproval({tool: "your computer", summary, input: {local: action, machine}})`.
   The summary is short and specific, for example "Run on Workstation: `git status`" or "Copy report.md to
   C:\Users\…\Desktop".
3. **Allowed:** it runs with `{approval: <the card's id>}`. The gateway's `requestApproval` now returns the card's id
   with an allow (`{allow: true, cardId}`).
4. **Denied:** a refused result with the user's reason.

### The card (`ApprovalCard.tsx`)

A local approval shows the computer and the action, and three choices:

- **A, Allow once.**
- **B, Always allow.** "Always allow `git *` for Nova" for a command (the first word and a `*`, as suggested;
  this is the one place a rule's scope is chosen), and "Always allow Nova in `<folder>`" for files.
- **C, Deny,** with an optional reason, as now.

**Answering goes through main** (`answerLocalApproval`). Main first sends the helper `{type: "approved", approval,
botId, action}`, then adds the rule for "Always allow", then answers the card on the gateway. That order means the
helper knows about the approval before the request reaches it. The action main forwards is the one the card showed.

### Settings

**Computer › Your computer** (new, above "Bot's computer", as in the reference):

- **"This computer":** its name and whether it's connected, "Online now" or "Not connected".
- **"Execution on this computer":** "Ask every time" (the default) or "Off". The description: "Let bots open files
  and run tasks on your computer. You approve each one, unless you've allowed it before."

**Permissions** (a new page, after Computer):

- **"Allow without asking":** the `allow` rules. Each row shows the bot (or "Every bot"), what it covers (for example
  "Commands: `git *`" or "Files in C:\Users\…\Projects"), when it was made, and **Remove**.
- **"Never allow":** the `refused` rules, in the same form.
- **Empty lists** say "Nothing yet. When you choose Always allow on a card, it's listed here."

Adding rules by hand is left for later (#112 or after); cards make them for now.

### IPC (`app/src/shared/ipc.ts`)

- `localStatus` (gateway `GET /local/status`);
- `localGrants`;
- `setLocalExecution(mode)`;
- `removeLocalRule(id)`;
- `answerLocalApproval(botId, entryId, decision, action, remember?)`.

Main checks every argument's shape.

## Out of scope

- **The bot tools that call `act`:** #112. Until then the gate is exercised by tests, and the card by the review
  fixtures and a manual check.
- **Rules added by hand,** and per-app permissions (the reference's "App permissions").

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Decisions: allow, ask, refused; deny by default | `grants.test.ts`: `decide` across off, refused over allow, bot and every-bot rules, command and path matching (with case), and nothing matching gives ask |
| Approval cards for local requests | `gate.test.ts`: a check that asks shows a card, Allow runs it with the card's id, Deny refuses it with the reason, and an allow rule skips the card; `settings-pages.test.ts`/`local-approval.test.ts` (app): the card's labels and the suggested rule; review capture of the card |
| Standing grants stored locally | `grants.test.ts`: the store saves, reads back and refuses a damaged file (treated as no rules, execution "ask"); main writes it |
| Settings, Permissions page to list and revoke grants | Permissions page in the review capture; manual check: a rule made from a card is listed, then removed |
| Revoking a grant applies to the next request | `local.test.ts`: a request with a grant runs; after the rule is removed, the next one with the same grant is refused |
| No request runs without an approval or a grant | `local.test.ts`: an unknown approval, a used one, one for another action or bot, an old one, one under "off" or a "never" rule, and an unknown grant are all refused, and nothing runs |

## Manual check (2026-11-29)

In the built app (`npx electron .`), with an isolated profile and data folder, and a rule seeded in
`<userData>/local/local-grants.json`:

1. **Settings › Computer.** "Your computer" shows "This computer: Workstation · Online now", which is the real
   helper's connection. "Execution on this computer" reads "Ask every time".
2. **Execution.** Switching it to Off, then back, wrote `"execution": "off"` and then `"ask"` to the rules file.
3. **Settings › Permissions.** The seeded rule is listed as "Every bot: Commands: git * · Added Nov 28, 2026".
   Remove took it off the page and out of the file (`"rules": []`). The empty lists read as planned. "Never allow"
   got its own empty text after this check.
4. **The card.** It's in the review capture (`local-approval`): "Allow SmartyPrompt to do this on Workstation?",
   with "Allow once", "Always allow git * for SmartyPrompt" and "Deny". Its path to the helper is covered by
   `gate.test.ts` and `local.test.ts`. Nothing in the app makes requests until #112.
5. **Quitting** left no app, gateway or helper process.
