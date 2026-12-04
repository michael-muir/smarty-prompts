// Connected apps from every source (issues 171-173): the add-an-API form, Pipedream's keys, per-bot access, and the
// words the page uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  apiFormRequest,
  botsText,
  catalogCountText,
  connectLabel,
  deviceCodeText,
  EMPTY_API_FORM,
  EMPTY_OWN_APP_FORM,
  isConnectable,
  isLoopbackRedirect,
  isOwnApp,
  OWN_APP_SETUP,
  ownAppRequest,
  ownAppSteps,
  ownAppText,
  pipedreamRequest,
  shareText,
  showsShareSwitch,
  sourceLabel,
  stepText,
  toggleBot,
} from "../src/connectors/integrations-view.ts";

test("share with the team (issue 309): only on a team, only for its owner and admins", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const mia = { id: "m", name: "Mia", role: "owner" as const, createdAt: at };
  const bo = { id: "b", name: "Bo", role: "member" as const, createdAt: at };
  const ada = { id: "a", name: "Ada", role: "admin" as const, createdAt: at };
  const people = [mia, bo, ada];
  assert.equal(showsShareSwitch(undefined), false);
  assert.equal(showsShareSwitch({ me: null, people: [], invites: [] }), false);
  assert.equal(showsShareSwitch({ me: mia, people: [mia], invites: [] }), false, "alone, there's nobody to share with");
  assert.equal(showsShareSwitch({ me: mia, people, invites: [] }), true);
  assert.equal(showsShareSwitch({ me: ada, people, invites: [] }), true);
  assert.equal(showsShareSwitch({ me: bo, people, invites: [] }), false);
  assert.match(shareText(true), /Everyone on the team/);
  assert.match(shareText(undefined), /Only the team owner's/);
});

test("own app (issue 289): Google needs the client ID, secret and a group; the account names the connection", () => {
  const f = { ...EMPTY_OWN_APP_FORM, clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-1" };
  assert.deepEqual(ownAppRequest("google", { ...f, clientId: "" }), { error: "Paste your app's client ID." });
  assert.deepEqual(ownAppRequest("google", { ...f, clientSecret: " " }), { error: "Paste your app's client secret." });
  assert.deepEqual(ownAppRequest("google", { ...f, groups: [] }), {
    error: "Choose at least one of mail, calendar and files.",
  });
  assert.deepEqual(ownAppRequest("google", { ...f, account: " work ", groups: ["mail"] }), {
    app: { provider: "google", clientId: f.clientId, clientSecret: "GOCSPX-1", groups: ["mail"] },
    account: "Google (work)",
  });
  assert.ok(OWN_APP_SETUP.google.steps.length >= 4);
  assert.equal(isOwnApp("google"), true);
  assert.equal(isOwnApp("composio"), false);
  assert.equal(sourceLabel("google"), "Google");
});

test("own app (issue 290): Microsoft is a public client: no secret asked for or sent", () => {
  const f = { ...EMPTY_OWN_APP_FORM, clientId: "6f1c2b9e-0000-4000-8000-00000000c1d0", clientSecret: "typed anyway" };
  assert.equal(OWN_APP_SETUP.microsoft.secret, false);
  assert.deepEqual(ownAppRequest("microsoft", f), {
    app: { provider: "microsoft", clientId: f.clientId, groups: ["mail", "calendar", "files"] },
    account: "Microsoft",
  });
  assert.ok(OWN_APP_SETUP.microsoft.steps.some((s) => s.includes("http://localhost/oauth/callback")));
});

test("catalog (issue 291): which sources connect here, the button words and the count", () => {
  assert.equal(isConnectable("composio"), true);
  assert.equal(isConnectable("google"), true);
  assert.equal(isConnectable("builtin"), false);
  assert.equal(connectLabel("composio", 1), "Connect");
  assert.equal(connectLabel("pipedream", 2), "Connect with Pipedream");
  assert.equal(catalogCountText(0), "Nothing found. Try other words or another category.");
  assert.equal(catalogCountText(1), "1 app");
  assert.equal(catalogCountText(12), "12 apps");
});

test("own app: a connection's line says its groups and who's signed in, or that it needs signing in", () => {
  const c = { id: "1", provider: "google" as const, name: "Google", bots: null, groups: ["mail" as const] };
  assert.equal(ownAppText({ ...c, signedIn: true, account: "mia@example.com" }), "Mail · mia@example.com");
  assert.equal(ownAppText({ ...c, signedIn: false }), "Mail · Needs signing in");
});

const form = { ...EMPTY_API_FORM, name: "Billing", url: "https://api.example.com/openapi.json", key: "sk-1" };

test("add an API: what's sent, with the key only when there is one", () => {
  assert.deepEqual(apiFormRequest(form), {
    app: {
      provider: "openapi",
      url: "https://api.example.com/openapi.json",
      auth: { scheme: "bearer" },
      secret: "sk-1",
    },
    account: "Billing",
  });
  assert.deepEqual(
    apiFormRequest({ ...form, kind: "graphql", url: "https://g.example/graphql", scheme: "header", param: "X-Key" }),
    {
      app: {
        provider: "graphql",
        url: "https://g.example/graphql",
        auth: { scheme: "header", name: "X-Key" },
        secret: "sk-1",
      },
      account: "Billing",
    },
  );
  assert.deepEqual(apiFormRequest({ ...form, scheme: "none", key: "" }), {
    app: { provider: "openapi", url: "https://api.example.com/openapi.json", auth: { scheme: "none" } },
    account: "Billing",
  });
});

test("add an API: plain reasons for what's missing", () => {
  const why = (f: Partial<typeof form>) => {
    const r = apiFormRequest({ ...form, ...f });
    return "error" in r ? r.error : "";
  };
  assert.match(why({ name: " " }), /name/);
  assert.match(why({ url: "api.example.com" }), /OpenAPI document/);
  assert.match(why({ baseUrl: "ftp://x" }), /base address/);
  assert.match(why({ scheme: "query", param: "" }), /parameter/);
  assert.match(why({ key: "" }), /key/);
});

test("pipedream: four values, the project id as Pipedream writes it", () => {
  const ok = { clientId: "c", clientSecret: "s", projectId: "proj_abc", environment: "production" };
  assert.deepEqual(pipedreamRequest(ok), ok);
  assert.ok("error" in pipedreamRequest({ ...ok, projectId: "abc" }));
  assert.ok("error" in pipedreamRequest({ ...ok, environment: "staging" }));
  assert.ok("error" in pipedreamRequest({ ...ok, clientSecret: " " }));
});

test("bots: every bot is null; unticking one lists the rest; ticking it back is every bot again", () => {
  const all = ["a", "b", "c"];
  assert.deepEqual(toggleBot(null, all, "b"), ["a", "c"]);
  assert.equal(toggleBot(["a", "c"], all, "b"), null);
  assert.deepEqual(toggleBot(["a"], all, "a"), []);
  const names = new Map([["a", "Nova"]]);
  assert.equal(botsText(null, names), "Every bot");
  assert.equal(botsText([], names), "No bots");
  assert.equal(botsText(["a", "z"], names), "Nova, z");
});

test("words: sources by name, and what a connect step asks next", () => {
  assert.equal(sourceLabel("composio"), "Composio");
  assert.equal(sourceLabel("builtin"), "Built in");
  const c = { provider: "composio" as const, id: "x" };
  assert.equal(stepText({ kind: "done", connection: c }), "Connected.");
  assert.match(stepText({ kind: "oauth", connection: c, url: "https://x" }), /browser/);
  assert.match(stepText({ kind: "form", connection: c, fields: [] }), /custom app/);
});

test("own app on a server (issue 306): the steps follow the redirect; a device code's line", () => {
  assert.equal(isLoopbackRedirect(undefined), true);
  assert.equal(isLoopbackRedirect("http://127.0.0.1:8790/oauth/callback"), true);
  assert.equal(isLoopbackRedirect("http://localhost:8790/oauth/callback"), true);
  assert.equal(isLoopbackRedirect("https://bots.example.com/oauth/callback"), false);
  assert.deepEqual(ownAppSteps("google", "http://127.0.0.1:1/oauth/callback"), OWN_APP_SETUP.google.steps);
  const google = ownAppSteps("google", "https://bots.example.com/oauth/callback").join(" ");
  assert.match(google, /Web application/);
  assert.doesNotMatch(google, /Desktop app/);
  const microsoft = ownAppSteps("microsoft", "https://bots.example.com/oauth/callback").join(" ");
  assert.match(microsoft, /redirect below/);
  assert.match(microsoft, /Allow public client flows/);
  assert.equal(
    deviceCodeText({ userCode: "AB12CD34", verificationUri: "https://microsoft.com/devicelogin" }),
    "Go to https://microsoft.com/devicelogin on any device and enter AB12CD34. This page updates when you're done.",
  );
});
