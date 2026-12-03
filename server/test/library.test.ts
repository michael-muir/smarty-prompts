// The Library (#258): the store, the bot tools, the gateway's wiring, the routes and the sandboxed page.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuthStore } from "../src/auth/store.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import {
  APP_FRAME_ANCESTORS,
  PAGE_CSP,
  PUBLIC_RATE,
  PublicRateLimit,
  pageCsp,
  VIEW_TTL_MS,
  ViewTokens,
} from "../src/library/routes.ts";
import { cleanPath, hashToken, LibraryError, LibraryStore } from "../src/library/store.ts";
import type { ProviderRegistry } from "../src/providers/index.ts";
import { defaultTools, libraryListTool, librarySaveTool } from "../src/tools/index.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, LibraryItem, RunCallbacks, RunOutcome, RunRequest } from "../src/types.ts";

const tempDir = () => mkdtempSync(join(tmpdir(), "smarty-library-"));
const clean = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const PAGE = "<!doctype html><title>Report</title><h1>Sales</h1><script>document.title='x'</script>";

test("library store: saves, re-saves by path keeping id and pin, lists pinned first, removes", () => {
  const dir = tempDir();
  try {
    let now = 1000;
    const store = new LibraryStore(dir, () => now);
    const a = store.save("nova", { kind: "page", title: " Report ", path: "pages\\report.html", content: PAGE });
    assert.equal(a.title, "Report");
    assert.equal(a.path, "pages/report.html");
    assert.equal(a.pinned, false);
    now = 2000;
    const b = store.save("nova", { kind: "doc", title: "Notes", path: "notes.md", content: "# Notes" });
    assert.deepEqual(
      store.list("nova").map((i) => i.id),
      [b.id, a.id],
      "newest first",
    );
    store.setPinned("nova", a.id, true);
    assert.deepEqual(
      store.list("nova").map((i) => i.id),
      [a.id, b.id],
      "pinned first",
    );
    now = 3000;
    const again = store.save("nova", { kind: "page", title: "Report v2", path: "./pages/report.html", content: "v2" });
    assert.equal(again.id, a.id);
    assert.equal(again.pinned, true);
    assert.equal(store.content("nova", a.id), "v2");
    assert.equal(new LibraryStore(dir).list("nova").length, 2, "kept on disk");
    assert.deepEqual(store.list("pixel"), [], "each bot has its own");
    assert.ok(store.remove("nova", b.id));
    assert.equal(store.content("nova", b.id), undefined);
    store.removeBot("nova");
    assert.deepEqual(store.list("nova"), []);
  } finally {
    clean(dir);
  }
});

test("library store: bad input is refused in words", () => {
  const dir = tempDir();
  try {
    const store = new LibraryStore(dir);
    const ok = { kind: "page" as const, title: "T", path: "a.html", content: "x" };
    assert.throws(() => store.save("nova", { ...ok, title: " " }), /title/);
    assert.throws(() => store.save("nova", { ...ok, title: "x".repeat(121) }), /120/);
    assert.throws(() => store.save("nova", { ...ok, kind: "movie" as "page" }), /kind/);
    assert.throws(() => store.save("nova", { ...ok, path: "../out.html" }), /inside the workspace/);
    assert.throws(() => store.save("nova", { ...ok, path: "/etc/passwd" }), LibraryError);
    assert.throws(() => store.save("nova", { ...ok, path: "C:/x.html" }), LibraryError);
    assert.throws(() => store.list("../x"), LibraryError);
    assert.equal(cleanPath("a//b/./c.md"), "a/b/c.md");
  } finally {
    clean(dir);
  }
});

test("library tools: library_save writes the workspace file and the item, and asks; library_list lists", async () => {
  const dir = tempDir();
  try {
    const store = new LibraryStore(join(dir, "data"));
    const workspaceDir = join(dir, "ws");
    mkdirSync(workspaceDir);
    const ctx = { workspaceDir, signal: new AbortController().signal, library: store.access("nova") };
    assert.equal(librarySaveTool.approval, "ask", "it writes a file, as write_file does");
    assert.equal(libraryListTool.approval, "none");
    assert.equal(librarySaveTool.available?.({}), false, "only offered with a Library");
    assert.equal(librarySaveTool.available?.({ library: true }), true);
    assert.ok(defaultTools().includes(librarySaveTool));

    const saved = await librarySaveTool.run(
      { kind: "page", title: "Report", path: "pages/report.html", content: PAGE },
      ctx,
    );
    assert.ok(saved.ok, saved.output);
    assert.equal(readFileSync(join(workspaceDir, "pages", "report.html"), "utf8"), PAGE);
    const [item] = store.list("nova");
    assert.ok(item);
    assert.match(saved.output, new RegExp(item.id));
    const listed = await libraryListTool.run({}, ctx);
    assert.match(listed.output, /page · Report · pages\/report.html/);

    const refused = await librarySaveTool.run({ kind: "page", title: "X", path: "../x.html", content: "x" }, ctx);
    assert.equal(refused.ok, false);
    assert.equal(existsSync(join(dir, "x.html")), false, "a refused item leaves no file");
    const none = await libraryListTool.run({}, { workspaceDir, signal: ctx.signal });
    assert.equal(none.ok, false);
  } finally {
    clean(dir);
  }
});

class RecordingProvider implements AgentProvider {
  readonly id = "fake" as const;
  readonly requests: RunRequest[] = [];
  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.requests.push(req);
    cb.emit({ type: "text", blockId: "t", text: "Done." });
    return { status: "finished" };
  }
}

async function withServer(
  run: (t: { base: string; library: LibraryStore; auth: AuthStore; bots: BotRegistry; dir: string }) => Promise<void>,
  publicRate?: PublicRateLimit,
) {
  const dir = tempDir();
  const auth = new AuthStore(":memory:");
  const bots = new BotRegistry(dir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "blue" } },
  ]);
  const store = new TranscriptStore(dir);
  const provider = new RecordingProvider();
  const providers: ProviderRegistry = new Map([["fake", provider]]);
  const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(dir));
  const library = new LibraryStore(dir);
  gateway.useLibrary(library);
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers,
    credentials: new Credentials(new MemoryKeyStore(), {}),
    library,
    auth,
    token: "secret",
    ...(publicRate ? { publicRate } : {}),
  });
  try {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // A run carries its bot's Library.
    await gateway.sendMessage("nova", "hi").then((s) => s.done);
    assert.ok(provider.requests[0]?.library, "a run carries its bot's Library");
    await run({ base, library, auth, bots, dir });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    auth.close();
    clean(dir);
  }
}

const bearer = { authorization: "Bearer secret", "content-type": "application/json" };

test("library routes: list, pin, share and remove", async () => {
  await withServer(async ({ base, library }) => {
    const item = library.save("nova", { kind: "page", title: "Report", path: "r.html", content: PAGE });
    const list = (await (await fetch(`${base}/api/v1/bots/nova/library`, { headers: bearer })).json()) as LibraryItem[];
    assert.deepEqual(
      list.map((i) => i.id),
      [item.id],
    );
    const pin = await fetch(`${base}/api/v1/bots/nova/library/${item.id}`, {
      method: "PATCH",
      headers: bearer,
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(((await pin.json()) as LibraryItem).pinned, true);
    const bad = await fetch(`${base}/api/v1/bots/nova/library/${item.id}`, {
      method: "PATCH",
      headers: bearer,
      body: JSON.stringify({ pinned: "yes" }),
    });
    assert.equal(bad.status, 400);
    const share = (await (
      await fetch(`${base}/api/v1/bots/nova/library/${item.id}/share`, { headers: bearer })
    ).json()) as { url: string };
    assert.equal(share.url, `/api/v1/library/nova/${item.id}`);
    assert.equal((await fetch(`${base}/api/v1/bots/nova/library/nope`, { headers: bearer })).status, 404);
    const gone = await fetch(`${base}/api/v1/bots/nova/library/${item.id}`, { method: "DELETE", headers: bearer });
    assert.equal(gone.status, 204);
    assert.deepEqual(library.list("nova"), []);
  });
});

test("library page: served sandboxed with a strict CSP, only to signed-in people on this gateway", async () => {
  await withServer(async ({ base, library }) => {
    const page = library.save("nova", { kind: "page", title: "Report", path: "r.html", content: PAGE });
    const doc = library.save("nova", { kind: "doc", title: "Notes", path: "n.md", content: "<b>hi</b>" });
    const url = `${base}/api/v1/library/nova/${page.id}`;

    // Public links are off: no token, no session, no page.
    assert.equal((await fetch(url)).status, 401);

    const res = await fetch(url, { headers: bearer });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), PAGE);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.equal(csp, PAGE_CSP);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /sandbox allow-scripts(;|$)/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.doesNotMatch(csp, /connect-src/, "no network: connect-src falls back to 'none'");
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cache-control"), "no-store");

    const asDoc = await fetch(`${base}/api/v1/library/nova/${doc.id}`, { headers: bearer });
    assert.equal(asDoc.headers.get("content-type"), "text/plain; charset=utf-8", "a doc is never HTML");
    assert.equal((await fetch(`${base}/api/v1/library/ghost/${doc.id}`, { headers: bearer })).status, 404);

    // Someone signed in on this gateway (a cookie session) opens the share link.
    const setup = await fetch(`${base}/api/v1/auth/setup`, {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({ name: "Sam", email: "sam@example.com", password: "correct horse battery" }),
    });
    assert.equal(setup.status, 201, await setup.clone().text());
    const cookie = /sp_session=[^;]*/.exec(setup.headers.get("set-cookie") ?? "")?.[0];
    assert.ok(cookie);
    const shared = await fetch(url, { headers: { cookie } });
    assert.equal(shared.status, 200);
    assert.equal(await shared.text(), PAGE);
  });
});

test("library view link: opens one item without a token, for a few minutes, sandboxed with scripts and no network", async () => {
  await withServer(async ({ base, library }) => {
    const page = library.save("nova", { kind: "app", title: "Counter", path: "c.html", content: PAGE });
    const other = library.save("nova", { kind: "page", title: "Other", path: "o.html", content: "x" });
    const made = await fetch(`${base}/api/v1/bots/nova/library/${page.id}/view`, { method: "POST", headers: bearer });
    const { path } = (await made.json()) as { path: string };
    assert.match(path, new RegExp(`^/api/v1/library/nova/${page.id}\\?view=`));

    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, "the capability is the authorization");
    assert.equal(await res.text(), PAGE);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /sandbox allow-scripts(;|$)/);
    assert.match(csp, /script-src 'unsafe-inline'/);
    assert.match(csp, /default-src 'none'/);
    assert.ok(csp.includes(`frame-ancestors ${APP_FRAME_ANCESTORS}`), "the desktop's frame is a file page");
    assert.doesNotMatch(APP_FRAME_ANCESTORS, /(^|\s)\*(\s|$)/, "never any site");

    const token = path.split("view=")[1] ?? "";
    assert.equal((await fetch(`${base}/api/v1/library/nova/${other.id}?view=${token}`)).status, 401, "one item only");
    assert.equal((await fetch(`${base}/api/v1/library/nova/${page.id}?view=nope`)).status, 401);
  });
});

test("library view tokens expire", () => {
  let now = 0;
  const views = new ViewTokens(() => now);
  const t = views.issue("nova", "a");
  assert.ok(views.allows(t, "nova", "a"));
  assert.ok(!views.allows(t, "nova", "b"));
  now = VIEW_TTL_MS + 1;
  assert.ok(!views.allows(t, "nova", "a"));
});

const patch = (base: string, id: string, body: unknown) =>
  fetch(`${base}/api/v1/bots/nova/library/${id}`, { method: "PATCH", headers: bearer, body: JSON.stringify(body) });

test("library network switch (#274): off by default, CSP per setting, who and when, off at once", async () => {
  await withServer(async ({ base, library }) => {
    const app = library.save("nova", { kind: "app", title: "Weather", path: "w.html", content: PAGE });
    assert.equal(app.network, undefined, "off by default");
    const url = `${base}/api/v1/library/nova/${app.id}`;
    const cspOf = async () => (await fetch(url, { headers: bearer })).headers.get("content-security-policy") ?? "";
    assert.equal(await cspOf(), PAGE_CSP);

    const on = (await (await patch(base, app.id, { network: true })).json()) as LibraryItem;
    assert.equal(on.network?.by, "this computer");
    assert.equal(typeof on.network?.at, "number");
    const csp = await cspOf();
    assert.equal(csp, pageCsp(true));
    assert.match(csp, /connect-src https:(;|$)/);
    assert.match(csp, /img-src data: blob: https:(;|$)/);
    assert.match(csp, /media-src data: blob: https:(;|$)/);
    assert.match(csp, /sandbox allow-scripts$/, "still sandboxed, nothing more allowed");
    assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.doesNotMatch(csp, /connect-src[^;]*(\*|http:)/, "HTTPS only");

    // The view link carries the setting too.
    const { path } = (await (
      await fetch(`${base}/api/v1/bots/nova/library/${app.id}/view`, { method: "POST", headers: bearer })
    ).json()) as { path: string };
    assert.match((await fetch(`${base}${path}`)).headers.get("content-security-policy") ?? "", /connect-src https:/);

    // An identical re-save keeps the person's switch.
    library.save("nova", { kind: "app", title: "Weather", path: "w.html", content: PAGE });
    assert.ok(library.get("nova", app.id)?.network);
    assert.equal(library.get("nova", app.id)?.sharingReset, undefined);

    const off = (await (await patch(base, app.id, { network: false })).json()) as LibraryItem;
    assert.equal(off.network, undefined);
    assert.equal(await cspOf(), PAGE_CSP, "off applies to the next load");
    assert.equal((await patch(base, app.id, { network: "yes" })).status, 400);
    assert.equal((await patch(base, app.id, { pinned: true, network: 1 })).status, 400);
  });
});

test("library public link (#274): 256-bit token stored hashed, one item only, read-only, revocable", async () => {
  await withServer(async ({ base, library, dir }) => {
    const page = library.save("nova", { kind: "page", title: "Report", path: "r.html", content: PAGE });
    const other = library.save("nova", { kind: "page", title: "Other", path: "o.html", content: "secret" });
    const made = await fetch(`${base}/api/v1/bots/nova/library/${page.id}/public`, { method: "POST", headers: bearer });
    assert.equal(made.status, 200);
    const { url, reachable, item } = (await made.json()) as { url: string; reachable: boolean; item: LibraryItem };
    assert.equal(reachable, false, "no public URL: only this computer reaches it");
    assert.equal(item.publicLink?.by, "this computer");
    const token = url.split("/").pop() ?? "";
    assert.match(url, /^\/api\/v1\/public\/library\/[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(token, "base64url").length, 32, "256 bits");

    // Only the hash is on disk.
    const disk = readFileSync(join(dir, "library", "public.json"), "utf8");
    assert.ok(disk.includes(hashToken(token)));
    assert.ok(!disk.includes(token));
    assert.ok(!readFileSync(join(dir, "library", "nova", "index.json"), "utf8").includes(token));

    // Anyone opens it, no token, sandboxed, no network.
    const res = await fetch(`${base}${url}`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), PAGE);
    assert.equal(res.headers.get("content-security-policy"), PAGE_CSP);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    await patch(base, page.id, { network: true });
    assert.equal((await fetch(`${base}${url}`)).headers.get("content-security-policy"), pageCsp(true));

    // Nothing else: other methods, other paths, another item, the API.
    assert.equal((await fetch(`${base}${url}`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${base}${url}/x`)).status, 404);
    assert.equal((await fetch(`${base}/api/v1/public/library`)).status, 404);
    assert.equal((await fetch(`${base}/api/v1/public/library/${"A".repeat(43)}`)).status, 404);
    assert.equal((await fetch(`${base}/api/v1/library/nova/${other.id}`)).status, 401);
    assert.equal((await fetch(`${base}/api/v1/bots/nova/library`)).status, 401);

    // Turning it off ends it at once; turning it on again makes a new link.
    const off = await fetch(`${base}/api/v1/bots/nova/library/${page.id}/public`, {
      method: "DELETE",
      headers: bearer,
    });
    assert.equal(((await off.json()) as LibraryItem).publicLink, undefined);
    assert.equal((await fetch(`${base}${url}`)).status, 404);
    const again = (await (
      await fetch(`${base}/api/v1/bots/nova/library/${page.id}/public`, { method: "POST", headers: bearer })
    ).json()) as { url: string };
    assert.notEqual(again.url, url);
    assert.equal((await fetch(`${base}${url}`)).status, 404, "the old one stays dead");
    assert.equal((await fetch(`${base}${again.url}`)).status, 200);

    // Removing the item, or the bot, ends it too.
    library.remove("nova", page.id);
    assert.equal((await fetch(`${base}${again.url}`)).status, 404);
    const third = library.save("nova", { kind: "page", title: "R", path: "r2.html", content: PAGE });
    const made3 = library.makePublic("nova", third.id, "me");
    assert.ok(made3);
    assert.ok(library.publicItem(made3.token));
    library.removeBot("nova");
    assert.equal(library.publicItem(made3.token), undefined);
    assert.equal(readFileSync(join(dir, "library", "public.json"), "utf8").trim(), "{}");
  });
});

test("library public link (#274): an address is limited, with retry-after", async () => {
  let now = 0;
  const rate = new PublicRateLimit(() => now, 3);
  await withServer(async ({ base, library }) => {
    const page = library.save("nova", { kind: "page", title: "Report", path: "r.html", content: PAGE });
    const made = library.makePublic("nova", page.id, "me");
    assert.ok(made);
    const url = `${base}/api/v1/public/library/${made.token}`;
    for (let i = 0; i < 3; i++) assert.equal((await fetch(url)).status, 200);
    const limited = await fetch(url);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await fetch(`${base}/api/v1/public/library/${"B".repeat(43)}`)).status, 429, "guesses count too");
    now = 60_000;
    assert.equal((await fetch(url)).status, 200, "a new minute");
  }, rate);
  assert.ok(PUBLIC_RATE >= 30, "enough to open and reload a page");
});

test("library (#274): new content from the bot turns both switches off and ends the public link; identical keeps them", async () => {
  await withServer(async ({ base, library }) => {
    const app = library.save("nova", { kind: "app", title: "Weather", path: "w.html", content: PAGE });
    await patch(base, app.id, { network: true });
    const made = library.makePublic("nova", app.id, "me");
    assert.ok(made);
    const url = `${base}/api/v1/public/library/${made.token}`;

    library.save("nova", { kind: "app", title: "Weather", path: "w.html", content: PAGE });
    const same = library.get("nova", app.id);
    assert.ok(same?.network && same.publicLink && !same.sharingReset, "identical content keeps both");
    assert.equal((await fetch(url)).status, 200);

    library.save("nova", { kind: "app", title: "Weather", path: "w.html", content: "<p>v2</p>" });
    const changed = library.get("nova", app.id);
    assert.equal(changed?.network, undefined);
    assert.equal(changed?.publicLink, undefined);
    assert.equal(changed?.sharingReset?.reason, "changed");
    assert.equal((await fetch(url)).status, 404, "the old public link is dead");
    assert.equal(
      (await fetch(`${base}/api/v1/library/nova/${app.id}`, { headers: bearer })).headers.get(
        "content-security-policy",
      ),
      PAGE_CSP,
    );

    // Allowing it again clears the note.
    const again = (await (await patch(base, app.id, { network: true })).json()) as LibraryItem;
    assert.equal(again.sharingReset, undefined);
  });
});
