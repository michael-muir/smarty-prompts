// Google with the person's own OAuth app (#289), against emulate.dev's Google emulator (OAuth, Gmail, Calendar,
// Drive), offline: PKCE sign-in through the gateway's callback, tokens in the secret store, refresh, the tools, and
// send/create asking first.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createEmulator } from "emulate";
import { CALLBACK_PATH } from "../src/connectors/oauth.ts";
import { createWebhookServer } from "../src/http.ts";
import { ApiSourceStore } from "../src/integrations/api-sources.ts";
import { CatalogConnectionStore } from "../src/integrations/catalog-store.ts";
import { GOOGLE, googleUrlsAt, headerValue, messageText, mimeMessage } from "../src/integrations/own-app/google.ts";
import { OwnAppIntegrations } from "../src/integrations/own-app/provider.ts";
import { OwnAppStore } from "../src/integrations/own-app/store.ts";
import { integrationRoute } from "../src/integrations/routes.ts";
import type { CallContext } from "../src/integrations/types.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { ApprovalRequest } from "../src/types.ts";

const USER = "mia@example.com";

function ctx(answer: boolean) {
  const asked: ApprovalRequest[] = [];
  const c: CallContext = {
    signal: new AbortController().signal,
    botId: "nova",
    requestApproval: async (r) => {
      asked.push(r);
      return answer ? { allow: true } : { allow: false, reason: "Not now" };
    },
  };
  return { c, asked };
}

/** Plays the person in the browser: opens the sign-in page, picks the account, follows the redirect home. */
async function signInInBrowser(emulatorUrl: string, authorize: string): Promise<{ status: number; page: string }> {
  const page = await (await fetch(authorize)).text();
  const form = new URLSearchParams();
  for (const m of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g)) {
    form.set(m[1] ?? "", (m[2] ?? "").replace(/&amp;/g, "&"));
  }
  form.set("email", USER);
  const r = await fetch(`${emulatorUrl}/o/oauth2/v2/auth/callback`, { method: "POST", body: form, redirect: "manual" });
  const back = r.headers.get("location");
  assert.ok(back, "the emulator sends the browser back");
  const home = await fetch(back);
  return { status: home.status, page: await home.text() };
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "smarty-google-"));
  const secrets = new MemorySecretStore();
  const store = new OwnAppStore(dir, secrets);
  let now = Date.now();
  let port = 0;
  const redirect = () => `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  // Filled in once the provider is made: it needs the emulator, which needs this listener's address.
  const ownApps: OwnAppIntegrations[] = [];
  const listener = createWebhookServer({
    routines: new RoutineStore(dir, secrets),
    gateway: { runRoutine: () => assert.fail("no routine") },
    ownApps,
  });
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  port = (listener.address() as AddressInfo).port;
  const emulator = await createEmulator({
    service: "google",
    port: 0,
    seed: {
      google: {
        users: [{ email: USER, name: "Mia" }],
        oauth_clients: [
          { client_id: "mia-app.apps.googleusercontent.com", client_secret: "GOCSPX-shh", redirect_uris: [redirect()] },
        ],
        messages: [
          {
            id: "msg_lunch",
            user_email: USER,
            from: "bo@example.com",
            to: USER,
            subject: "Lunch on Friday",
            body_text: "Noon at the park?",
            label_ids: ["INBOX", "UNREAD"],
          },
        ],
        calendars: [
          { id: "primary", user_email: USER, summary: USER, primary: true, selected: true, time_zone: "UTC" },
        ],
        calendar_events: [
          {
            id: "evt_review",
            user_email: USER,
            calendar_id: "primary",
            summary: "Design review",
            start_date_time: "2030-01-10T09:00:00.000Z",
            end_date_time: "2030-01-10T09:30:00.000Z",
          },
        ],
        drive_items: [
          { id: "drv_plan", user_email: USER, name: "Trip plan", mime_type: "text/plain", parent_ids: ["root"] },
        ],
      },
    },
  });
  const google = new OwnAppIntegrations(GOOGLE, {
    store,
    urls: googleUrlsAt(emulator.url),
    redirect,
    now: () => now,
  });
  ownApps.push(google);
  return {
    dir,
    secrets,
    store,
    google,
    emulator,
    advance: (ms: number) => {
      now += ms;
    },
    close: async () => {
      await emulator.close();
      await new Promise<void>((r) => listener.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function connected(s: Awaited<ReturnType<typeof setup>>, groups: ("mail" | "calendar" | "files")[]) {
  const step = await s.google.connect(
    { provider: "google", clientId: "mia-app.apps.googleusercontent.com", clientSecret: "GOCSPX-shh", groups },
    "Google (personal)",
    new AbortController().signal,
  );
  assert.equal(step.kind, "oauth");
  if (step.kind !== "oauth") throw new Error("expected a sign-in");
  const url = new URL(step.url);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("access_type"), "offline");
  const back = await signInInBrowser(s.emulator.url, step.url);
  assert.equal(back.status, 200, back.page);
  assert.match(back.page, /Connected to Google \(personal\) as mia@example\.com/);
  return step.connection;
}

test("google: PKCE sign-in with the person's app; tokens and secret in the secret store only", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail"]);
    const saved = s.store.get(conn.id);
    assert.equal(saved?.account, USER);
    const file = readFileSync(join(s.dir, "own-apps.json"), "utf8");
    assert.doesNotMatch(file, /GOCSPX|google_/, "no secret or token in the file");
    assert.ok(s.store.tokens(conn.id)?.refreshToken);
    // Only the chosen group's scopes and tools.
    const tools = await s.google.tools(conn, new AbortController().signal);
    assert.deepEqual(
      tools.map((t) => `${t.name}:${t.permission}`),
      ["gmail_search:allow", "gmail_read:allow", "gmail_draft:allow", "gmail_send:ask"],
    );
    // A state used once can't be used again.
    assert.equal(s.google.owns("not-a-state"), false);
  } finally {
    await s.close();
  }
});

test("google: a stale access token is refreshed once and saved; mailboxes reuse the sign-in", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail"]);
    const first = await s.google.accessToken(conn.id, new AbortController().signal);
    assert.equal(await s.google.accessToken(conn.id, new AbortController().signal), first, "still fresh");
    s.advance(2 * 60 * 60_000);
    const [a, b] = await Promise.all([
      s.google.accessToken(conn.id, new AbortController().signal),
      s.google.accessToken(conn.id, new AbortController().signal),
    ]);
    assert.notEqual(a, first);
    assert.equal(a, b, "one refresh for both");
    assert.equal(s.store.tokens(conn.id)?.accessToken, a);
    assert.deepEqual(
      s.google.connections("mail").map((c) => c.id),
      [conn.id],
    );
    assert.deepEqual(s.google.connections("calendar"), []);
  } finally {
    await s.close();
  }
});

test("google: Gmail search, read and draft run; send asks and a no stops it", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail"]);
    const yes = ctx(true);
    const found = await s.google.call(conn, "gmail_search", { query: "lunch" }, yes.c);
    assert.equal(found.ok, true, found.text);
    assert.match(found.text, /Lunch on Friday/);
    assert.match(found.text, /bo@example\.com/);
    const read = await s.google.call(conn, "gmail_read", { id: "msg_lunch" }, yes.c);
    assert.match(read.text, /Noon at the park\?/);
    const draft = await s.google.call(
      conn,
      "gmail_draft",
      { to: "bo@example.com", subject: "Re: Lunch", body: "Yes!" },
      yes.c,
    );
    assert.equal(draft.ok, true, draft.text);
    assert.equal(yes.asked.length, 0, "reads and drafts don't ask");

    const no = ctx(false);
    const refused = await s.google.call(
      conn,
      "gmail_send",
      { to: "bo@example.com", subject: "Re: Lunch", body: "Yes!" },
      no.c,
    );
    assert.equal(refused.ok, false);
    assert.equal(no.asked.length, 1);
    assert.match(no.asked[0]?.summary ?? "", /Send “Re: Lunch” to bo@example\.com/);

    const sent = await s.google.call(
      conn,
      "gmail_send",
      { to: "bo@example.com", subject: "Re: Lunch", body: "Yes!" },
      yes.c,
    );
    assert.equal(sent.ok, true, sent.text);
    assert.equal(yes.asked.length, 1);
    const inSent = await s.google.call(conn, "gmail_search", { query: "in:sent" }, yes.c);
    assert.match(inSent.text, /Re: Lunch/);
    // Tokens never reach a tool's text.
    const token = s.store.tokens(conn.id)?.accessToken ?? "missing";
    assert.ok(!found.text.includes(token) && !sent.text.includes(token));
  } finally {
    await s.close();
  }
});

test("google: Calendar list runs, create asks; Drive search and read", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["calendar", "files"]);
    const yes = ctx(true);
    const listed = await s.google.call(conn, "calendar_list", { from: "2030-01-01T00:00:00Z" }, yes.c);
    assert.match(listed.text, /Design review/);
    const no = ctx(false);
    const args = {
      summary: "Lunch",
      start: "2030-01-11T12:00:00Z",
      end: "2030-01-11T13:00:00Z",
      attendees: "bo@example.com",
    };
    assert.equal((await s.google.call(conn, "calendar_create", args, no.c)).ok, false);
    assert.match(no.asked[0]?.summary ?? "", /Add “Lunch”.*inviting bo@example\.com/);
    const made = await s.google.call(conn, "calendar_create", args, yes.c);
    assert.equal(made.ok, true, made.text);
    const after = await s.google.call(conn, "calendar_list", { from: "2030-01-01T00:00:00Z" }, yes.c);
    assert.match(after.text, /Lunch/);
    const files = await s.google.call(conn, "drive_search", { query: "Trip" }, yes.c);
    assert.match(files.text, /drv_plan/);
    const file = await s.google.call(conn, "drive_read", { id: "drv_plan" }, yes.c);
    assert.equal(file.ok, true, file.text);
    assert.match(file.text, /Trip plan/);
    // Mail wasn't chosen: its tools aren't there.
    assert.equal((await s.google.call(conn, "gmail_send", { to: "x@y.z" }, yes.c)).ok, false);
  } finally {
    await s.close();
  }
});

test("google: a bot left out can't call; an unknown state and a refused sign-in say so", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail"]);
    s.store.update(conn.id, { bots: ["luna"] });
    const r = await s.google.call(conn, "gmail_search", {}, ctx(true).c);
    assert.match(r.text, /This bot can't use/);
    assert.deepEqual((await s.google.prepare("nova", new AbortController().signal)).missing, []);
    assert.ok((await s.google.prepare("luna", new AbortController().signal)).access);
    const gone = await s.google.finishSignIn("nope", "code", undefined);
    assert.equal(gone.ok, false);
    const again = new URL(s.google.signInAgain(conn.id));
    const state = again.searchParams.get("state") ?? "";
    const refused = await s.google.finishSignIn(state, undefined, "access_denied");
    assert.match(refused.message, /didn't sign you in \(access_denied\)/);
  } finally {
    await s.close();
  }
});

test("google: MIME headers can't be split, and message text is read from parts", () => {
  assert.equal(headerValue("Hi\r\nBcc: evil@x.com"), "Hi Bcc: evil@x.com");
  assert.match(headerValue("Café"), /^=\?UTF-8\?B\?/);
  const raw = Buffer.from(mimeMessage({ to: ["a@b.c"], subject: "x\nBcc: e@f.g", body: "hi" }), "base64url").toString();
  assert.doesNotMatch(raw, /^Bcc:/m);
  const b64 = (t: string) => Buffer.from(t).toString("base64url");
  assert.equal(
    messageText({
      mimeType: "multipart/alternative",
      parts: [{ mimeType: "text/html", body: { data: b64("<p>x</p>") } }],
    }),
    "x",
  );
  assert.equal(messageText({ mimeType: "text/plain", body: { data: b64("plain") } }), "plain");
});

test("google: the routes take the person's client ID and groups, list, re-sign-in, set bots and remove", async () => {
  const s = await setup();
  try {
    const d = {
      providers: new Map([["google" as const, s.google]]),
      apiSources: new ApiSourceStore(s.dir, s.secrets),
      catalogConnections: new CatalogConnectionStore(s.dir),
      ownAppStore: s.store,
      secrets: s.secrets,
      isBot: (id: string) => id === "nova",
    };
    const sig = new AbortController().signal;
    const route = (method: string, path: string, body: Record<string, unknown> = {}) =>
      integrationRoute(d, method, path.split("/").filter(Boolean), new URLSearchParams(), async () => body, sig);
    const noGroups = await route("POST", "connect", {
      app: { provider: "google", clientId: "abc.apps" },
      account: "G",
    });
    assert.equal(noGroups?.status, 400);
    const ok = await route("POST", "connect", {
      app: { provider: "google", clientId: "abc.apps", clientSecret: "s", groups: ["files", "nonsense"] },
      account: "G",
    });
    assert.equal(ok?.status, 200);
    const step = ok?.body as { kind: string; connection: { id: string } };
    assert.equal(step.kind, "oauth");
    const id = step.connection.id;
    const listed = (await route("GET", "connections"))?.body as { connections: Record<string, unknown>[] };
    assert.deepEqual(listed.connections.find((c) => c.id === id)?.groups, ["files"]);
    assert.equal(listed.connections.find((c) => c.id === id)?.signedIn, false);
    assert.equal((await route("POST", `connections/google/${id}/sign-in`))?.status, 200);
    assert.equal((await route("PUT", `connections/google/${id}/bots`, { bots: ["nova"] }))?.status, 200);
    assert.deepEqual(s.store.get(id)?.bots, ["nova"]);
    assert.equal((await route("DELETE", `connections/google/${id}`))?.status, 204);
    assert.equal(s.store.get(id), undefined);
    assert.equal(s.store.clientSecret(id), undefined);
  } finally {
    await s.close();
  }
});
