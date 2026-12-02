// Connected apps from every source (issues 171-173): the add-an-API form, Pipedream's keys, per-bot access, and the
// words the page uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  apiFormRequest,
  botsText,
  EMPTY_API_FORM,
  pipedreamRequest,
  sourceLabel,
  stepText,
  toggleBot,
} from "../src/connectors/integrations-view.ts";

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
