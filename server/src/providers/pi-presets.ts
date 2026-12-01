// API-model presets on Pi (#163 follow-up): openai, xai, openrouter, ollama, lmstudio and gemini bots run on Pi's
// agent loop. Settings (key, model list, configured) still come from the existing presets; saved conversations from
// the built-in loop are converted the first time a bot continues one.
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@mariozechner/pi-ai";
import { discoverModels } from "../agent/connections.ts";
import type { LoopProvider } from "../agent/loop.ts";
import type { ChatMessage } from "../agent/model.ts";
import { SessionStore } from "../agent/sessions.ts";
import type { Tool } from "../tools/index.ts";
import type { AgentProvider, ConnectionKind, ModelConnection, ModelRef, ProviderId, RunRequest } from "../types.ts";
import { PiProvider, type PiTarget } from "./pi.ts";

export interface PiPresetOptions {
  id: ProviderId;
  kind: ConnectionKind;
  baseUrl: string;
  local: boolean;
  defaultModel?: string;
  /** Read on every run, so a key saved in Settings is used by the next message. */
  apiKey: () => string | undefined;
  /** The environment variable named in the "add a key" message. */
  keyEnv: string;
  /** The existing preset: its info and model list stay as they were. */
  legacy: LoopProvider;
  dataDir: string;
  tools?: Tool[];
}

const EMPTY_USAGE: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/**
 * Converts a built-in loop conversation to Pi messages, one for one, so saved checkpoints (message counts) still
 * point at the same place. Provider-specific data (Gemini's thought signatures) is dropped: Pi treats these turns
 * as coming from another model and sends them as plain history.
 */
export function fromChatMessages(messages: ChatMessage[]): AgentMessage[] {
  return messages.map((m): AgentMessage => {
    if (m.role === "user") return { role: "user", content: m.text, timestamp: 0 } satisfies UserMessage;
    if (m.role === "tool") {
      return {
        role: "toolResult",
        toolCallId: m.toolCallId,
        toolName: m.name,
        content: [{ type: "text", text: m.output }],
        isError: m.isError,
        timestamp: 0,
      } satisfies ToolResultMessage;
    }
    return {
      role: "assistant",
      content: [
        ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
        ...m.toolCalls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.input })),
      ],
      api: "migrated",
      provider: "migrated",
      model: "migrated",
      usage: EMPTY_USAGE,
      stopReason: m.toolCalls.length ? "toolUse" : "stop",
      timestamp: 0,
    } satisfies AssistantMessage;
  });
}

const noKeyMessage = (keyEnv: string) =>
  `Add an API key in Settings, or set ${keyEnv} (or switch this bot to another provider).`;

/** Finds a provider's model for a role: the model (or the provider's default), on the provider's server. */
export type PresetResolver = (
  model: string | undefined,
  opts: { baseUrl?: string; signal: AbortSignal },
) => Promise<PiTarget | string>;

/** Every Pi preset's resolver, by provider id, so a role can name another provider's model (#165). */
export type PresetDirectory = Map<ProviderId, PresetResolver>;

export function presetResolver(o: PiPresetOptions): PresetResolver {
  return async (requested, { baseUrl, signal }) => {
    const apiKey = o.apiKey();
    if (!o.local && !apiKey) return noKeyMessage(o.keyEnv);
    const connection: ModelConnection = {
      id: o.id,
      kind: o.kind,
      baseUrl: (baseUrl || o.baseUrl).replace(/\/+$/, ""),
      models: [],
    };
    let model = (requested || o.defaultModel)?.replace(/^models\//, "");
    if (!model) {
      if (!o.local) return "Choose a model for this bot.";
      // Asked every time, so installing or removing models takes effect without a restart.
      model = (await discoverModels(connection, apiKey, signal))[0]?.id;
      if (!model) return "The local model server has no models installed.";
    }
    return { connection, model, ...(apiKey ? { apiKey } : {}) };
  };
}

/**
 * The run's targets: the bot's own model (or the roles' first main model), then the other main models as
 * fallbacks, and the approval and computer-use models. A role naming a provider that isn't on Pi, or that can't
 * be used, is left out (logged), except the main model, whose reason fails the run.
 */
export async function roleTargets(
  own: PresetResolver,
  directory: PresetDirectory,
  req: RunRequest,
): Promise<PiTarget | string> {
  const byRef = async (ref: ModelRef): Promise<PiTarget | string> => {
    const resolve = directory.get(ref.provider);
    if (!resolve) return `${ref.provider} models can't be used in a model role.`;
    const t = await resolve(ref.model, { signal: req.signal });
    return typeof t === "string" ? t : { ...t, ...(ref.thinking ? { thinking: ref.thinking } : {}) };
  };
  const optional = async (ref: ModelRef | undefined): Promise<PiTarget | undefined> => {
    if (!ref) return undefined;
    const t = await byRef(ref);
    if (typeof t === "string") {
      console.warn(`model role ${ref.provider}/${ref.model} skipped: ${t}`);
      return undefined;
    }
    return t;
  };
  const roles = req.roles ?? {};
  const [first, ...rest] = roles.main ?? [];
  const main = first
    ? await byRef(first)
    : await own(req.model, { ...(req.baseUrl ? { baseUrl: req.baseUrl } : {}), signal: req.signal });
  if (typeof main === "string") return main;
  const fallbacks = (await Promise.all(rest.map(optional))).filter((t): t is PiTarget => t !== undefined);
  const approval = await optional(roles.approval);
  const computerUse = await optional(roles.computerUse?.[0]);
  return {
    ...main,
    ...(fallbacks.length ? { fallbacks } : {}),
    ...(approval ? { approval } : {}),
    ...(computerUse ? { computerUse } : {}),
  };
}

export function piPreset(o: PiPresetOptions, directory: PresetDirectory = new Map()): AgentProvider {
  const legacySessions = new SessionStore(o.dataDir);
  const own = presetResolver(o);
  const pi = new PiProvider({
    id: o.id,
    info: () => o.legacy.info(),
    sessions: new SessionStore<AgentMessage>(o.dataDir, "pi-sessions"),
    ...(o.tools ? { tools: o.tools } : {}),
    migrate: (sessionId) =>
      legacySessions.has(sessionId) ? fromChatMessages(legacySessions.load(sessionId)) : undefined,
    target: (req) => roleTargets(own, directory, req),
  });
  return {
    id: o.id,
    run: (req, cb) => pi.run(req, cb),
    info: () => o.legacy.info(),
    ...(o.legacy.listModels ? { listModels: o.legacy.listModels } : {}),
  };
}
