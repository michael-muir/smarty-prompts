// Microsoft with the person's own app registration (#290), against our identity and Graph emulator, offline: a
// public client's PKCE sign-in (no secret sent), tokens in the secret store, refresh after a 401, Outlook mail,
// Calendar and OneDrive tools, and send/create asking first.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CALLBACK_PATH } from "../src/connectors/oauth.ts";
import { createWebhookServer } from "../src/http.ts";
import { MICROSOFT, microsoftUrlsAt, plainText } from "../src/integrations/own-app/microsoft.ts";
import { OwnAppIntegrations } from "../src/integrations/own-app/provider.ts";
import { OwnAppStore } from "../src/integrations/own-app/store.ts";
import type { CallContext } from "../src/integrations/types.ts";
import { RoutineStore } from "../src/routines/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { ApprovalRequest } from "../src/types.ts";
import { startMicrosoftEmulator } from "./emulators/microsoft/server.ts";

const USER = { email: "mia@contoso.com", name: "Mia" };
const CLIENT_ID = "6f1c2b9e-0000-4000-8000-00000000c1d0";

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

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "smarty-microsoft-"));
  const secrets = new MemorySecretStore();
  const store = new OwnAppStore(dir, secrets);
  const ownApps: OwnAppIntegrations[] = [];
  const listener = createWebhookServer({
    routines: new RoutineStore(dir, secrets),
    gateway: { runRoutine: () => assert.fail("no routine") },
    ownApps,
  });
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  const port = (listener.address() as AddressInfo).port;
  // Registered as http://localhost/oauth/callback; any port matches, as on the real service.
  const emulator = await startMicrosoftEmulator({
    user: USER,
    clientId: CLIENT_ID,
    redirectUris: [`http://localhost${CALLBACK_PATH}`],
    seed: {
      messages: [
        {
          id: "m-lunch",
          subject: "Lunch on Friday",
          from: "bo@fabrikam.com",
          to: [USER.email],
          body: "<p>Noon at the <b>park</b>?</p>",
          contentType: "HTML",
          receivedDateTime: "2030-01-09T10:00:00Z",
          folder: "inbox",
        },
      ],
      events: [
        {
          id: "e-review",
          subject: "Design review",
          start: { dateTime: "2030-01-10T09:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2030-01-10T09:30:00.0000000", timeZone: "UTC" },
          attendees: [],
        },
      ],
      files: [
        { id: "f-plan", name: "Trip plan.md", mimeType: "text/markdown", content: "# Lisbon\nDay 1: Alfama" },
        { id: "f-deck", name: "Pitch.pptx", mimeType: "application/vnd.ms-powerpoint", content: "binary" },
      ],
    },
  });
  const microsoft = new OwnAppIntegrations(MICROSOFT, {
    store,
    urls: microsoftUrlsAt(emulator.authority, emulator.url),
    redirect: () => `http://localhost:${port}${CALLBACK_PATH}`,
  });
  ownApps.push(microsoft);
  return {
    dir,
    store,
    microsoft,
    emulator,
    close: async () => {
      await emulator.close();
      await new Promise<void>((r) => listener.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function connected(s: Awaited<ReturnType<typeof setup>>, groups: ("mail" | "calendar" | "files")[]) {
  const step = await s.microsoft.connect(
    // A secret given by mistake isn't kept or sent: a public client has none.
    { provider: "microsoft", clientId: CLIENT_ID, clientSecret: "not-for-public-clients", groups },
    "Microsoft (work)",
    new AbortController().signal,
  );
  if (step.kind !== "oauth") throw new Error("expected a sign-in");
  const url = new URL(step.url);
  assert.match(url.searchParams.get("scope") ?? "", /offline_access/);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  // The browser: the emulator sends it straight back to the gateway's callback.
  const back = await fetch(step.url);
  const page = await back.text();
  assert.equal(back.status, 200, page);
  assert.match(page, /Connected to Microsoft \(work\) as mia@contoso\.com/);
  return step.connection;
}

test("microsoft: a public client's PKCE sign-in; tokens in the secret store; no secret kept", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail", "calendar", "files"]);
    assert.equal(s.store.get(conn.id)?.account, USER.email);
    assert.equal(s.store.clientSecret(conn.id), undefined);
    assert.doesNotMatch(readFileSync(join(s.dir, "own-apps.json"), "utf8"), /M\.R3_|eyJ0eXAi/);
    const tools = await s.microsoft.tools(conn, new AbortController().signal);
    assert.deepEqual(
      tools.filter((t) => t.permission === "ask").map((t) => t.name),
      ["outlook_send", "calendar_create"],
    );
    assert.equal(tools.length, 8);
  } finally {
    await s.close();
  }
});

test("microsoft: a token the service stopped taking is refreshed and the call goes through", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail"]);
    s.emulator.expireAccessTokens();
    const r = await s.microsoft.call(conn, "outlook_search", { query: "lunch" }, ctx(true).c);
    assert.equal(r.ok, true, r.text);
    assert.equal(s.emulator.refreshes, 1);
    // The Outlook mailbox (#280) reuses the same sign-in.
    assert.deepEqual(
      s.microsoft.connections("mail").map((c) => c.id),
      [conn.id],
    );
    assert.ok(await s.microsoft.accessToken(conn.id, new AbortController().signal));
  } finally {
    await s.close();
  }
});

test("microsoft: Outlook search, read and draft run; send asks and a no stops it", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["mail"]);
    const yes = ctx(true);
    const found = await s.microsoft.call(conn, "outlook_search", { query: "lunch" }, yes.c);
    assert.match(found.text, /Lunch on Friday/);
    assert.match(found.text, /bo@fabrikam\.com/);
    const read = await s.microsoft.call(conn, "outlook_read", { id: "m-lunch" }, yes.c);
    assert.match(read.text, /Noon at the park \?/);
    const draft = await s.microsoft.call(conn, "outlook_draft", { to: "bo@fabrikam.com", subject: "Re: Lunch" }, yes.c);
    assert.equal(draft.ok, true, draft.text);
    assert.equal(yes.asked.length, 0);

    const no = ctx(false);
    const args = { to: "bo@fabrikam.com, al@fabrikam.com", subject: "Re: Lunch", body: "Yes!" };
    assert.equal((await s.microsoft.call(conn, "outlook_send", args, no.c)).ok, false);
    assert.match(no.asked[0]?.summary ?? "", /Send “Re: Lunch” to bo@fabrikam\.com, al@fabrikam\.com/);
    assert.equal(s.emulator.state.messages.filter((m) => m.folder === "sentitems").length, 0);
    const sent = await s.microsoft.call(conn, "outlook_send", args, yes.c);
    assert.equal(sent.ok, true, sent.text);
    const out = s.emulator.state.messages.filter((m) => m.folder === "sentitems");
    assert.deepEqual(out[0]?.to, ["bo@fabrikam.com", "al@fabrikam.com"]);
  } finally {
    await s.close();
  }
});

test("microsoft: Calendar list runs, create asks; OneDrive search and read", async () => {
  const s = await setup();
  try {
    const conn = await connected(s, ["calendar", "files"]);
    const yes = ctx(true);
    const range = { from: "2030-01-01T00:00:00Z", to: "2030-02-01T00:00:00Z" };
    assert.match((await s.microsoft.call(conn, "calendar_list", range, yes.c)).text, /Design review/);
    const no = ctx(false);
    const ev = { subject: "Lunch", start: "2030-01-11T12:00:00Z", end: "2030-01-11T13:00:00Z", attendees: "bo@x.com" };
    assert.equal((await s.microsoft.call(conn, "calendar_create", ev, no.c)).ok, false);
    assert.match(no.asked[0]?.summary ?? "", /Add “Lunch”.*inviting bo@x\.com/);
    assert.equal((await s.microsoft.call(conn, "calendar_create", ev, yes.c)).ok, true);
    assert.equal(s.emulator.state.events.at(-1)?.start.timeZone, "UTC");
    assert.match((await s.microsoft.call(conn, "calendar_list", range, yes.c)).text, /Lunch/);
    assert.match((await s.microsoft.call(conn, "onedrive_search", { query: "lisbon" }, yes.c)).text, /f-plan/);
    assert.match((await s.microsoft.call(conn, "onedrive_read", { id: "f-plan" }, yes.c)).text, /Day 1: Alfama/);
    assert.match((await s.microsoft.call(conn, "onedrive_read", { id: "f-deck" }, yes.c)).text, /no text to read/);
    assert.equal((await s.microsoft.call(conn, "outlook_send", { to: "a@b.c" }, yes.c)).ok, false, "mail not chosen");
  } finally {
    await s.close();
  }
});

test("microsoft: a refused sign-in says so, and HTML mail reads as text", async () => {
  const s = await setup();
  try {
    s.emulator.denyNext("access_denied");
    const step = await s.microsoft.connect(
      { provider: "microsoft", clientId: CLIENT_ID, groups: ["mail"] },
      "Microsoft",
      new AbortController().signal,
    );
    if (step.kind !== "oauth") throw new Error("expected a sign-in");
    const page = await (await fetch(step.url)).text();
    assert.match(page, /didn&#39;t sign you in|didn't sign you in/);
    assert.equal(s.store.tokens(step.connection.id), undefined);
  } finally {
    await s.close();
  }
  assert.equal(plainText("<p>a&amp;b</p><br>c"), "a&b\n\nc");
});
