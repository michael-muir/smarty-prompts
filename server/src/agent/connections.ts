// Model connections (#163): turning a connection and a model id into a Pi model, and discovering its models.
import { type Api, getModels, type KnownProvider, type Model } from "@mariozechner/pi-ai";
import {
  CONNECTION_KINDS,
  type ConnectionKind,
  type ConnectionModel,
  type ModelCapabilities,
  type ModelConnection,
} from "../types.ts";

const DEFAULT_BASE_URL: Partial<Record<ConnectionKind, string>> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
};

const API: Record<ConnectionKind, Api> = {
  anthropic: "anthropic-messages",
  // Chat Completions, which every OpenAI-compatible server speaks.
  openai: "openai-completions",
  google: "google-generative-ai",
  "openai-compatible": "openai-completions",
};

/** Pi's catalog for the kinds it knows, so hosted models get real capabilities without the user typing them. */
const CATALOG: Partial<Record<ConnectionKind, KnownProvider>> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "google",
};

/** Used for a model neither the user nor Pi's catalog describes. */
export const DEFAULT_CAPABILITIES: ModelCapabilities = { images: false, thinking: false, contextLimit: 128_000 };
const DEFAULT_MAX_TOKENS = 8192;

export function baseUrlOf(connection: ModelConnection): string {
  const url = connection.baseUrl || DEFAULT_BASE_URL[connection.kind];
  if (!url) throw new Error(`The connection "${connection.id}" needs a server address.`);
  return url.replace(/\/+$/, "");
}

function catalogModel(kind: ConnectionKind, id: string): Model<Api> | undefined {
  const provider = CATALOG[kind];
  if (!provider) return undefined;
  const models: Model<Api>[] = getModels(provider);
  return models.find((m) => m.id === id);
}

/** What a model can do: as recorded on the connection, else from Pi's catalog, else the defaults. */
export function capabilitiesOf(connection: ModelConnection, modelId: string): ModelCapabilities {
  const recorded = connection.models.find((m) => m.id === modelId);
  if (recorded) return recorded.capabilities;
  const known = catalogModel(connection.kind, modelId);
  if (!known) return DEFAULT_CAPABILITIES;
  return { images: known.input.includes("image"), thinking: known.reasoning, contextLimit: known.contextWindow };
}

/** Whether the connection or Pi's catalog describes the model, so its capabilities are known rather than guessed. */
export function knowsModel(connection: ModelConnection, modelId: string): boolean {
  return connection.models.some((m) => m.id === modelId) || catalogModel(connection.kind, modelId) !== undefined;
}

/** The Pi model for one of the connection's models, pointed at the connection's server. */
export function toPiModel(connection: ModelConnection, modelId: string): Model<Api> {
  const caps = capabilitiesOf(connection, modelId);
  const known = catalogModel(connection.kind, modelId);
  return {
    id: modelId,
    name: known?.name ?? modelId,
    api: API[connection.kind],
    provider: CATALOG[connection.kind] ?? connection.id,
    baseUrl: baseUrlOf(connection),
    reasoning: caps.thinking,
    input: caps.images ? ["text", "image"] : ["text"],
    cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: caps.contextLimit,
    maxTokens: Math.min(known?.maxTokens ?? DEFAULT_MAX_TOKENS, caps.contextLimit),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The connection's model list request: where, and with which headers. The key is never logged. */
function listRequest(connection: ModelConnection, apiKey: string | undefined): { url: string; headers: Headers } {
  const base = baseUrlOf(connection);
  const headers = new Headers();
  if (connection.kind === "anthropic") {
    headers.set("anthropic-version", "2023-06-01");
    if (apiKey) headers.set("x-api-key", apiKey);
  } else if (connection.kind === "google") {
    if (apiKey) headers.set("x-goog-api-key", apiKey);
  } else if (apiKey) headers.set("authorization", `Bearer ${apiKey}`);
  return { url: `${base}${connection.kind === "anthropic" ? "/v1/models" : "/models"}`, headers };
}

/**
 * The models a connection's server lists, each with its capabilities (FR-AG-2). Throws a short message on failure.
 */
export async function discoverModels(
  connection: ModelConnection,
  apiKey: string | undefined,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<ConnectionModel[]> {
  const { url, headers } = listRequest(connection, apiKey);
  const res = await fetchFn(url, { headers, signal });
  if (!res.ok) throw new Error(`Couldn't list the models (HTTP ${res.status}).`);
  const body: unknown = await res.json();
  const list = isRecord(body) ? (connection.kind === "google" ? body.models : body.data) : undefined;
  if (!Array.isArray(list)) throw new Error("The server's model list wasn't in a format we know.");
  const ids = list.flatMap((m) => {
    if (!isRecord(m)) return [];
    const id = typeof m.id === "string" ? m.id : typeof m.name === "string" ? m.name.replace(/^models\//, "") : "";
    return id ? [id] : [];
  });
  return ids.map((id) => ({ id, capabilities: capabilitiesOf(connection, id) }));
}

/** Reads a connection from untrusted input (a settings file or a request), or says what is wrong. */
export function parseConnection(v: unknown): ModelConnection | string {
  if (!isRecord(v)) return "A connection must be an object.";
  const { id, kind, baseUrl, keyRef, models } = v;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    return "A connection needs an id (letters, digits, - or _).";
  if (typeof kind !== "string" || !CONNECTION_KINDS.some((k) => k === kind))
    return `Unknown connection kind "${String(kind)}".`;
  const connectionKind = kind as ConnectionKind;
  if (baseUrl !== undefined && (typeof baseUrl !== "string" || !/^https?:\/\//.test(baseUrl))) {
    return "The server address must start with http:// or https://.";
  }
  if (connectionKind === "openai-compatible" && !baseUrl)
    return "An OpenAI-compatible connection needs a server address.";
  if (keyRef !== undefined && typeof keyRef !== "string") return "keyRef must be a string.";
  const parsedModels: ConnectionModel[] = [];
  for (const m of Array.isArray(models) ? models : []) {
    if (!isRecord(m) || typeof m.id !== "string" || !m.id) return "Each model needs an id.";
    const c = isRecord(m.capabilities) ? m.capabilities : {};
    parsedModels.push({
      id: m.id,
      capabilities: {
        images: c.images === true,
        thinking: c.thinking === true,
        contextLimit:
          typeof c.contextLimit === "number" && c.contextLimit > 0 ? c.contextLimit : DEFAULT_CAPABILITIES.contextLimit,
      },
    });
  }
  return {
    id,
    kind: connectionKind,
    ...(typeof baseUrl === "string" ? { baseUrl } : {}),
    ...(typeof keyRef === "string" ? { keyRef } : {}),
    models: parsedModels,
  };
}
