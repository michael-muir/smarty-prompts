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
import type { AgentProvider, ConnectionKind, ModelConnection, ProviderId } from "../types.ts";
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

export function piPreset(o: PiPresetOptions): AgentProvider {
  const legacySessions = new SessionStore(o.dataDir);
  const pi = new PiProvider({
    id: o.id,
    info: () => o.legacy.info(),
    sessions: new SessionStore<AgentMessage>(o.dataDir, "pi-sessions"),
    ...(o.tools ? { tools: o.tools } : {}),
    migrate: (sessionId) =>
      legacySessions.has(sessionId) ? fromChatMessages(legacySessions.load(sessionId)) : undefined,
    target: async (req): Promise<PiTarget | string> => {
      const apiKey = o.apiKey();
      if (!o.local && !apiKey) return noKeyMessage(o.keyEnv);
      const connection: ModelConnection = {
        id: o.id,
        kind: o.kind,
        baseUrl: (req.baseUrl || o.baseUrl).replace(/\/+$/, ""),
        models: [],
      };
      let model = (req.model || o.defaultModel)?.replace(/^models\//, "");
      if (!model) {
        if (!o.local) return "Choose a model for this bot.";
        // Asked every time, so installing or removing models takes effect without a restart.
        model = (await discoverModels(connection, apiKey, req.signal))[0]?.id;
        if (!model) return "The local model server has no models installed.";
      }
      return { connection, model, ...(apiKey ? { apiKey } : {}) };
    },
  });
  return {
    id: o.id,
    run: (req, cb) => pi.run(req, cb),
    info: () => o.legacy.info(),
    ...(o.legacy.listModels ? { listModels: o.legacy.listModels } : {}),
  };
}
