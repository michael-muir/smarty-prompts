// Teams (#284): ownership and sharing. A member can't read, list, stream or act on someone's private things by any route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canAdmin, canEdit, canSee, type Person, TeamAccess } from "../src/auth/access.ts";
import { LibraryStore } from "../src/library/store.ts";
import { RoomStore } from "../src/rooms/store.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TaskStore } from "../src/tasks/store.ts";
import type { Sharing } from "../src/types.ts";
import { member, owner, type Signed, withTeamGateway } from "./team-helpers.ts";

const mia: Person = { kind: "person", id: "mia", role: "owner" };
const ada: Person = { kind: "person", id: "ada", role: "admin" };
const bo: Person = { kind: "person", id: "bo", role: "member" };

test("access rules: see, edit and admin for private and shared things", () => {
  const mine: Sharing = { ownerId: "bo", visibility: "private" };
  const shared: Sharing = { ownerId: "bo", visibility: "team" };
  // Private: only its owner. Not even the team's owner sees it.
  for (const p of [mia, ada]) assert.equal(canSee(p, mine), false);
  assert.equal(canAdmin(bo, mine), true);
  // Shared: everyone uses it; owner and admins change it; only its owner shares or deletes it.
  assert.equal(canSee({ kind: "person", id: "cy", role: "member" }, shared), true);
  assert.equal(canEdit({ kind: "person", id: "cy", role: "member" }, shared), false);
  assert.equal(canEdit(ada, shared), true);
  assert.equal(canAdmin(ada, shared), false);
  // Local mode (no accounts) does everything, as before.
  assert.equal(canAdmin({ kind: "local" }, mine), true);
});

test("access rules: unstored things belong to the team's owner, private; a bot's parts need the bot", () => {
  const rows = new Map<string, Sharing>();
  const lookup = { ownership: (k: string, id: string) => rows.get(`${k}:${id}`), unrecordedOwnerId: () => "mia" };
  const asBo = new TeamAccess(bo, lookup);
  assert.deepEqual(asBo.sharing("bot", "nova"), { ownerId: "mia", visibility: "private" });
  assert.equal(asBo.bot("nova"), false);
  rows.set("bot:nova", { ownerId: "mia", visibility: "team" });
  assert.equal(asBo.bot("nova"), true);
  // Its computer and routines start private; its library follows the bot.
  assert.equal(asBo.computer("nova"), false);
  assert.equal(asBo.routine("r1", "nova"), false);
  assert.equal(asBo.libraryItem("nova", "i1"), true);
  // A shared routine on a bot that turns private is out of reach too.
  rows.set("routine:r1", { ownerId: "mia", visibility: "team" });
  assert.equal(asBo.routine("r1", "nova"), true);
  rows.set("bot:nova", { ownerId: "mia", visibility: "private" });
  assert.equal(asBo.routine("r1", "nova"), false);
  assert.equal(asBo.libraryItem("nova", "i1"), false);
});

type Fixture = { library: LibraryStore; routines: RoutineStore; tasks: TaskStore };

async function withTeam(run: (t: { base: string; mia: Signed; bo: Signed } & Fixture) => Promise<void>) {
  let fx: Fixture | undefined;
  await withTeamGateway(
    async ({ base, gateway, dir }) => {
      if (!fx) throw new Error("no fixture");
      gateway.useLibrary(fx.library);
      gateway.useTasks(fx.tasks);
      gateway.useRoutines(fx.routines);
      gateway.useRooms(new RoomStore(dir));
      const m = await owner(base);
      const b = await member(base, m, "Bo");
      await run({ base, mia: m, bo: b, ...fx });
    },
    (dir) => {
      fx = {
        library: new LibraryStore(dir),
        routines: new RoutineStore(dir, new MemorySecretStore()),
        tasks: new TaskStore(dir),
      };
      return fx;
    },
  );
}

const call = (who: Signed, method: string, body?: unknown) => ({
  method,
  headers: who.headers,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function firstEvent(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  assert.ok(reader);
  let text = "";
  while (!text.includes("data:")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await reader.cancel();
  return text;
}

test("sharing http: a member can't read, list, stream or act on another person's private bot by any route", async () => {
  await withTeam(async ({ base, mia, bo, library, routines, tasks }) => {
    // Nova existed before teams: it migrates to the owner, private.
    const item = library.save("nova", { kind: "doc", title: "Plan", path: "plan.md", content: "# secret plan" });
    const routine = routines.create("nova", { name: "Daily", prompt: "secret routine", schedule: "0 9 * * *" });
    tasks.add("nova", { title: "secret task" });
    const echo = (await (await fetch(`${base}/api/v1/bots`, call(mia, "POST", { name: "Echo" }))).json()) as {
      id: string;
    };
    const roomRes = await fetch(
      `${base}/api/v1/rooms`,
      call(mia, "POST", { name: "Mia's room", botIds: ["nova", echo.id] }),
    );
    assert.equal(roomRes.status, 201);
    const room = (await roomRes.json()) as { id: string };
    await fetch(`${base}/api/v1/bots/nova/messages`, call(mia, "POST", { text: "secret words" }));

    // Every route that names the bot reads as if it didn't exist (or is refused), never 2xx.
    const routes: [string, string, unknown?][] = [
      ["GET", "/bots/nova/transcript"],
      ["GET", "/bots/nova/events"],
      ["POST", "/bots/nova/messages", { text: "hi" }],
      ["PATCH", "/bots/nova", { name: "Mine now" }],
      ["DELETE", "/bots/nova"],
      ["PUT", "/bots/nova/sharing", { visibility: "team" }],
      ["POST", "/bots/nova/fresh"],
      ["POST", "/bots/nova/rollback", { entryId: "x" }],
      ["POST", "/bots/nova/interrupt"],
      ["POST", "/bots/nova/approvals/x", { allow: true }],
      ["POST", "/bots/nova/cards/x", { answer: 1 }],
      ["POST", "/bots/nova/choices/x", { answer: "a" }],
      ["POST", "/bots/nova/runs/x/resume", {}],
      ["POST", "/bots/nova/entries/x/reactions", { emoji: "ðŸ‘", on: true }],
      ["GET", "/bots/nova/computer"],
      ["POST", "/bots/nova/computer/wake"],
      ["PUT", "/bots/nova/computer/sharing", { visibility: "team" }],
      ["GET", "/bots/nova/sandbox"],
      ["POST", "/bots/nova/screen/view"],
      ["GET", "/bots/nova/tasks"],
      ["GET", "/bots/nova/routines"],
      ["PATCH", `/bots/nova/routines/${routine.id}`, { paused: true }],
      ["POST", `/bots/nova/routines/${routine.id}/run`],
      ["GET", "/bots/nova/library"],
      ["GET", `/library/nova/${item.id}`],
      ["POST", `/bots/nova/library/${item.id}/public`],
      ["POST", `/bots/nova/library/${item.id}/view`],
      ["GET", "/bots/nova/teach"],
      ["POST", "/bots/nova/voice"],
      ["GET", `/rooms/${room.id}/transcript`],
      ["GET", `/rooms/${room.id}/events`],
      ["POST", `/rooms/${room.id}/messages`, { text: "hi" }],
      ["PATCH", `/rooms/${room.id}`, { name: "x" }],
      ["PUT", `/rooms/${room.id}/sharing`, { visibility: "team" }],
    ];
    for (const [method, path, body] of routes) {
      const res = await fetch(`${base}/api/v1${path}`, call(bo, method, body));
      const text = await res.text();
      assert.ok(res.status >= 400, `${method} ${path} gave ${res.status}`);
      assert.ok(!text.includes("secret"), `${method} ${path} leaked`);
    }
    // A group chat can't be made with someone's private bot.
    const sneaky = await fetch(`${base}/api/v1/rooms`, call(bo, "POST", { name: "x", botIds: ["nova"] }));
    assert.equal(sneaky.status, 400);

    // Lists, search and usage leave it out.
    const lists = ["/bots", "/rooms", "/routines", "/search?q=secret", "/usage?days=7"];
    for (const path of lists) {
      const text = await (await fetch(`${base}/api/v1${path}`, call(bo, "GET"))).text();
      assert.ok(!text.includes("nova") && !text.includes("secret"), `${path} leaked: ${text.slice(0, 200)}`);
    }
    // Streams too: activity has no Nova; task changes for Nova don't arrive.
    const activity = await firstEvent(await fetch(`${base}/api/v1/activity`, call(bo, "GET")));
    assert.ok(!activity.includes("nova"));
    const stream = await fetch(`${base}/api/v1/tasks/events`, call(bo, "GET"));
    const reader = stream.body?.getReader();
    assert.ok(reader);
    await reader.read(); // connected
    tasks.add("nova", { title: "another secret" });
    const next = await Promise.race([
      reader.read().then((r) => new TextDecoder().decode(r.value)),
      new Promise<string>((done) => setTimeout(() => done(""), 200)),
    ]);
    assert.ok(!next.includes("secret"));
    await reader.cancel();
    // The owner still sees all of it.
    assert.equal((await fetch(`${base}/api/v1/bots/nova/transcript`, call(mia, "GET"))).status, 200);
  });
});

test("sharing http: a shared bot can be used by the team, changed by admins, shared only by its owner", async () => {
  await withTeam(async ({ base, mia, bo }) => {
    // Bo's own new bot is his, private: Mia doesn't see it.
    const made = (await (await fetch(`${base}/api/v1/bots`, call(bo, "POST", { name: "Echo" }))).json()) as {
      id: string;
      sharing: Sharing;
    };
    assert.deepEqual(made.sharing, { ownerId: bo.id, visibility: "private" });
    assert.equal((await fetch(`${base}/api/v1/bots/${made.id}/transcript`, call(mia, "GET"))).status, 404);

    assert.equal(
      (await fetch(`${base}/api/v1/bots/nova/sharing`, call(mia, "PUT", { visibility: "team" }))).status,
      200,
    );
    const list = (await (await fetch(`${base}/api/v1/bots`, call(bo, "GET"))).json()) as {
      id: string;
      sharing: Sharing;
    }[];
    assert.deepEqual(list.find((b) => b.id === "nova")?.sharing, { ownerId: mia.id, visibility: "team" });
    assert.equal((await fetch(`${base}/api/v1/bots/nova/messages`, call(bo, "POST", { text: "hi" }))).status, 202);
    assert.equal((await fetch(`${base}/api/v1/bots/nova`, call(bo, "PATCH", { name: "X" }))).status, 403);
    assert.equal((await fetch(`${base}/api/v1/bots/nova`, call(bo, "DELETE"))).status, 403);
    assert.equal(
      (await fetch(`${base}/api/v1/bots/nova/sharing`, call(bo, "PUT", { visibility: "private" }))).status,
      403,
    );
    // The computer is shared on its own.
    assert.equal((await fetch(`${base}/api/v1/bots/nova/computer`, call(bo, "GET"))).status, 404);
    await fetch(`${base}/api/v1/bots/nova/computer/sharing`, call(mia, "PUT", { visibility: "team" }));
    assert.equal((await fetch(`${base}/api/v1/bots/nova/computer`, call(bo, "GET"))).status, 200);

    // When it's made private again, Bo's open stream ends.
    const stream = await fetch(`${base}/api/v1/bots/nova/events`, call(bo, "GET"));
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    await reader.read();
    await fetch(`${base}/api/v1/bots/nova/sharing`, call(mia, "PUT", { visibility: "private" }));
    const ended = await (async () => {
      try {
        for (;;) if ((await reader.read()).done) return true;
      } catch {
        return true;
      }
    })();
    assert.equal(ended, true);
  });
});

test("sharing http: share and public links work only while their maker can see the item", async () => {
  await withTeam(async ({ base, mia, bo, library }) => {
    const item = library.save("nova", { kind: "doc", title: "Plan", path: "plan.md", content: "# plan" });
    await fetch(`${base}/api/v1/bots/nova/sharing`, call(mia, "PUT", { visibility: "team" }));
    // An admin on a shared bot may make a public link.
    await fetch(`${base}/api/v1/team/people/${bo.id}/role`, call(mia, "PUT", { role: "admin" }));
    const made = await fetch(`${base}/api/v1/bots/nova/library/${item.id}/public`, call(bo, "POST"));
    assert.equal(made.status, 200);
    const { url } = (await made.json()) as { url: string };
    const path = url.startsWith("http") ? new URL(url).pathname : url;
    assert.equal((await fetch(`${base}${path}`)).status, 200);
    assert.equal((await fetch(`${base}/api/v1/library/nova/${item.id}`, call(bo, "GET"))).status, 200);
    // Made private: Bo's share link and the public link he made stop working.
    await fetch(`${base}/api/v1/bots/nova/sharing`, call(mia, "PUT", { visibility: "private" }));
    assert.equal((await fetch(`${base}/api/v1/library/nova/${item.id}`, call(bo, "GET"))).status, 404);
    assert.equal((await fetch(`${base}${path}`)).status, 404);
  });
});

test("sharing http: members can't change gateway settings or reach this computer", async () => {
  await withTeam(async ({ base, bo }) => {
    const refused: [string, string, unknown?][] = [
      ["PUT", "/models/roles", { roles: {} }],
      ["PUT", "/computer/settings", { sleepAfterMinutes: 5 }],
      ["PUT", "/providers/openai/key", { key: "sk-x" }],
      ["PUT", "/skills/x", {}],
      ["GET", "/local/status"],
    ];
    for (const [method, path, body] of refused) {
      const res = await fetch(`${base}/api/v1${path}`, call(bo, method, body));
      assert.ok(res.status === 403 || res.status === 404, `${method} ${path} gave ${res.status}`);
    }
  });
});
