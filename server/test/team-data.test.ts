// Teams (#285): each person's memory, vault and connected apps stay theirs on shared bots; authors; who answers cards.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectorHub } from "../src/connectors/hub.ts";
import { ConnectorStore } from "../src/connectors/store.ts";
import type { MailDeps } from "../src/mail/mailboxes.ts";
import { MailboxStore } from "../src/mail/store.ts";
import { MemoryStore } from "../src/memory/store.ts";
import { PushNotifier } from "../src/push/notifier.ts";
import { RoomStore } from "../src/rooms/store.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { teamInfo } from "../src/teams/info.ts";
import { dataOwner, mailboxKey, owns } from "../src/teams/owner.ts";
import type { AgentProvider, RunCallbacks, RunOutcome, RunRequest, TranscriptEntry } from "../src/types.ts";
import { VaultStore } from "../src/vault/store.ts";
import { member, owner, type Signed, withTeamGateway } from "./team-helpers.ts";

/** Records each run's request; with `ask`, waits on an approval card first. */
class RecordingProvider implements AgentProvider {
  readonly id = "fake" as const;
  readonly requests: RunRequest[] = [];
  ask = false;
  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.requests.push(req);
    if (this.ask) {
      const d = await cb.requestApproval({ tool: "run_command", summary: "Run ls", input: {} }, req.signal);
      cb.emit({ type: "text", blockId: "t", text: d.allow ? "Allowed." : "Denied." });
    } else cb.emit({ type: "text", blockId: "t", text: "Done." });
    return { status: "finished" };
  }
}

test("data owner: records from before teams are the team owner's; local mode sees all", () => {
  const mia = dataOwner("mia", "mia");
  const bo = dataOwner("bo", "mia");
  assert.equal(owns(mia, undefined), true);
  assert.equal(owns(bo, undefined), false);
  assert.equal(owns(bo, "mia"), false);
  assert.equal(owns(bo, "bo"), true);
  assert.equal(owns(dataOwner(undefined, undefined), "anyone"), true);
  // The launch token on a gateway with accounts acts as the team's owner.
  assert.deepEqual(dataOwner(undefined, "mia"), { id: "mia", teamOwner: true });
});

test("team data: a push about a bot reaches only the devices of people who can see it", async () => {
  const sent: string[] = [];
  const notifier = new PushNotifier(
    {
      pushTargets: () => [
        { deviceId: "d1", kind: "ntfy", target: "mia-phone", accountId: "mia" },
        { deviceId: "d2", kind: "ntfy", target: "bo-phone", accountId: "bo" },
      ],
      clearPush: () => {},
    },
    [
      {
        kind: "ntfy",
        enabled: () => true,
        send: async (target) => {
          sent.push(target);
          return { ok: true };
        },
      },
    ],
    (accountId, botId) => accountId === "mia" || botId === "shared",
  );
  notifier.notify({ event: "run_finished", botId: "nova" });
  await notifier.settled();
  assert.deepEqual(sent, ["mia-phone"]);
});

type T = {
  base: string;
  mia: Signed;
  bo: Signed;
  provider: RecordingProvider;
  memory: MemoryStore;
  vault: VaultStore;
  connectors: ConnectorStore;
  entries: () => TranscriptEntry[];
};

async function withTeam(run: (t: T) => Promise<void>): Promise<void> {
  const provider = new RecordingProvider();
  let stores: { memory: MemoryStore; vault: VaultStore; connectors: ConnectorStore } | undefined;
  await withTeamGateway(
    async ({ base, gateway, auth, store, dir }) => {
      if (!stores) throw new Error("no stores");
      gateway.useMemory(stores.memory);
      gateway.useVault(stores.vault);
      gateway.useTeam(teamInfo(auth));
      gateway.useRooms(new RoomStore(dir));
      const mia = await owner(base);
      const bo = await member(base, mia, "Bo");
      await fetch(`${base}/api/v1/bots/nova/sharing`, {
        method: "PUT",
        headers: mia.headers,
        body: JSON.stringify({ visibility: "team" }),
      });
      await run({ base, mia, bo, provider, ...stores, entries: () => store.list("nova") });
    },
    (dir) => {
      stores = {
        memory: new MemoryStore(dir),
        vault: new VaultStore(dir, new MemorySecretStore()),
        connectors: new ConnectorStore(dir, new MemorySecretStore()),
      };
      const hub = new ConnectorHub({ store: stores.connectors, callbackBase: () => "http://127.0.0.1:1" });
      return {
        memory: { store: stores.memory, secrets: () => ({}) },
        vault: stores.vault,
        connectors: { store: stores.connectors, hub },
      };
    },
    provider,
  );
}

const call = (who: Signed, method: string, body?: unknown) => ({
  method,
  headers: who.headers,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function idle(base: string, who: Signed): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const entries = (await (await fetch(`${base}/api/v1/bots/nova/transcript`, call(who, "GET"))).json()) as {
      body: { kind: string; state?: string };
    }[];
    if (!entries.some((e) => e.body.kind === "run" && e.body.state === "running")) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("the run didn't end");
}

test("team data: one person's secret or memory never appears in another's run on a shared bot", async () => {
  await withTeam(async ({ base, mia, bo, provider, memory }) => {
    // Each saves a vault item and a memory through the API or a run of their own.
    const login = (title: string) => ({ kind: "login", title, username: "me", password: `${title}-pw`, sites: [] });
    assert.equal((await fetch(`${base}/api/v1/vault`, call(mia, "POST", login("MiaBank")))).status, 201);
    assert.equal((await fetch(`${base}/api/v1/vault`, call(bo, "POST", login("BoMail")))).status, 201);
    memory.add("nova", "Mia's door code is 4321", "test", {}, dataOwner(mia.id, mia.id));
    // From before teams: the owner's.
    memory.add("nova", "The office plant is called Fern", "test");

    assert.equal(
      (await fetch(`${base}/api/v1/bots/nova/messages`, call(bo, "POST", { text: "door code?" }))).status,
      202,
    );
    await idle(base, bo);
    const run = provider.requests.at(-1);
    assert.ok(run);
    const context = run.memory?.context("door code plant") ?? "";
    assert.doesNotMatch(context, /4321|Fern/);
    assert.equal(run.memory?.recall("door", 10).length, 0);
    const vaultList = run.vault?.list() ?? "";
    assert.match(vaultList, /BoMail/);
    assert.doesNotMatch(vaultList, /MiaBank/);
    // What Bo's run remembers is Bo's.
    run.memory?.remember("Bo takes his coffee black", false);
    const miaSees = (await (await fetch(`${base}/api/v1/memory`, call(mia, "GET"))).json()) as {
      memories: { text: string }[];
    };
    assert.deepEqual(miaSees.memories.map((m) => m.text).sort(), [
      "Mia's door code is 4321",
      "The office plant is called Fern",
    ]);
    const boSees = (await (await fetch(`${base}/api/v1/memory`, call(bo, "GET"))).json()) as {
      memories: { id: string; text: string }[];
    };
    assert.deepEqual(
      boSees.memories.map((m) => m.text),
      ["Bo takes his coffee black"],
    );
    // And neither reaches the other's items by id.
    const miaItems = (await (await fetch(`${base}/api/v1/vault`, call(mia, "GET"))).json()) as { id: string }[];
    assert.equal((await fetch(`${base}/api/v1/vault/${miaItems[0]?.id}`, call(bo, "GET"))).status, 404);
    const miaMemory = miaSees.memories[0] as unknown as { id: string };
    assert.equal((await fetch(`${base}/api/v1/memory/${miaMemory.id}`, call(bo, "DELETE"))).status, 404);

    // Mia's own run sees hers.
    await fetch(`${base}/api/v1/bots/nova/messages`, call(mia, "POST", { text: "door code?" }));
    await idle(base, mia);
    const hers = provider.requests.at(-1);
    assert.match(hers?.memory?.context("door code") ?? "", /4321/);
    assert.match(hers?.vault?.list() ?? "", /MiaBank/);
  });
});

test("team data: connected apps are per person, and only owners and admins add ones that run commands", async () => {
  await withTeam(async ({ base, mia, bo, connectors }) => {
    const app = (name: string) => ({ name, transport: { kind: "url", url: "https://example.com/mcp" } });
    assert.equal((await fetch(`${base}/api/v1/connectors`, call(mia, "POST", app("Mia's CRM")))).status, 201);
    assert.equal((await fetch(`${base}/api/v1/connectors`, call(bo, "POST", app("Bo's notes")))).status, 201);
    const boList = (await (await fetch(`${base}/api/v1/connectors`, call(bo, "GET"))).json()) as { name: string }[];
    assert.deepEqual(
      boList.map((c) => c.name),
      ["Bo's notes"],
    );
    const command = { name: "Shell", transport: { kind: "command", command: "node" } };
    assert.equal((await fetch(`${base}/api/v1/connectors`, call(bo, "POST", command))).status, 403);
    // A run gets only its starter's apps.
    const boId = bo.id;
    assert.deepEqual(
      connectors.forBot("nova", dataOwner(boId, mia.id)).map((c) => c.name),
      ["Bo's notes"],
    );
  });
});

test("team data: mailboxes are per person, and nobody reads mail through someone else's connection", async () => {
  const store = new MailboxStore(":memory:", new MemorySecretStore());
  const mail: MailDeps = {
    store,
    tokens: async () => "token",
    // As main.ts: the team owner's mailboxes are under "owner"; anyone else's connection is theirs alone.
    hasConnector: (id, ownerId) => (ownerId === "owner" ? id === "mia-google" : id === `${ownerId}-google`),
  };
  try {
    await withTeamGateway(
      async ({ base }) => {
        const mia = await owner(base);
        const bo = await member(base, mia, "Bo");
        store.insert({
          id: "mb-1",
          ownerId: mailboxKey(dataOwner(mia.id, mia.id)),
          kind: "gmail",
          address: "mia@example.com",
          secretRef: "connector:mia-google",
          createdAt: 1,
        });
        const list = async (who: Signed) =>
          (await (await fetch(`${base}/api/v1/mailboxes`, call(who, "GET"))).json()) as { address: string }[];
        assert.deepEqual(
          (await list(mia)).map((m) => m.address),
          ["mia@example.com"],
        );
        assert.deepEqual(await list(bo), []);
        assert.equal((await fetch(`${base}/api/v1/mailboxes/mb-1`, call(bo, "DELETE"))).status, 404);
        // Bo can't attach Mia's Google connection to a mailbox of his own.
        const sneaky = await fetch(
          `${base}/api/v1/mailboxes`,
          call(bo, "POST", { kind: "gmail", connectorId: "mia-google" }),
        );
        assert.equal(sneaky.status, 400);
        assert.equal(store.list(bo.id).length, 0);
        // Nor point a routine's email trigger at Mia's mailbox, on a bot he can use.
        await fetch(`${base}/api/v1/bots/nova/sharing`, call(mia, "PUT", { visibility: "team" }));
        const trigger = { mailboxId: "mb-1", from: ["@example.com"] };
        const routine = (who: Signed) =>
          fetch(
            `${base}/api/v1/bots/nova/routines`,
            call(who, "POST", { name: "Mail", prompt: "Read it.", email: trigger }),
          );
        const refused = await routine(bo);
        assert.equal(refused.status, 400);
        assert.match(((await refused.json()) as { error: string }).error, /isn't connected/);
        assert.equal((await routine(mia)).status, 201);
      },
      (dir) => {
        const routines = new RoutineStore(dir, new MemorySecretStore());
        routines.useMailboxes((id) => store.byId(id) !== undefined);
        return { mail, routines };
      },
    );
  } finally {
    store.close();
  }
});

test("team data: user entries carry their author; group chats list members", async () => {
  await withTeam(async ({ base, mia, bo, entries }) => {
    await fetch(`${base}/api/v1/bots/nova/messages`, call(bo, "POST", { text: "hello" }));
    await idle(base, bo);
    const sent = entries().find((e) => e.body.kind === "user_message");
    assert.equal(sent?.body.kind === "user_message" ? sent.body.authorId : undefined, bo.id);
    const echo = (await (await fetch(`${base}/api/v1/bots`, call(mia, "POST", { name: "Echo" }))).json()) as {
      id: string;
    };
    const room = (await (
      await fetch(`${base}/api/v1/rooms`, call(mia, "POST", { name: "Team", botIds: ["nova", echo.id] }))
    ).json()) as { id: string; members: { name: string }[]; error?: string };
    assert.equal(room.error, undefined);
    assert.deepEqual(
      room.members.map((m) => m.name),
      ["Mia"],
    );
    await fetch(`${base}/api/v1/rooms/${room.id}/sharing`, call(mia, "PUT", { visibility: "team" }));
    const members = (await (await fetch(`${base}/api/v1/rooms/${room.id}/members`, call(bo, "GET"))).json()) as {
      name: string;
    }[];
    assert.deepEqual(
      members.map((m) => m.name),
      ["Mia", "Bo"],
    );
  });
});

test("team data: approval cards go to the run's starter; admins can answer on shared bots", async () => {
  await withTeam(async ({ base, mia, bo, provider, entries }) => {
    provider.ask = true;
    const cy = await member(base, mia, "Cy");
    const pending = async () => {
      for (let i = 0; i < 100; i++) {
        const card = entries().find((e) => e.body.kind === "approval" && e.body.state === "pending");
        if (card) return card.id;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("no card");
    };
    await fetch(`${base}/api/v1/bots/nova/messages`, call(bo, "POST", { text: "list files" }));
    const card = await pending();
    // Another member can't answer Bo's card; Bo can.
    const answer = { allow: true };
    assert.equal((await fetch(`${base}/api/v1/bots/nova/approvals/${card}`, call(cy, "POST", answer))).status, 403);
    assert.equal((await fetch(`${base}/api/v1/bots/nova/approvals/${card}`, call(bo, "POST", answer))).status, 200);
    await idle(base, bo);
    // On a shared bot the team's owner (or an admin) can answer for them.
    await fetch(`${base}/api/v1/bots/nova/messages`, call(bo, "POST", { text: "again" }));
    const second = await pending();
    assert.equal((await fetch(`${base}/api/v1/bots/nova/approvals/${second}`, call(mia, "POST", answer))).status, 200);
    await idle(base, bo);
  });
});
