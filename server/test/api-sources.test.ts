// OpenAPI and GraphQL sources (#172), against local fixture servers: tools from a document or introspection, calls,
// approvals for anything that changes something, and keys kept out of files and results.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ApiSourceIntegrations, ApiSourceStore } from "../src/integrations/api-sources.ts";
import { graphqlDriver, operationKinds } from "../src/integrations/graphql.ts";
import { openApiDriver } from "../src/integrations/openapi.ts";
import type { CallContext, ConnectionRef } from "../src/integrations/types.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import type { ApprovalRequest } from "../src/types.ts";

const KEY = "sk-live-0123456789abcdef";
const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "smarty-api-"));
  dirs.push(d);
  return d;
};

interface Seen {
  method: string;
  url: string;
  auth: string | undefined;
  body: string;
}
const seen: Seen[] = [];
let slow = false;

const DOC = {
  openapi: "3.0.3",
  info: { title: "Pets", version: "1" },
  servers: [{ url: "/api" }],
  components: {
    schemas: {
      Pet: { type: "object", properties: { name: { type: "string" }, owner: { $ref: "#/components/schemas/Pet" } } },
    },
    parameters: { Limit: { name: "limit", in: "query", schema: { type: "integer" } } },
  },
  paths: {
    "/pets/{petId}": {
      parameters: [{ name: "petId", in: "path", required: true, schema: { type: "string" } }],
      get: { operationId: "getPet", summary: "Get a pet" },
      delete: { operationId: "deletePet", summary: "Delete a pet" },
    },
    "/pets": {
      get: { operationId: "listPets", parameters: [{ $ref: "#/components/parameters/Limit" }] },
      post: {
        summary: "Add a pet",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
        },
      },
    },
  },
};

const SCHEMA = {
  data: {
    __schema: {
      queryType: { name: "Query" },
      mutationType: { name: "Mutation" },
      types: [
        {
          kind: "OBJECT",
          name: "Query",
          fields: [
            {
              name: "pet",
              args: [{ name: "id", type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "ID" } } }],
              type: { kind: "OBJECT", name: "Pet" },
            },
          ],
        },
        {
          kind: "OBJECT",
          name: "Mutation",
          fields: [
            {
              name: "addPet",
              args: [{ name: "name", type: { kind: "SCALAR", name: "String" } }],
              type: { kind: "OBJECT", name: "Pet" },
            },
          ],
        },
      ],
    },
  },
};

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const server: Server = createServer(async (req, res) => {
  const text = await body(req);
  seen.push({ method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body: text });
  const json = (status: number, v: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(v));
  };
  if (slow) return; // never answers: the caller's signal must end it
  if (req.url === "/openapi.json") return json(200, DOC);
  if (req.url?.startsWith("/api/pets/")) return json(200, { name: decodeURIComponent(req.url.slice(10)), echo: KEY });
  if (req.url?.startsWith("/api/pets")) return json(req.method === "POST" ? 201 : 200, { ok: true, url: req.url });
  if (req.url === "/graphql") {
    if (req.method !== "POST") return json(405, { error: "POST only" });
    const q = String((JSON.parse(text || "{}") as { query?: string }).query ?? "");
    if (q.includes("__schema")) return json(200, SCHEMA);
    if (q.includes("broken")) return json(200, { errors: [{ message: "Cannot query field broken" }] });
    return json(200, { data: { pet: { name: "Rex" } } });
  }
  json(404, {});
});
let root = "";
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function setup() {
  const dataDir = tempDir();
  const secrets = new MemorySecretStore();
  const store = new ApiSourceStore(dataDir, secrets);
  return {
    dataDir,
    secrets,
    store,
    openapi: new ApiSourceIntegrations("openapi", { store, driver: openApiDriver }),
    graphql: new ApiSourceIntegrations("graphql", { store, driver: graphqlDriver }),
  };
}

function ctx(answer: boolean, signal = new AbortController().signal) {
  const asked: ApprovalRequest[] = [];
  const c: CallContext = {
    signal,
    botId: "nova",
    requestApproval: async (r) => {
      asked.push(r);
      return answer ? { allow: true } : { allow: false, reason: "Not now" };
    },
  };
  return { c, asked };
}

const signal = () => new AbortController().signal;

async function connectPets(s: ReturnType<typeof setup>): Promise<ConnectionRef> {
  const step = await s.openapi.connect(
    { provider: "openapi", url: `${root}/openapi.json`, secret: KEY },
    "Pets",
    signal(),
  );
  assert.equal(step.kind, "done");
  return step.connection;
}

test("openapi: operations become tools with their parameters and body", async () => {
  const s = setup();
  const tools = await s.openapi.tools(await connectPets(s), signal());
  const byName = new Map(tools.map((t) => [t.name, t]));
  assert.deepEqual([...byName.keys()].sort(), ["deletePet", "getPet", "listPets", "post_pets"]);
  assert.deepEqual(byName.get("getPet")?.inputSchema.required, ["petId"]);
  assert.equal(byName.get("getPet")?.permission, "allow");
  assert.equal(byName.get("deletePet")?.permission, "ask");
  const listProps = byName.get("listPets")?.inputSchema.properties as Record<string, unknown>;
  assert.deepEqual(listProps.limit, { type: "integer" }, "a $ref parameter is resolved");
  const post = byName.get("post_pets")?.inputSchema as {
    properties: { body: { properties: Record<string, unknown> } };
    required: string[];
  };
  assert.ok(post.properties.body.properties.name, "the body schema is resolved");
  assert.deepEqual(post.required, ["body"]);
  assert.deepEqual(post.properties.body.properties.owner, {}, "a cycle is cut");
});

test("openapi: a GET runs and fills path and query parameters", async () => {
  const s = setup();
  const conn = await connectPets(s);
  const { c, asked } = ctx(true);
  const r = await s.openapi.call(conn, "getPet", { petId: "a/../b c" }, c);
  assert.equal(r.ok, true);
  assert.equal(asked.length, 0, "a read runs without asking");
  assert.equal(seen.at(-1)?.url, "/api/pets/a%2F..%2Fb%20c", "path values stay inside the path");
  assert.equal(seen.at(-1)?.auth, `Bearer ${KEY}`);
  await s.openapi.call(conn, "listPets", { limit: 5 }, c);
  assert.equal(seen.at(-1)?.url, "/api/pets?limit=5");
});

test("openapi: a POST asks, and a denial never sends it", async () => {
  const s = setup();
  const conn = await connectPets(s);
  const before = seen.length;
  const no = ctx(false);
  const denied = await s.openapi.call(conn, "post_pets", { body: { name: "Rex" } }, no.c);
  assert.equal(denied.ok, false);
  assert.equal(no.asked.length, 1);
  assert.match(no.asked[0]?.summary ?? "", /POST \/pets/);
  assert.equal(seen.length, before, "nothing was sent");
  const yes = ctx(true);
  const sent = await s.openapi.call(conn, "post_pets", { body: { name: "Rex" } }, yes.c);
  assert.equal(sent.ok, true);
  assert.equal(seen.at(-1)?.method, "POST");
  assert.equal(seen.at(-1)?.body, '{"name":"Rex"}');
});

test("graphql: introspection fills the tool descriptions", async () => {
  const s = setup();
  const step = await s.graphql.connect(
    { provider: "graphql", url: `${root}/graphql`, secret: KEY },
    "Pets API",
    signal(),
  );
  const tools = await s.graphql.tools(step.connection, signal());
  assert.deepEqual(
    tools.map((t) => [t.name, t.permission]),
    [
      ["graphql_query", "allow"],
      ["graphql_mutation", "ask"],
    ],
  );
  assert.match(tools[0]?.description ?? "", /pet\(id: ID!\): Pet/);
  assert.match(tools[1]?.description ?? "", /addPet\(name: String\): Pet/);
});

test("graphql: a query runs; errors are not ok", async () => {
  const s = setup();
  const conn = (await s.graphql.connect({ provider: "graphql", url: `${root}/graphql` }, "G", signal())).connection;
  const { c, asked } = ctx(true);
  const r = await s.graphql.call(conn, "graphql_query", { query: '{ pet(id: "1") { name } }' }, c);
  assert.equal(r.ok, true);
  assert.match(r.text, /Rex/);
  assert.equal(asked.length, 0);
  const bad = await s.graphql.call(conn, "graphql_query", { query: "{ broken }" }, c);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /Cannot query field/);
});

test("graphql: a mutation asks; a query that hides a mutation is refused", async () => {
  const s = setup();
  const conn = (await s.graphql.connect({ provider: "graphql", url: `${root}/graphql` }, "G", signal())).connection;
  const before = seen.length;
  const hidden = await s.graphql.call(
    conn,
    "graphql_query",
    { query: '# note\nquery A { a } mutation B { addPet(name: "x") { name } }' },
    ctx(true).c,
  );
  assert.equal(hidden.ok, false);
  assert.match(hidden.text, /graphql_mutation/);
  assert.equal(seen.length, before);
  const { c, asked } = ctx(true);
  const done = await s.graphql.call(conn, "graphql_mutation", { query: 'mutation { addPet(name: "x") { name } }' }, c);
  assert.equal(asked.length, 1);
  assert.equal(done.ok, true);
  assert.deepEqual([...operationKinds('{ a } # mutation\n"mutation"')], ["query"]);
});

test("api sources: the key is in the secret store only, and cut out of results", async () => {
  const s = setup();
  const conn = await connectPets(s);
  assert.ok(!readFileSync(join(s.dataDir, "api-sources.json"), "utf8").includes(KEY));
  assert.ok(!JSON.stringify(await s.openapi.tools(conn, signal())).includes(KEY));
  assert.equal(s.store.secret(conn.id), KEY);
  const r = await s.openapi.call(conn, "getPet", { petId: "1" }, ctx(true).c);
  assert.ok(!r.text.includes(KEY), "the echoed key is cut out");
  s.store.remove(conn.id);
  assert.equal(s.secrets.get(`api-source:${conn.id}`), undefined);
});

test("api sources: a bot that isn't allowed is refused", async () => {
  const s = setup();
  const conn = await connectPets(s);
  const source = s.store.get(conn.id);
  assert.ok(source);
  // Allowed bots are set by the person; here straight in the file the store reads.
  const file = join(s.dataDir, "api-sources.json");
  const saved = JSON.parse(readFileSync(file, "utf8")) as { bots?: string[] }[];
  saved[0] = { ...saved[0], bots: ["other"] };
  writeFileSync(file, JSON.stringify(saved));
  const again = new ApiSourceIntegrations("openapi", {
    store: new ApiSourceStore(s.dataDir, s.secrets),
    driver: openApiDriver,
  });
  const r = await again.call(conn, "getPet", { petId: "1" }, ctx(true).c);
  assert.equal(r.ok, false);
  assert.match(r.text, /can't use/);
});

test("api sources: a call stops when the signal fires", async () => {
  const s = setup();
  const conn = await connectPets(s);
  const controller = new AbortController();
  slow = true;
  try {
    const started = Date.now();
    setTimeout(() => controller.abort(), 50);
    const r = await s.openapi.call(conn, "getPet", { petId: "1" }, ctx(true, controller.signal).c);
    assert.equal(r.ok, false);
    assert.equal(r.text, "Stopped.");
    assert.ok(Date.now() - started < 2000);
  } finally {
    slow = false;
  }
});

test("api sources: a document that isn't OpenAPI 3 keeps nothing", async () => {
  const s = setup();
  await assert.rejects(
    s.openapi.connect({ provider: "openapi", url: `${root}/graphql` }, "x", signal()),
    /HTTP|OpenAPI/,
  );
  assert.deepEqual(s.store.list(), []);
});
