# #170 (part 2) Each bot chooses its sandbox provider

Issue: #170 · Milestone: Phase 7 · Every device, any backend · Requirements: P-BOX-2, FR-SB-3 · Design: TRD §2.6

## Goal

Each bot picks where its computer runs: Docker or Podman on this computer (the default), Boat, Daytona, E2B, or a
plain local folder. Switching keeps the bot's files. The vendors' API keys are saved in the secret store and are
never sent back.

## Scope

- In (server only):
  - `server/src/sandbox/local.ts`: the local-folder provider. The workspace is the bot's folder in the workspace
    store (#168), and commands run in it on this computer, as folder mode does today.
  - `server/src/sandbox/registry.ts`: the provider registry. It lists the providers, keeps each bot's choice, moves
    a bot with `switchProvider` (#168) and saves or removes vendor keys.
  - `server/src/main.ts`: builds the registry (Docker when a container runtime is found, the local folder, and the
    three cloud providers reading their keys from the secret store) and gives it to the HTTP server.
  - `/api/v1` routes (below), behind the existing auth (#160).
- Out:
  - Desktop and live view on cloud providers. This waits on an owner decision about the desktop image on each
    vendor.
  - The Settings UI for the choice and the keys (app and web clients): a follow-up.
  - Running agent CLIs and computer tools in a cloud sandbox. Runs still use the computer of #100 (container or
    folder). This issue stores the choice and moves the files. The run path reads the registry in a follow-up.

## Design

**Registry.** `SandboxRegistry` holds the providers that exist on this gateway, by id. Docker is there only when a
container runtime was found. The default is `docker` when it is there, and `local` otherwise. Choices are saved
in `DATA_DIR/sandbox-choices.json` (`{botId: providerId}`), written through a temporary file and a rename. A bot
with no entry uses the default.

**Choosing.** `choose(botId, id, signal)`:

1. Refuses an id that isn't registered ("… isn't available on this gateway").
2. Refuses a cloud provider without a key, before touching anything, with "Add a Boat API key in Settings to use
   Boat sandboxes." (Daytona and E2B in the same way, "an E2B").
3. Does nothing when the bot already uses it.
4. Otherwise calls `switchProvider(botId, from, to, store, signal)`. This stops and exports on the old provider,
   then ensures and imports on the new one. Only then is the choice saved, so a failure leaves the bot where it
   was.

One choice at a time per bot: a second one while the first is moving gets an error.

**Keys.** Saved in the secret store under `sandbox.boat`, `sandbox.daytona` and `sandbox.e2b`. The cloud providers
read them at call time. No route returns a key, only whether one is saved.

## Interfaces

```ts
// server/src/sandbox/registry.ts
export type SandboxVendor = "boat" | "daytona" | "e2b";
export const sandboxKeyAccount: (v: SandboxVendor) => string; // "sandbox.<vendor>"
export interface SandboxOption {
  id: SandboxProviderId;
  label: string;
  needsKey: boolean;
  hasKey: boolean;
}
export class SandboxChoiceError extends Error {} // the user can fix it: 400
export class SandboxRegistry {
  constructor(opts: {
    dataDir: string;
    providers: readonly SandboxProvider[];
    secrets: SecretStore;
    store: WorkspaceStore;
  });
  readonly defaultId: SandboxProviderId;
  options(): SandboxOption[];
  choiceOf(botId: string): SandboxProviderId;
  providerOf(botId: string): SandboxProvider;
  choose(botId: string, id: string, signal: AbortSignal): Promise<SandboxProviderId>;
  setKey(vendor: SandboxVendor, key: string): void;
  removeKey(vendor: SandboxVendor): void;
}
```

HTTP (also under `/api/v1`):

| Route | Answer |
| --- | --- |
| `GET /sandboxes` | `{default, providers: SandboxOption[]}` |
| `PUT /sandboxes/:vendor/key {key}` | 204; 400 without a key or for a provider without keys; 503 when the store is unavailable |
| `DELETE /sandboxes/:vendor/key` | 204 |
| `GET /bots/:id/sandbox` | `{provider}` |
| `PUT /bots/:id/sandbox {provider}` | 200 `{provider}`; 400 with the plain reason (missing key, unknown); 409 while the bot is running or already moving; 502 when the move fails |

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Each bot chooses its provider; the default is docker, or local without containers | `sandbox-registry.test.ts`: "the default and a saved choice" |
| Switching carries the files over | `sandbox-registry.test.ts`: local to Boat (emulator) and back, the file is there each time |
| A provider without a key gives a plain error | `sandbox-registry.test.ts`: "Add a Daytona API key in Settings" before anything moves |
| A failed move leaves the bot where it was | `sandbox-registry.test.ts`: a provider whose ensure fails |
| Routes behind auth, keys never returned | `sandbox-http.test.ts`: set and remove a key, list shows only `hasKey`, no body contains the key; a request without the token gets 401 |
| The local provider works | `sandbox-local.test.ts`: the sandbox contract against the local folder |

All offline, against the existing emulators.

## Risks and open questions

- Moving out of Docker starts the bot's container to export its files. This is slow but correct.
- Desktop and live view on cloud providers waits on the owner (see Scope).
