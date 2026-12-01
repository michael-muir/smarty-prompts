// The openapi source (#172): an OpenAPI 3 document's operations as tools. GET and HEAD read; anything else asks.
import {
  type ApiDriver,
  type ApiSource,
  type ApiTool,
  MAX_DOCUMENT_BYTES,
  MAX_RESULT,
  MAX_TOOLS,
  readCapped,
  toolName,
  withAuth,
} from "./api-sources.ts";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const METHODS = ["get", "head", "post", "put", "patch", "delete", "options"] as const;
const MAX_REF_DEPTH = 8;

/** Resolves local `$ref`s ("#/components/…") into a copy, up to a depth; a cycle or a deeper ref becomes {}. */
export function resolveRefs(doc: Json, value: unknown, depth = 0, seen: readonly string[] = []): unknown {
  if (Array.isArray(value)) return value.map((v) => resolveRefs(doc, v, depth, seen));
  if (!isRecord(value)) return value;
  const ref = value.$ref;
  if (typeof ref === "string") {
    if (!ref.startsWith("#/") || depth >= MAX_REF_DEPTH || seen.includes(ref)) return {};
    let target: unknown = doc;
    for (const part of ref.slice(2).split("/")) {
      const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
      target = isRecord(target) ? target[key] : undefined;
    }
    return resolveRefs(doc, target ?? {}, depth + 1, [...seen, ref]);
  }
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) out[k] = resolveRefs(doc, v, depth, seen);
  return out;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The tools for every operation in a document. */
export function operationsAsTools(doc: Json): ApiTool[] {
  const tools: ApiTool[] = [];
  const taken = new Set<string>();
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = resolveRefs(doc, rawItem);
    if (!isRecord(item)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = item[method];
      if (!isRecord(op) || tools.length >= MAX_TOOLS) continue;
      const properties: Json = {};
      const required: string[] = [];
      const params: { name: string; in: "path" | "query" | "header" }[] = [];
      for (const p of [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        if (!isRecord(p) || typeof p.name !== "string") continue;
        const where = p.in;
        if (where !== "path" && where !== "query" && where !== "header") continue;
        // A later declaration (the operation's own) replaces the path item's.
        const at = params.findIndex((x) => x.name === p.name && x.in === where);
        if (at >= 0) params.splice(at, 1);
        params.push({ name: p.name, in: where });
        properties[p.name] = {
          ...(isRecord(p.schema) ? p.schema : { type: "string" }),
          ...(typeof p.description === "string" ? { description: p.description } : {}),
        };
        if (p.required === true || where === "path") required.push(p.name);
      }
      const content = isRecord(op.requestBody) && isRecord(op.requestBody.content) ? op.requestBody.content : {};
      const json = isRecord(content["application/json"]) ? content["application/json"] : undefined;
      const body = json !== undefined;
      if (json) {
        properties.body = isRecord(json.schema) ? json.schema : { type: "object" };
        if (isRecord(op.requestBody) && op.requestBody.required === true) required.push("body");
      }
      const readOnly = method === "get" || method === "head";
      const summary = str(op.summary) || str(op.description) || `${method.toUpperCase()} ${path}`;
      tools.push({
        name: toolName(str(op.operationId) || `${method}_${path}`, taken),
        description: `${summary.slice(0, 500)} (${method.toUpperCase()} ${path})`,
        inputSchema: { type: "object", properties, ...(required.length ? { required: [...new Set(required)] } : {}) },
        readOnly,
        call: { kind: "openapi", method: method.toUpperCase(), path, params, body },
      });
    }
  }
  return tools;
}

/** Where calls go: the given base URL, else the document's first server, resolved against the document's URL. */
export function baseUrlOf(doc: Json, docUrl: string, given?: string): string {
  if (given) return given.replace(/\/+$/, "");
  const first = Array.isArray(doc.servers) ? doc.servers[0] : undefined;
  const server = isRecord(first) && typeof first.url === "string" ? first.url : "/";
  return new URL(server, docUrl).toString().replace(/\/+$/, "");
}

export const openApiDriver: ApiDriver = {
  async discover(app, secret, signal) {
    const url = new URL(app.url);
    const headers = new Headers({ accept: "application/json" });
    withAuth(url, headers, app.auth, secret);
    const res = await fetch(url, { headers, signal });
    if (!res.ok) throw new Error(`Couldn't read the OpenAPI document (HTTP ${res.status}).`);
    let doc: unknown;
    try {
      doc = JSON.parse(await readCapped(res, MAX_DOCUMENT_BYTES));
    } catch (err) {
      throw new Error(`The OpenAPI document isn't JSON we can read: ${err instanceof Error ? err.message : err}`);
    }
    if (!isRecord(doc) || typeof doc.openapi !== "string" || !doc.openapi.startsWith("3.")) {
      throw new Error("This isn't an OpenAPI 3 document.");
    }
    const tools = operationsAsTools(doc);
    if (!tools.length) throw new Error("The document has no operations.");
    return { tools, baseUrl: baseUrlOf(doc, app.url, app.baseUrl) };
  },

  async invoke(source, tool, args, secret, signal) {
    if (tool.call.kind !== "openapi") throw new Error("Not an OpenAPI operation.");
    const call = tool.call;
    let path = call.path;
    const headers = new Headers({ accept: "application/json" });
    const query: [string, string][] = [];
    for (const p of call.params) {
      const v = args[p.name];
      if (v === undefined || v === null) {
        if (p.in === "path") throw new Error(`"${p.name}" is required.`);
        continue;
      }
      const text = typeof v === "string" ? v : JSON.stringify(v);
      // Encoded, so a value can't leave the operation's path.
      if (p.in === "path") path = path.replaceAll(`{${p.name}}`, encodeURIComponent(text));
      else if (p.in === "query") query.push([p.name, text]);
      else headers.set(p.name, text);
    }
    const base = source.baseUrl ?? new URL("/", source.url).toString();
    const url = new URL(base.replace(/\/+$/, "") + path);
    for (const [k, v] of query) url.searchParams.append(k, v);
    withAuth(url, headers, source.auth, secret);
    const init: RequestInit = { method: call.method, headers, signal };
    if (call.body && args.body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(args.body);
    }
    const res = await fetch(url, init);
    const text = await readCapped(res, MAX_RESULT * 4).catch((err: unknown) => {
      if (signal.aborted) throw err;
      return "(The response was too large to show.)";
    });
    return { ok: res.ok, text: res.ok ? text || `HTTP ${res.status}` : `HTTP ${res.status}: ${text}` };
  },

  describe(tool: ApiTool, source: ApiSource) {
    const call = tool.call;
    return call.kind === "openapi" ? `${call.method} ${call.path} on ${source.name}` : tool.name;
  },
};
