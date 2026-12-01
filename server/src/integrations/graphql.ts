// The graphql source (#172): a GraphQL endpoint as two tools, a query (runs) and a mutation (always asks), with
// the introspected schema in their descriptions.
import { type ApiDriver, type ApiTool, MAX_DOCUMENT_BYTES, MAX_RESULT, readCapped, withAuth } from "./api-sources.ts";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const MAX_SUMMARY = 8000;

const TYPE_REF = "kind name ofType { kind name ofType { kind name ofType { kind name } } }";
export const INTROSPECTION = `query Introspect { __schema { queryType { name } mutationType { name } types { kind name fields { name args { name type { ${TYPE_REF} } } type { ${TYPE_REF} } } } } }`;

/** A type reference as written in GraphQL: [Item!]! */
function typeName(t: unknown): string {
  if (!isRecord(t)) return "?";
  if (t.kind === "NON_NULL") return `${typeName(t.ofType)}!`;
  if (t.kind === "LIST") return `[${typeName(t.ofType)}]`;
  return typeof t.name === "string" ? t.name : "?";
}

/** The root query and mutation fields as short SDL lines, cut to a size a model's tool list can carry. */
export function schemaSummary(data: unknown): { query: string; mutation: string } {
  const schema = isRecord(data) && isRecord(data.__schema) ? data.__schema : {};
  const types = Array.isArray(schema.types) ? schema.types.filter(isRecord) : [];
  const fieldsOf = (root: unknown) => {
    const name = isRecord(root) ? root.name : undefined;
    const type = types.find((t) => t.name === name);
    const fields = type && Array.isArray(type.fields) ? type.fields.filter(isRecord) : [];
    const lines = fields.map((f) => {
      const args = Array.isArray(f.args) ? f.args.filter(isRecord) : [];
      const list = args.length ? `(${args.map((a) => `${String(a.name)}: ${typeName(a.type)}`).join(", ")})` : "";
      return `${String(f.name)}${list}: ${typeName(f.type)}`;
    });
    const text = lines.join("\n");
    return text.length > MAX_SUMMARY / 2 ? `${text.slice(0, MAX_SUMMARY / 2)}\n… (more)` : text;
  };
  return { query: fieldsOf(schema.queryType), mutation: fieldsOf(schema.mutationType) };
}

/** The operation kinds in a document, ignoring comments and strings. */
export function operationKinds(document: string): Set<string> {
  const plain = document.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|#[^\n]*/g, " ");
  const kinds = new Set<string>();
  // An operation starts at the top level: at the start, or after a closing brace.
  for (const m of plain.matchAll(/(?:^|\})\s*(query|mutation|subscription|\{)/g)) {
    kinds.add(m[1] === "{" ? "query" : (m[1] ?? "query"));
  }
  return kinds;
}

const INPUT = {
  type: "object",
  properties: {
    query: { type: "string", description: "The GraphQL document." },
    variables: { type: "object", description: "Variables for the document." },
  },
  required: ["query"],
};

async function post(
  url: string,
  auth: Parameters<typeof withAuth>[2],
  secret: string | undefined,
  body: unknown,
  signal: AbortSignal,
  max: number,
): Promise<{ status: number; ok: boolean; text: string }> {
  const target = new URL(url);
  const headers = new Headers({ "content-type": "application/json", accept: "application/json" });
  withAuth(target, headers, auth, secret);
  const res = await fetch(target, { method: "POST", headers, body: JSON.stringify(body), signal });
  return { status: res.status, ok: res.ok, text: await readCapped(res, max) };
}

export const graphqlDriver: ApiDriver = {
  async discover(app, secret, signal) {
    const r = await post(app.url, app.auth, secret, { query: INTROSPECTION }, signal, MAX_DOCUMENT_BYTES);
    if (!r.ok) throw new Error(`The GraphQL endpoint answered HTTP ${r.status}.`);
    const parsed: unknown = JSON.parse(r.text);
    if (!isRecord(parsed) || !isRecord(parsed.data)) throw new Error("The endpoint didn't answer introspection.");
    const { query, mutation } = schemaSummary(parsed.data);
    const tools: ApiTool[] = [
      {
        name: "graphql_query",
        description: `Run a GraphQL query (no mutations). The query fields:\n${query || "(none listed)"}`,
        inputSchema: INPUT,
        readOnly: true,
        call: { kind: "graphql", operation: "query" },
      },
    ];
    if (mutation) {
      tools.push({
        name: "graphql_mutation",
        description: `Run a GraphQL mutation; the user approves each one. The mutation fields:\n${mutation}`,
        inputSchema: INPUT,
        readOnly: false,
        call: { kind: "graphql", operation: "mutation" },
      });
    }
    return { tools };
  },

  async invoke(source, tool, args, secret, signal) {
    if (tool.call.kind !== "graphql") throw new Error("Not a GraphQL tool.");
    const document = typeof args.query === "string" ? args.query : "";
    if (!document.trim()) return { ok: false, text: '"query" must be a GraphQL document.' };
    const kinds = operationKinds(document);
    if (kinds.has("subscription")) return { ok: false, text: "Subscriptions aren't supported." };
    if (tool.call.operation === "query" && kinds.has("mutation")) {
      return { ok: false, text: "This document changes data: use graphql_mutation, which asks the user first." };
    }
    const variables = typeof args.variables === "object" && args.variables !== null ? args.variables : undefined;
    const r = await post(
      source.url,
      source.auth,
      secret,
      { query: document, ...(variables ? { variables } : {}) },
      signal,
      MAX_RESULT * 4,
    );
    let errors = false;
    try {
      const parsed: unknown = JSON.parse(r.text);
      errors = isRecord(parsed) && Array.isArray(parsed.errors) && parsed.errors.length > 0;
    } catch {
      errors = true;
    }
    return { ok: r.ok && !errors, text: r.ok ? r.text : `HTTP ${r.status}: ${r.text}` };
  },

  describe(tool, source) {
    return `${tool.call.kind === "graphql" ? tool.call.operation : tool.name} on ${source.name}`;
  },
};
