// LoopProvider: our own agent loop, so any chat model with function calling can act as an agent.
// The model streams text and asks for tools; the loop runs the tools (asking the user for anything that isn't
// read-only), feeds the results back, and repeats until the model answers without tools.
import { randomUUID } from "node:crypto";
import { platform } from "node:os";
import { redact, VAULT_USE_TOOL, withoutVault } from "../secrets.ts";
import { skillsBlock } from "../skills/store.ts";
import { browserToolsFor } from "../tools/browser.ts";
import {
  connectorTools,
  defaultTools,
  type RunShape,
  roomTools,
  type Tool,
  ToolInputError,
  vaultTools,
} from "../tools/index.ts";
import { type ApprovalPolicy, defaultPolicy } from "../tools/policy.ts";
import { screenToolsFor } from "../tools/screen.ts";
import type { ToolImage } from "../tools/types.ts";
import type {
  AgentProvider,
  CardRequest,
  ChoiceRequest,
  LocalAccess,
  LocalAction,
  ProviderId,
  ProviderInfo,
  RunCallbacks,
  RunOutcome,
  RunRequest,
} from "../types.ts";
import { type ChatMessage, INVALID_ARGUMENTS, type ModelAdapter, type ToolCall } from "./model.ts";
import type { SessionStore } from "./sessions.ts";

export const DEFAULT_MAX_STEPS = 25;
const STOPPED_BEFORE_RUNNING = "The run was stopped before this tool ran.";

export interface LoopProviderOptions {
  id: ProviderId;
  /** Read on every call, so it reflects keys saved while the gateway runs. */
  info?: () => ProviderInfo;
  adapter: ModelAdapter;
  sessions: SessionStore;
  tools?: Tool[];
  maxSteps?: number;
}

export class LoopProvider implements AgentProvider {
  readonly id: ProviderId;
  private readonly adapter: ModelAdapter;
  private readonly sessions: SessionStore;
  private readonly tools: Map<string, Tool>;
  private readonly maxSteps: number;
  private readonly providerInfo?: () => ProviderInfo;
  private turn = 0;

  constructor(opts: LoopProviderOptions) {
    this.id = opts.id;
    this.adapter = opts.adapter;
    this.sessions = opts.sessions;
    this.tools = new Map((opts.tools ?? defaultTools()).map((t) => [t.spec.name, t]));
    this.maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
    this.providerInfo = opts.info;
    const adapter = opts.adapter;
    if (adapter.listModels) {
      this.listModels = (signal, baseUrl) => adapter.listModels?.(signal, baseUrl) ?? Promise.resolve([]);
    }
  }

  listModels?: (signal: AbortSignal, baseUrl?: string) => Promise<string[]>;

  info(): ProviderInfo {
    return this.providerInfo?.() ?? { label: this.id, local: false, configured: true };
  }

  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    let sessionId: string;
    let messages: ChatMessage[];
    try {
      if (req.sessionId && req.resumeAt !== undefined) {
        // From a checkpoint (a message count): a new session with that much of the old one, which stays as it was.
        const from = this.sessions.load(req.sessionId);
        const at = Number(req.resumeAt);
        if (!Number.isInteger(at) || at < 0 || at > from.length) {
          return {
            status: "failed",
            error: "Couldn't go back to that point in the conversation. Send again to start over.",
          };
        }
        sessionId = this.sessions.newId();
        messages = from.slice(0, at);
      } else {
        sessionId = req.sessionId ?? this.sessions.newId();
        messages = this.sessions.load(sessionId);
      }
    } catch (err) {
      return { status: "failed", error: `Couldn't load the conversation: ${message(err)}` };
    }
    cb.emit({ type: "session", sessionId });

    const turn = ++this.turn;
    messages.push({ role: "user", text: req.prompt });
    // Tool call ids must be unique across the whole session, not just one step: APIs match results by id.
    const usedIds = new Set(messages.flatMap((m) => (m.role === "assistant" ? m.toolCalls.map((c) => c.id) : [])));
    // Every save is a checkpoint: the saved history only grows, so its length names this point in it.
    const save = () => {
      const saved = closeUnansweredCalls(messages);
      this.sessions.save(sessionId, saved);
      cb.emit({ type: "checkpoint", at: String(saved.length) });
    };
    const offered = offeredTools(this.tools.values(), req, cb);
    const shape = runShape(req);
    const system = systemPrompt(runInstructions(req), offered, shape);
    const specs = offered.map((t) => t.specFor?.(shape) ?? t.spec);
    // The model turn in progress, kept so an interrupt mid-stream still saves what the model said.
    let partial: { blockId: string; text: string; calls: ToolCall[]; meta?: Record<string, unknown> } | undefined;
    /** Ends the turn in progress: closes its streamed text and keeps it in the history. */
    const keepPartial = () => {
      if (partial?.text) cb.emit({ type: "text", blockId: partial.blockId, text: partial.text });
      if (partial && (partial.text || partial.calls.length)) {
        messages.push({
          role: "assistant",
          text: partial.text,
          toolCalls: partial.calls,
          ...(partial.meta ? { meta: partial.meta } : {}),
        });
      }
      partial = undefined;
    };

    try {
      for (let step = 0; step < this.maxSteps; step++) {
        if (req.signal.aborted) return interrupted(save, sessionId);

        // One model turn: stream text, collect tool calls.
        const blockId = `${turn}:${step}`;
        partial = { blockId, text: "", calls: [] };
        const current = partial;
        for await (const ev of this.adapter.stream(
          { model: req.model, baseUrl: req.baseUrl, system, messages, tools: specs },
          req.signal,
        )) {
          if (req.signal.aborted) break;
          if (ev.type === "text_delta" && ev.text) {
            current.text += ev.text;
            cb.emit({ type: "text_delta", blockId, text: ev.text });
          } else if (ev.type === "tool_call") {
            // Some models (often local ones) send blank or repeated call ids; the history needs unique ones.
            let id = ev.call.id;
            if (!id || usedIds.has(id)) id = `call-${randomUUID()}`;
            usedIds.add(id);
            current.calls.push({ ...ev.call, id });
          } else if (ev.type === "turn_meta") {
            current.meta = { ...current.meta, ...ev.meta };
          } else if (ev.type === "done" && ev.usage) {
            cb.emit({ type: "usage", inputTokens: ev.usage.inputTokens, outputTokens: ev.usage.outputTokens });
          }
        }
        keepPartial();
        if (req.signal.aborted) return interrupted(save, sessionId);
        const calls = current.calls;
        if (!calls.length) {
          save();
          return { status: "finished", sessionId };
        }

        // Run each tool call in order and give the results back to the model.
        for (const call of calls) {
          if (req.signal.aborted) return interrupted(save, sessionId);
          // This loop's model APIs take text results only, and images aren't kept in sessions.
          const { image: _image, ...message } = await runToolCall(call, offered, req, cb);
          messages.push(message);
        }
        save();
      }
      save();
      return { status: "failed", sessionId, error: `Stopped after ${this.maxSteps} steps without finishing.` };
    } catch (err) {
      keepPartial();
      if (req.signal.aborted) return interrupted(save, sessionId);
      try {
        save();
      } catch (saveErr) {
        console.error("failed to save the conversation after an error", saveErr);
      }
      return { status: "failed", sessionId, error: message(err) };
    }
  }
}

/**
 * The tools a run offers: some depend on the user's app (show_card needs card kinds), and the bot's connected
 * apps (#34) and the user's vault (#35) add theirs.
 */
export function offeredTools(own: Iterable<Tool>, req: RunRequest, cb: RunCallbacks): Tool[] {
  const shape = runShape(req);
  const all = [
    ...[...own].filter((t) => t.available?.(shape) ?? true),
    ...(req.connectors ? connectorTools(req.connectors, cb.requestApproval) : []),
    ...(req.vault ? vaultTools(req.vault, cb.requestApproval) : []),
    ...(req.room ? roomTools(req.room) : []),
    // The bot's own desktop and browser, when its computer has them (#167, #169).
    ...(req.computer?.screen ? screenToolsFor(req.computer.screen) : []),
    ...(req.computer?.browser ? browserToolsFor(req.computer.browser) : []),
  ];
  // A helper (#260) gets only the tools it was given.
  const allowed = req.allowedTools;
  return allowed ? all.filter((t) => allowed.includes(t.spec.name)) : all;
}

/** A tool's result for the loop; `image` is for models that read images and is never saved in a session. */
export type ToolResultMessage = Extract<ChatMessage, { role: "tool" }> & { image?: ToolImage };

/**
 * Runs one tool call for a run: emits its status, passes the approval policy (#164), and returns the
 * result cleared of the bot's secrets. Shared by every agent loop (ours and Pi's).
 */
export async function runToolCall(
  call: ToolCall,
  offered: Tool[],
  req: RunRequest,
  cb: RunCallbacks,
  policy: ApprovalPolicy = defaultPolicy(),
): Promise<ToolResultMessage> {
  const tool = offered.find((t) => t.spec.name === call.name);
  // Every result is cleared of the bot's secrets before the model or the transcript sees it (#20). The vault's own
  // answer holds no vault value, and cutting a 3-digit code out of its numbers would give the code away (#35).
  const secrets = () => (call.name === VAULT_USE_TOOL ? withoutVault(req.secrets?.() ?? {}) : (req.secrets?.() ?? {}));
  const result = (output: string, isError: boolean): ToolResultMessage => ({
    role: "tool",
    toolCallId: call.id,
    name: call.name,
    output: redact(output, secrets()),
    isError,
  });
  const summary = tool ? safeSummary(tool, call.input, req.workspaceDir) : `Using ${call.name}`;
  cb.emit({ type: "tool_start", toolUseId: call.id, tool: call.name, summary });

  if (!tool) {
    cb.emit({ type: "tool_end", toolUseId: call.id, ok: false });
    return result(
      `There is no tool named ${call.name}. Available tools: ${offered.map((t) => t.spec.name).join(", ")}.`,
      true,
    );
  }

  const invalid = call.input[INVALID_ARGUMENTS];
  if (typeof invalid === "string") {
    cb.emit({ type: "tool_end", toolUseId: call.id, ok: false });
    return result(`Invalid input: ${invalid}`, true);
  }

  const decision = await policy.decide(tool, { tool: call.name, summary, input: call.input }, req, cb);
  if (req.signal.aborted) {
    cb.emit({ type: "tool_end", toolUseId: call.id, ok: false });
    return result(STOPPED_BEFORE_RUNNING, true);
  }
  if (!decision.allow) {
    cb.emit({ type: "tool_end", toolUseId: call.id, ok: false });
    return result(`The user denied this: ${decision.reason}`, true);
  }

  try {
    const ask = cb.requestChoice;
    const card = cb.requestCard;
    const r = await tool.run(call.input, {
      workspaceDir: req.workspaceDir,
      ...(req.sandbox ? { sandbox: req.sandbox } : {}),
      ...(req.remote ? { remote: req.remote } : {}),
      signal: req.signal,
      ...(ask ? { ask: (q: ChoiceRequest) => ask(q, req.signal) } : {}),
      cardKinds: req.cardKinds ?? [],
      ...(card ? { card: (c: CardRequest) => card(c, req.signal) } : {}),
      ...(req.secrets ? { secrets: req.secrets } : {}),
      ...(req.local ? { local: bindLocal(req.local, req.signal, cb.requestApproval) } : {}),
      ...(req.peers ? { peers: req.peers } : {}),
      ...(req.tasks ? { tasks: req.tasks } : {}),
      ...(req.subagents ? { subagents: req.subagents } : {}),
      ...(req.routines ? { routines: { access: req.routines, requestApproval: cb.requestApproval } } : {}),
      ...(req.library ? { library: req.library } : {}),
      ...(req.memory ? { memory: req.memory } : {}),
      ...(req.skills ? { skills: req.skills } : {}),
    });
    cb.emit({ type: "tool_end", toolUseId: call.id, ok: r.ok });
    return { ...result(r.output, !r.ok), ...(r.image ? { image: r.image } : {}) };
  } catch (err) {
    cb.emit({ type: "tool_end", toolUseId: call.id, ok: false });
    const prefix = err instanceof ToolInputError ? "Invalid input" : "Error";
    return result(`${prefix}: ${message(err)}`, true);
  }
}

/** The run's access to the user's computer, bound to its stop signal and its approval cards. */
const bindLocal =
  (local: LocalAccess, signal: AbortSignal, requestApproval: RunCallbacks["requestApproval"]) =>
  (action: LocalAction) =>
    local.act(action, { signal, requestApproval });

/** What tools may depend on in this run. */
export const runShape = (req: RunRequest): RunShape => ({
  ...(req.cardKinds ? { cardKinds: req.cardKinds } : {}),
  inContainer: req.sandbox !== undefined || req.remote !== undefined,
  ...(req.local ? { local: req.local.machine } : {}),
  ...(req.peers ? { peers: true } : {}),
  ...(req.tasks ? { tasks: true } : {}),
  ...(req.subagents ? { subagents: true } : {}),
  ...(req.routines ? { routines: true } : {}),
  ...(req.library ? { library: true } : {}),
  ...(req.memory ? { memory: true } : {}),
  ...(req.skills ? { skills: true } : {}),
});

/** The run's instructions with its context blocks: what the bot remembers (#256) and the skills it can use (#257). */
export function runInstructions(req: RunRequest): string {
  const blocks = [req.instructions];
  try {
    blocks.push(req.memory?.context(req.prompt) ?? "");
  } catch (err) {
    console.warn("Couldn't read the bot's memory for this run", err instanceof Error ? err.message : err);
  }
  try {
    blocks.push(req.skills ? skillsBlock(req.skills.list()) : "");
  } catch (err) {
    console.warn("Couldn't list the skills for this run", err instanceof Error ? err.message : err);
  }
  return blocks.filter(Boolean).join("\n\n");
}

export function systemPrompt(instructions: string, tools: Tool[], shape: RunShape): string {
  const host = { win32: "Windows", darwin: "macOS", linux: "Linux" }[platform() as string] ?? platform();
  // In its container a bot's computer is Linux, with its workspace as its home.
  const os = shape.inContainer ? "Linux" : host;
  return [
    instructions,
    "",
    "You can use tools to work in your workspace. File paths are relative to it.",
    `The computer runs ${os}.`,
    ...tools.flatMap((t) => {
      const note = t.noteFor?.(shape) ?? t.promptNote;
      return note ? [note] : [];
    }),
    "Some tools need the user's approval. If the user denies one, don't retry it; explain or pick another way.",
    "When the task is done, reply with a short summary and no tool calls.",
  ].join("\n");
}

/** Gives every tool call without a result a "stopped" result, so the history stays valid for every model API. */
export function closeUnansweredCalls(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m) continue;
    out.push(m);
    if (m.role !== "assistant" || !m.toolCalls.length) continue;
    // A call counts as answered only by the results right after its own message; add the missing ones after them.
    const answered = new Set<string>();
    while (messages[i + 1]?.role === "tool") {
      const next = messages[++i];
      if (next?.role !== "tool") break;
      answered.add(next.toolCallId);
      out.push(next);
    }
    for (const call of m.toolCalls) {
      if (!answered.has(call.id)) {
        out.push({ role: "tool", toolCallId: call.id, name: call.name, output: STOPPED_BEFORE_RUNNING, isError: true });
      }
    }
  }
  return out;
}

function interrupted(save: () => void, sessionId: string): RunOutcome {
  try {
    save();
  } catch (err) {
    console.error("failed to save the conversation after an interrupt", err);
  }
  return { status: "interrupted", sessionId };
}

function safeSummary(tool: Tool, input: Record<string, unknown>, workspaceDir: string): string {
  try {
    return tool.summarize(input, workspaceDir);
  } catch (err) {
    console.warn(`${tool.spec.name}: couldn't summarize the call`, err);
    return `Using ${tool.spec.name}`;
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
