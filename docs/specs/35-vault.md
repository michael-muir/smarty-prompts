# #35 Vault and secrets

Issue: #35 · Milestone: Phase 6 · Builds on #20 (secret card), #31 (approval cards), #33 and #34 (Settings pages)

## Goal

Users can keep logins, payment cards and contact info in one encrypted vault. A bot can ask to use an item, and
after the user approves, the secret parts reach the bot's commands as environment variables. The AI never sees a
password, card number or security code.

## Decisions (owner, 2026-12-01)

- **Built-in vault only.** Items are kept in the system keychain. 1Password is out of scope.
- **Cards:** they can be saved, but every use needs an approval card that names the site and the card. Cards never
  get a standing grant.

## Scope

- **In:**
  - A vault of three kinds of item:
    - **Logins:** title, username, password, sites, notes.
    - **Payment cards:** nickname, holder name, number, expiry, security code, billing address.
    - **Contact info:** title, name, email, phone, address.
  - Settings › Vault:
    - Tabs (All, Logins, Payments, Contacts) with counts.
    - Search.
    - "New item" with a choice of kind.
    - Edit and delete.
    - For logins and contact info, the bots that may use the item without asking.
  - Two bot tools, `list_vault` and `use_vault_item`, offered by the built-in loop and Claude.
  - An approval card for each use, unless the bot has a standing grant for a login or contact item.
  - Delivery: the secret fields of an approved item become environment variables for the bot's commands for the
    rest of that run. They are cut out of everything the model and the transcript see.
  - Deleting a bot removes its grants.
- **Out:**
  - **1Password and other password managers:** an owner decision (above).
  - **Showing or copying a saved password, card number or security code in the app.** Secret fields are
    write-only once saved: Edit shows "Saved" and an empty field that replaces the value when filled. A later
    issue can add a reveal behind the system's own sign-in prompt.
  - **Bots saving new items** (for example after signing up for a site). Bots can still ask for one-off secrets
    with the #20 secret card.
  - **Codex and Cursor.** Their commands run in a process whose environment is fixed when the thread starts, and
    their output reaches the model before the app can redact it, the same limit as bot secrets in #20. They don't
    get the vault tools, and the bot instructions don't mention the vault to them.
  - **Purchases with passkeys, virtual cards and spend limits.** These are Grok Bot features tied to its own
    payment service.
  - **Importing from a browser or a CSV file.**

## Reference

- `reference/screens/23-settings-Vault.png` shows the layout: tabs All, Logins and Payments with counts, then a
  More menu, a "Search Vault" field, a "New item" button with a menu, and the empty state "Nothing saved yet. Add a
  login, card, or contact info with New item."
- The decoded schema (`reference/raw/proto-schemas.txt`):
  - `GrokBotVaultCredential{title, username, notes, sites[], kind, card?, contact?}`;
  - `GrokBotVaultCard{brand, last4, exp_month, exp_year, holder_name, billing_address, nickname}`;
  - `GrokBotVaultContact{address, email, more{emails, phones}}`.
- The reference posts credential-request cards with the target site, plus `confirmed_add_site` when the site isn't
  one of the login's sites.
- The words, layout and code are our own.

## Design

### Where each part is kept

| Part | Where |
| --- | --- |
| Item list: id, kind, title, sites, username, card brand, last 4 digits, expiry, holder name, contact name, standing grants | `vault.json` in the data folder |
| Everything else: password, notes, card number, security code, billing address, contact email, phone and address | Keychain, one JSON value per item at `vault:<id>:<rev>` |

- **Why the `<rev>`:** an edit writes the new value under a new `<rev>`, saves the list, then deletes the old key.
  A keychain that fails halfway leaves the item as it was. `vault.json` records each item's current `<rev>`.

- **The secret store:** the same one bot secrets use, which is the keychain, or the encrypted file on Linux without
  one (#118).
- **Long values:** each value goes through `ChunkedSecrets` from #34, since notes and addresses can be long.
- **The file:** holds only what the list shows. A card's number is reduced to its brand and last four digits
  before the file is written.
- **Keychain unavailable:** a save refuses with a plain error and nothing is half written. Everything is checked
  first, then the secrets are written under a new key, then the file.

### Server

**`server/src/vault/store.ts`:** `VaultStore(dataDir, secrets)`.

- `list()` returns `PublicVaultItem[]`, with no secret field.
- `create(NewVaultItem)` checks:
  - the kind's required fields: a login needs a title and a password; a card needs a number that passes the Luhn
    check, an expiry that isn't past and a 3 or 4 digit code; contact info needs a title and at least one field;
  - lengths;
  - sites, which are host names. The user may type a URL; only its host is kept, lower case.
- `update(id, VaultChange)`: a missing secret field keeps the old value, and an empty string clears an optional
  one.
- `remove(id)` deletes the item's secrets, then the item.
- `secretsOf(id)` returns the item's secret fields, read when a bot uses the item. It is never logged or returned
  by the API.
- `removeBot(botId)` drops the bot from every grant.

**`server/src/vault/access.ts`:** `vaultAccess(store, bot, grantRun)` gives a run's view of the vault.

- **`list()`** is text for the model: one line per item with its id, kind and title; the sites and username for a
  login; the brand, last 4 digits and expiry for a card; the name for contact info. It shows no password, card
  number, code, email, phone or address.
- **`use(ref, site, reason, opts)`:**
  1. **Find the item** by id or exact title. If there is none, the model is told to call `list_vault`.
  2. **The site** is a host name, required for logins and cards. A site that isn't one of a login's sites is
     allowed, but the card says so ("not one of its saved sites").
  3. **Approval:**
     - A card always asks.
     - A login or contact item asks unless the bot is in its `grants`.
     - The card's summary is plain prose, for example: `Use your login "GitHub" (me@example.com) on github.com?`
       or `Use your Visa ending 4242 on shop.example.com?`, followed by the bot's reason.
  4. **Allowed:** `grantRun(vars)` adds the secret fields to the run's environment, and the answer lists the
     variable names, plus the non-secret fields as text.
  5. **Denied:** the model is told the user said no, with the reason.

**Variable names:** `VAULT_<SLUG>_<FIELD>`. The slug is the title in upper case with non-alphanumerics replaced by
`_`, cut to 24 characters. If two items in one run would share a slug, the second gets `_2`.

| Kind | Variables (secret, in the environment) | Text for the model |
| --- | --- | --- |
| Login | `_PASSWORD` | username, sites, notes |
| Card | `_NUMBER`, `_CVC` | holder name, expiry (MM/YY), billing address |
| Contact | (none) | name, email, phone, address |

- **Notes and billing addresses:** they go to the model as text because the bot needs them to fill a form. The
  approval card says what the bot will see.
- **Contact info:** there is no secret in it, so its use is just an approval and the text.
- **The run's grants:** they live in a `Map` that the gateway builds per run. `RunRequest.secrets()` returns the
  bot's own secrets merged with the vault values granted in this run, so the existing paths work unchanged:
  - the loop's shell tool and Claude's `run_command` put them in the environment;
  - `redact` cuts them from every tool result, and Claude's `PostToolUse` hook redacts its own tools too.
- **When the run ends,** the map is dropped. A later run must ask again (or rely on a standing grant).
- **Security codes:** `redact` skips values under 4 characters, which would let a 3 digit security code through.
  Names starting with `VAULT_` are redacted at 3 or more characters. These values live only for one run, so
  hiding a stray "123" in that run's output is the safer trade.

**Tools** (`server/src/vault/tools.ts`):

- **`list_vault()`:** read-only, no card.
- **`use_vault_item({ item, site?, reason })`:** the approval described above.
- **Which providers get them:** both are offered by the built-in loop and by Claude's in-process MCP server, only
  when the run has `vault` access, which the gateway gives to loop and Claude runs.
- **What the descriptions say:** to use `$VAULT_…` in commands (Claude through `run_command`), never to print them,
  and that a card is approved once per use.

**Gateway:**

- `vaultFor(botId)` supplies the access.
- `deleteBot` calls `vault.removeBot`.
- The bot instructions get one line about the vault, for loop and Claude runs only.

**HTTP** (`http.ts`):

| Route | What |
| --- | --- |
| `GET /vault` | `PublicVaultItem[]` |
| `POST /vault` | Create, from `NewVaultItem`. Returns the public item. |
| `GET /vault/:id` | `{item, details}`: the private details (notes, addresses, email, phone) the edit dialog shows |
| `PUT /vault/:id` | A whole edit, from `VaultInput`. A missing password, number or code keeps the saved one. |
| `DELETE /vault/:id` | Delete |

- Errors carry the field's problem, never a value.
- Request bodies holding secrets are never logged. The HTTP layer already logs no bodies; a test checks this.

### App

**Settings › Vault** (`settings/VaultPage.tsx`, `vault/vault-view.ts`, `vault/VaultItemDialog.tsx`,
`vault/vault.css`):

- **The top row:**
  - tabs All, Logins, Payments and Contacts, each with its count;
  - a search field that matches the title, username, sites, card nickname and contact name;
  - a "New item" menu with Login, Payment card and Contact info.
- **The list:** each row shows a kind icon, the title, and a short line under it: the username and first site, the
  brand and last 4 digits with the expiry, or the contact name and "Contact info". Clicking a row opens the edit
  dialog.
- **Empty state:** "Nothing saved yet. Add a login, card or contact info with New item." A search with no match
  says "Nothing matches."
- **The dialog,** one per kind, uses the #34 dialog styles:
  - **Login:** title, username, password (masked), sites (one per line), notes.
  - **Card:**
    - nickname, holder name, number (digits and spaces), expiry (MM/YY) and security code;
    - an optional billing address: line 1, line 2, city, region, postal code, country.
  - **Contact:** title, name, email, phone, address.
  - **Saved secret fields** show "Saved. Type to replace." and stay empty.
  - **"Bots that can use it without asking":** a checkbox per bot, for logins and contact info only. Cards say
    "Bots ask you every time they use a card."
  - **Buttons:** Delete (with a confirm step), Cancel and Save.
- **Approval cards** for `use_vault_item` read as prose, like routine cards: the question, then the bot's reason
  and what it will see.
- **IPC:**
  - `listVault`, `addVaultItem`, `updateVaultItem` and `removeVaultItem`, with shape checks in `shared/ipc.ts`.
  - The main process never logs their arguments.
  - The renderer clears secret inputs as soon as a save succeeds and never keeps them in a draft.

## Interfaces

```ts
// server/src/types.ts
const VAULT_KINDS = ["login", "card", "contact"] as const; type VaultKind
interface VaultAddress { line1: string; line2?: string; city: string; region?: string; postalCode: string; country: string }
interface VaultItem {                                // vault.json and every list: no secret, no private detail
  id: string; kind: VaultKind; title: string; createdAt: number; updatedAt: number;
  grants: string[];                                  // bots that may use it without asking; always [] for a card
  username?: string; sites?: string[];               // login
  brand?: string; last4?: string; expMonth?: number; expYear?: number; holder?: string;   // card
  name?: string;                                     // contact
}
interface VaultDetails { notes?: string; billing?: VaultAddress; email?: string; phone?: string; address?: VaultAddress }
interface VaultInput {                               // a new item, or a whole edit of one
  kind: VaultKind; title: string; grants?: string[];
  username?: string; password?: string; sites?: string[]; notes?: string;
  holder?: string; number?: string; expMonth?: number; expYear?: number; cvc?: string; billing?: VaultAddress;
  name?: string; email?: string; phone?: string; address?: VaultAddress;
}                                                    // on an edit, a missing password, number or code keeps the saved one
interface VaultAccess {
  list(): string;
  use(ref: string, site: string | undefined, reason: string, opts: { signal: AbortSignal; requestApproval }):
    Promise<{ ok: boolean; text: string }>;
}
RunRequest.vault?: VaultAccess
botInstructions(bot, { vault?: boolean })

// server/src/vault/
class VaultStore { list; get; find; details; secretsOf; create; update; remove; removeBot }
vaultAccess(store, botId, grantRun): VaultAccess; question(item, site, reason): { prompt; detail }; slugOf(title)
VAULT_TOOLS: list_vault, use_vault_item          // kept out of HOSTED_TOOLS, so Codex never declares them
```

## Test plan

| Acceptance criterion (issue: "Encrypted logins, cards and contact info; secret injection; approval cards") | Shown by |
| --- | --- |
| Encrypted logins, cards and contact info | `vault store: secret fields go to the secret store, the file holds only the list` (reads `vault.json` and checks no password, number, code, email or address is in it) |
| Secret injection | `vault: an approved login's password reaches the bot's commands as $VAULT_…_PASSWORD, in the same run`; `vault: the grant ends with the run` |
| Never in the model context or transcript | `vault: the model and transcript see names, never values` (searches every model request, transcript line, the data folder and captured console for the password, number and code); `redact: VAULT_ values of 3 characters are cut` |
| Approval cards | `vault: a card asks every time, even for a bot in its grants`; `vault: a granted login is used without a card`; `vault: a denied use gives nothing`; review scene `vault-approval` |
| Settings › Vault | `app vault-view` tests (tabs, counts, search, row lines, form problems, form to request); review scenes `settings-vault` (against `23-settings-Vault.png`), `vault-item` and `vault-approval`, dark and light |

Other tests:

- `vault store: card checks` (Luhn, past expiry, code length), `site hosts from URLs`, `update keeps unchanged
  secrets`, `remove deletes secrets`, `an unavailable keychain changes nothing`.
- `vault: deleting a bot drops its grants`.
- `vault: Codex and Cursor runs aren't offered the vault tools`.
- `vault http: routes, and errors never echo a value`.

## Risks and open questions

- **What a bot does with a value is up to its commands.** An approved password is in the environment for the rest
  of the run, and a command can send it anywhere it reaches. The approval card names the site so the user can judge.
  Container bots (#100) limit what else is reachable.
- **Redaction is textual.** An encoded copy (base64, split strings) isn't caught, as with #20.
- **Cards in a routine:** a routine that needs a card waits for the approval like any other card.
