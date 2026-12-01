// Pi provider (#163): runs API-backed models on Pi's agent loop and translates its events into ProviderEvents.
// Tools, approvals and secret redaction are the gateway's own (shared with the built-in loop), so a bot behaves the
// same whichever loop runs it.
import { type AgentEvent, type AgentMessage, type AgentTool, runAgentLoop } from "@mariozechner/pi-agent-core";
import { type Message, Type, type UserMessage } from "@mariozechner/pi-ai";
import { toPiModel } from "../agent/connections.ts";
import { DEFAULT_MAX_STEPS, offeredTools, runShape, runToolCall, systemPrompt } from "../agent/loop.ts";
import type { SessionStore } from "../agent/sessions.ts";
import { defaultTools, type Tool } from "../tools/index.ts";
import type {
  AgentProvider,
  ModelConnection,
  ProviderId,
  ProviderInfo,
  RunCallbacks,
  RunOutcome,
  RunRequest,
} from "../types.ts";

/** What one run talks to. The key is read from the keychain by the caller and never logged or stored. */
export interface PiTarget {
  connection: ModelConnection;
  model: string;
  apiKey?: string;
}

export interface PiProviderOptions {
  /** The id the provider is registered under (Pi can stand in for an existing API provider). */
  id: ProviderId;
  info?: () => ProviderInfo;
  sessions: SessionStore<AgentMessage>;
  /** Picks the connection, model and key for a run, or says in a short sentence why it can't. */
  target: (req: RunRequest) => PiTarget | string | Promise<PiTarget | string>;
  /** A session this store doesn't have yet, from an older store (the built-in loop's), or undefined. */
  migrate?: (sessionId: string) => AgentMessage[] | undefined;
  tools?: Tool[];
  maxSteps?: number;
  /** Client-side retries of a failed model call; the SDK default when absent. */
  maxRetries?: number;
}

const isUser = (m: AgentMessage): m is UserMessage => "role" in m && m.role === "user";

export class PiProvider implements AgentProvider {
  readonly id: ProviderId;
  private readonly opts: PiProviderOptions;
  private readonly tools: Tool[];
  private turn = 0;

  constructor(opts: PiProviderOptions) {
    this.id = opts.id;
    this.opts = opts;
    this.tools = opts.tools ?? defaultTools();
  }

  /** A session's messages; one only the older store has is converted once and saved here. */
  private load(sessionId: string): AgentMessage[] {
    const sessions = this.opts.sessions;
    if (sessions.has(sessionId) || !this.opts.migrate) return sessions.load(sessionId);
    const migrated = this.opts.migrate(sessionId);
    if (!migrated) return [];
    sessions.save(sessionId, migrated);
    return migrated;
  }

  info(): ProviderInfo {
    return this.opts.info?.() ?? { label: this.id, local: false, configured: true };
  }

  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    const sessions = this.opts.sessions;
    let sessionId: string;
    let history: AgentMessage[];
    try {
      if (req.sessionId && req.resumeAt !== undefined) {
        // From a checkpoint (a message count): a new session with that much of the old one.
        const from = this.load(req.sessionId);
        const at = Number(req.resumeAt);
        if (!Number.isInteger(at) || at < 0 || at > from.length) {
          return {
            status: "failed",
            error: "Couldn't go back to that point in the conversation. Send again to start over.",
          };
        }
        sessionId = sessions.newId();
        history = from.slice(0, at);
      } else {
        sessionId = req.sessionId ?? sessions.newId();
        history = this.load(sessionId);
      }
    } catch (err) {
      return { status: "failed", error: `Couldn't load the conversation: ${message(err)}` };
    }
    cb.emit({ type: "session", sessionId });

    let target: PiTarget | string;
    try {
      target = await this.opts.target(req);
    } catch (err) {
      return { status: "failed", sessionId, error: message(err) };
    }
    if (typeof target === "string") return { status: "failed", sessionId, error: target };
    // A local server needs no key, but Pi's clients want one; a hosted API without one fails here, clearly.
    // Pi never falls back to keys in the environment: the key is always passed.
    const apiKey = target.apiKey || (target.connection.kind === "openai-compatible" ? "none" : undefined);
    if (!apiKey) {
      return {
        status: "failed",
        sessionId,
        error: `Add a key for the connection "${target.connection.id}" in Settings.`,
      };
    }
    let model: ReturnType<typeof toPiModel>;
    try {
      model = toPiModel(target.connection, target.model);
    } catch (err) {
      return { status: "failed", sessionId, error: message(err) };
    }

    const turn = ++this.turn;
    const offered = offeredTools(this.tools, req, cb);
    const shape = runShape(req);
    const tools: AgentTool[] = offered.map((tool) => {
      const spec = tool.specFor?.(shape) ?? tool.spec;
      return {
        name: spec.name,
        label: spec.name,
        description: spec.description,
        parameters: Type.Unsafe(spec.inputSchema),
        execute: async (toolCallId, params) => {
          const input = typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
          const result = await runToolCall({ id: toolCallId, name: spec.name, input }, offered, req, cb);
          // Pi reports a thrown error to the model as a failed tool result.
          if (result.isError) throw new Error(result.output);
          return { content: [{ type: "text", text: result.output }], details: undefined };
        },
      };
    });

    const prompt: UserMessage = { role: "user", content: req.prompt, timestamp: Date.now() };
    const maxSteps = this.opts.maxSteps ?? DEFAULT_MAX_STEPS;
    let steps = 0;
    let error: string | undefined;
    // Text blocks of the model turn in progress, by content index: each must end with its full text.
    let open = new Map<number, { blockId: string; text: string }>();
    const closeOpen = () => {
      for (const block of open.values())
        if (block.text) cb.emit({ type: "text", blockId: block.blockId, text: block.text });
      open = new Map();
    };
    const onEvent = (ev: AgentEvent) => {
      if (req.signal.aborted) return;
      if (ev.type === "message_update") {
        const a = ev.assistantMessageEvent;
        if (a.type === "text_delta" && a.delta) {
          let block = open.get(a.contentIndex);
          if (!block) {
            block = { blockId: `${turn}:${steps}:${a.contentIndex}`, text: "" };
            open.set(a.contentIndex, block);
          }
          block.text += a.delta;
          cb.emit({ type: "text_delta", blockId: block.blockId, text: a.delta });
        } else if (a.type === "text_end") {
          const block = open.get(a.contentIndex);
          if (block && a.content) cb.emit({ type: "text", blockId: block.blockId, text: a.content });
          open.delete(a.contentIndex);
        }
      } else if (ev.type === "message_end" && "role" in ev.message && ev.message.role === "assistant") {
        closeOpen();
        const m = ev.message;
        steps += 1;
        if (m.usage.input || m.usage.output) {
          cb.emit({
            type: "usage",
            inputTokens: m.usage.input,
            outputTokens: m.usage.output,
            ...(m.usage.cost.total > 0 ? { costUsd: m.usage.cost.total } : {}),
          });
        }
        if (m.stopReason === "error") error = m.errorMessage || "The model call failed.";
      }
    };

    let added: AgentMessage[] = [];
    try {
      added = await runAgentLoop(
        [prompt],
        { systemPrompt: systemPrompt(req.instructions, offered, shape), messages: history, tools },
        {
          model,
          convertToLlm: (messages) => messages.filter((m): m is Message => "role" in m),
          apiKey,
          getApiKey: () => apiKey,
          toolExecution: "sequential",
          ...(model.reasoning ? { reasoning: "medium" as const } : {}),
          ...(this.opts.maxRetries !== undefined ? { maxRetries: this.opts.maxRetries } : {}),
          shouldStopAfterTurn: () => steps >= maxSteps,
        },
        onEvent,
        req.signal,
      );
    } catch (err) {
      error = message(err);
    }
    closeOpen();

    // Pi returns the prompt and everything after it; a stopped or failed call is kept but skipped on the next send.
    const saved = [...history, ...(added.length ? added : [prompt])];
    try {
      sessions.save(sessionId, saved);
      cb.emit({ type: "checkpoint", at: String(saved.length) });
    } catch (err) {
      console.error("failed to save the Pi conversation", err);
    }
    if (req.signal.aborted) return { status: "interrupted", sessionId };
    if (error) return { status: "failed", sessionId, error };
    const last = added.at(-1);
    if (steps >= maxSteps && last && !isUser(last) && "role" in last && last.role === "toolResult") {
      return { status: "failed", sessionId, error: `Stopped after ${maxSteps} steps without finishing.` };
    }
    return { status: "finished", sessionId };
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
