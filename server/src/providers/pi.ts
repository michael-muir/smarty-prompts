// Pi provider (#163): runs API-backed models on Pi's agent loop and translates its events into ProviderEvents.
// Tools, approvals and secret redaction are the gateway's own (shared with the built-in loop), so a bot behaves the
// same whichever loop runs it.
import { type AgentEvent, type AgentMessage, type AgentTool, runAgentLoop } from "@mariozechner/pi-agent-core";
import {
  type ImageContent,
  type Message,
  type TextContent,
  type ThinkingLevel,
  Type,
  type UserMessage,
} from "@mariozechner/pi-ai";
import { parseConnection, toPiModel } from "../agent/connections.ts";
import {
  DEFAULT_MAX_STEPS,
  offeredTools,
  runInstructions,
  runShape,
  runToolCall,
  systemPrompt,
} from "../agent/loop.ts";
import { fallbackStream, modelJudge, type ReadyModel } from "../agent/roles.ts";
import type { SessionStore } from "../agent/sessions.ts";
import { defaultTools, type Tool } from "../tools/index.ts";
import { type ApprovalPolicy, defaultPolicy } from "../tools/policy.ts";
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
  thinking?: "off" | "low" | "medium" | "high";
  /** Tried in order when the model fails with a retryable error before answering (#165). */
  fallbacks?: PiTarget[];
  /** Decides approvals when the run's approvals are automatic (#165). */
  approval?: PiTarget;
  /** Does the screen work for a main model that can't read images (#165). */
  computerUse?: PiTarget;
}

export const ENTER_COMPUTER_MODE = "enter_computer_mode";

/** A target's model and key, or why it can't be called. */
export function readyModel(target: PiTarget): ReadyModel | string {
  // A local server needs no key, but Pi's clients want one; a hosted API without one fails here, clearly.
  // Pi never falls back to keys in the environment: the key is always passed.
  const apiKey = target.apiKey || (target.connection.kind === "openai-compatible" ? "none" : undefined);
  if (!apiKey) return `Add a key for the connection "${target.connection.id}" in Settings.`;
  try {
    return { model: toPiModel(target.connection, target.model), apiKey, label: target.model };
  } catch (err) {
    return message(err);
  }
}

const reasoningOf = (target: PiTarget, ready: ReadyModel): { reasoning?: ThinkingLevel } => {
  const level = target.thinking ?? (ready.model.reasoning ? "medium" : "off");
  return level === "off" ? {} : { reasoning: level };
};

/** Fallbacks that can be called; one that can't is skipped (logged), so it never blocks the main model. */
function usable(targets: PiTarget[]): ReadyModel[] {
  return targets.flatMap((t) => {
    const r = readyModel(t);
    if (typeof r === "string") {
      console.warn(`fallback model ${t.model} skipped: ${r}`);
      return [];
    }
    return [r];
  });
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

    // A run the app cut off while it waited on the user (FR-AG-6): the resume runs on the models that run pinned,
    // and the call it waited on is answered under its own id, so nothing that already ran is repeated.
    try {
      const pause = req.resuming ? readPause(sessions.loadNote(sessionId, PAUSE_NOTE)) : undefined;
      if (pause) {
        target = repin(target, pause);
        history = answerPaused(history, pause.callId);
      }
      sessions.deleteNote(sessionId, PAUSE_NOTE);
    } catch (err) {
      console.error("couldn't read the paused run's note; resuming on the current models", err);
    }
    const pinned: PauseNote["models"] = {
      main: pinOf(target),
      fallbacks: (target.fallbacks ?? []).map(pinOf),
      ...(target.approval ? { approval: pinOf(target.approval) } : {}),
      ...(target.computerUse ? { computerUse: pinOf(target.computerUse) } : {}),
    };
    const main = readyModel(target);
    if (typeof main === "string") return { status: "failed", sessionId, error: main };
    const model = main.model;
    const apiKey = main.apiKey;
    const models = [main, ...usable(target.fallbacks ?? [])];
    const streamFn = fallbackStream(models, (from, to) =>
      cb.emit({ type: "notice", text: `${from.label} couldn't answer, so ${to.label} took over.` }),
    );

    // The approval model decides when the bot's approvals are automatic; it never sees secret values.
    const judgeModel = req.approvals === "automatic" && target.approval ? readyModel(target.approval) : undefined;
    if (typeof judgeModel === "string") console.warn(`approval model unavailable, asking the user: ${judgeModel}`);
    const policy: ApprovalPolicy = defaultPolicy(
      judgeModel && typeof judgeModel !== "string" ? modelJudge(judgeModel, () => req.secrets?.() ?? {}) : undefined,
    );

    // Before any wait on the user, the conversation so far and the pinned models are saved (FR-AG-6).
    const progress: AgentMessage[] = [];
    let waitingCall: string | undefined;
    const beforeWait = () => {
      if (!waitingCall) return;
      try {
        const saved = [...history, ...progress];
        sessions.save(sessionId, saved);
        sessions.saveNote(sessionId, PAUSE_NOTE, { callId: waitingCall, models: pinned } satisfies PauseNote);
        cb.emit({ type: "checkpoint", at: String(saved.length) });
      } catch (err) {
        console.error("couldn't save the conversation before waiting on the user", err);
      }
    };
    const afterWait = () => {
      // Stopped while waiting (the app quitting cuts runs off this way too): the note stays for a resume.
      if (req.signal.aborted) return;
      try {
        sessions.deleteNote(sessionId, PAUSE_NOTE);
      } catch (err) {
        console.error("couldn't clear the pause note", err);
      }
    };
    const waiting = async <T>(wait: () => Promise<T>): Promise<T> => {
      beforeWait();
      try {
        return await wait();
      } finally {
        afterWait();
      }
    };
    const choice = cb.requestChoice;
    const card = cb.requestCard;
    const callbacks: RunCallbacks = {
      emit: (e) => cb.emit(e),
      requestApproval: (r, s) => waiting(() => cb.requestApproval(r, s)),
      ...(choice ? { requestChoice: (q, s) => waiting(() => choice.call(cb, q, s)) } : {}),
      ...(card ? { requestCard: (c, s) => waiting(() => card.call(cb, c, s)) } : {}),
    };

    const turn = ++this.turn;
    const shape = runShape(req);
    const all = offeredTools(this.tools, req, callbacks);
    const wrap = (list: Tool[], top: boolean, images: boolean): AgentTool[] =>
      list.map((tool) => {
        const spec = tool.specFor?.(shape) ?? tool.spec;
        return {
          name: spec.name,
          label: spec.name,
          description: spec.description,
          parameters: Type.Unsafe(spec.inputSchema),
          execute: async (toolCallId, params, signal) => {
            const input = typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
            // A wait inside the computer-use helper pauses the main run on its hand-off call.
            if (top) waitingCall = toolCallId;
            const result = await runToolCall(
              { id: toolCallId, name: spec.name, input },
              list,
              signal && signal !== req.signal ? { ...req, signal } : req,
              callbacks,
              policy,
            ).finally(() => {
              if (top) waitingCall = undefined;
            });
            // Pi reports a thrown error to the model as a failed tool result.
            if (result.isError) throw new Error(result.output);
            const content: (TextContent | ImageContent)[] = [{ type: "text", text: result.output }];
            // A screenshot goes to the model as an image when it can read one (#167).
            if (images && result.image) {
              content.push({
                type: "image",
                data: Buffer.from(result.image.data).toString("base64"),
                mimeType: result.image.mimeType,
              });
            }
            return { content, details: undefined };
          },
        };
      });

    // A main model that can't read images hands screen work to the computer-use model (FR-AG-5).
    const screen = all.filter((t) => t.screen);
    const computer = target.computerUse && !model.input.includes("image") ? readyModel(target.computerUse) : undefined;
    let offered = all;
    if (screen.length && computer && typeof computer !== "string" && target.computerUse) {
      const helper = target.computerUse;
      offered = [
        ...all.filter((t) => !t.screen),
        computerModeTool(async (goal, signal) => {
          const done = await runAgentLoop(
            [{ role: "user", content: goal, timestamp: Date.now() }],
            {
              systemPrompt: [
                "You operate the user's computer for another assistant. Do the goal with the screen tools,",
                "then reply with a short summary of what you did and what you saw.",
              ].join(" "),
              messages: [],
              tools: wrap(screen, false, computer.model.input.includes("image")),
            },
            {
              model: computer.model,
              convertToLlm: (messages) => messages.filter((m): m is Message => "role" in m),
              apiKey: computer.apiKey,
              getApiKey: () => computer.apiKey,
              toolExecution: "sequential",
              ...reasoningOf(helper, computer),
              shouldStopAfterTurn: (ctx) => ctx.newMessages.length > (this.opts.maxSteps ?? DEFAULT_MAX_STEPS) * 2,
            },
            () => {},
            signal,
          );
          const last = done.findLast((m) => "role" in m && m.role === "assistant");
          if (!last || !("role" in last) || last.role !== "assistant") return "The computer-use model didn't answer.";
          if (last.stopReason === "error") throw new Error(last.errorMessage || "The computer-use model failed.");
          return last.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("") || "Done.";
        }),
      ];
    } else if (typeof computer === "string") {
      console.warn(`computer-use model unavailable: ${computer}`);
    }
    const tools = wrap(offered, true, model.input.includes("image"));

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
      if (ev.type === "message_end") progress.push(ev.message);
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
        { systemPrompt: systemPrompt(runInstructions(req), offered, shape), messages: history, tools },
        {
          model,
          convertToLlm: (messages) => messages.filter((m): m is Message => "role" in m),
          apiKey,
          getApiKey: () => apiKey,
          toolExecution: "sequential",
          ...reasoningOf(target, main),
          ...(this.opts.maxRetries !== undefined ? { maxRetries: this.opts.maxRetries } : {}),
          shouldStopAfterTurn: () => steps >= maxSteps,
        },
        onEvent,
        req.signal,
        streamFn,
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

/** The hand-off tool (FR-AG-5): runs the goal on the computer-use model and returns its summary. */
function computerModeTool(run: (goal: string, signal: AbortSignal) => Promise<string>): Tool {
  return {
    spec: {
      name: ENTER_COMPUTER_MODE,
      description:
        "Hand a task on the user's screen to a helper that can see it. Describe the goal; you get back a summary.",
      inputSchema: { type: "object", properties: { goal: { type: "string" } }, required: ["goal"] },
    },
    // Each screen action inside still meets the approval policy.
    approval: "none",
    summarize: (input) => `Using the computer: ${typeof input.goal === "string" ? input.goal.slice(0, 60) : ""}`,
    async run(input, ctx) {
      const goal = typeof input.goal === "string" ? input.goal.trim() : "";
      if (!goal) return { ok: false, output: '"goal" must be a non-empty string.' };
      return { ok: true, output: await run(goal, ctx.signal) };
    },
  };
}

const PAUSE_NOTE = "pause";

interface PinnedModel {
  connection: ModelConnection;
  model: string;
  thinking?: PiTarget["thinking"];
}

/** What a run waiting on the user pinned (FR-AG-6). Never a key: keys are read again on resume. */
interface PauseNote {
  callId: string;
  models: { main: PinnedModel; fallbacks: PinnedModel[]; approval?: PinnedModel; computerUse?: PinnedModel };
}

const pinOf = (t: PiTarget): PinnedModel => ({
  connection: t.connection,
  model: t.model,
  ...(t.thinking ? { thinking: t.thinking } : {}),
});

function readPinned(v: unknown): PinnedModel | undefined {
  if (typeof v !== "object" || v === null || !("connection" in v) || !("model" in v)) return undefined;
  const connection = parseConnection(v.connection);
  if (typeof connection === "string" || typeof v.model !== "string") return undefined;
  const thinking = "thinking" in v ? THINKING.find((t) => t === v.thinking) : undefined;
  return { connection, model: v.model, ...(thinking ? { thinking } : {}) };
}

const THINKING = ["off", "low", "medium", "high"] as const;

/** Reads a pause note, or undefined when there is none or it can't be trusted. */
export function readPause(v: unknown): PauseNote | undefined {
  if (typeof v !== "object" || v === null || !("callId" in v) || !("models" in v)) return undefined;
  const models = v.models;
  if (typeof v.callId !== "string" || typeof models !== "object" || models === null) return undefined;
  const main = "main" in models ? readPinned(models.main) : undefined;
  if (!main) return undefined;
  const list = "fallbacks" in models && Array.isArray(models.fallbacks) ? models.fallbacks : [];
  const fallbacks = list.flatMap((f) => readPinned(f) ?? []);
  const approval = "approval" in models ? readPinned(models.approval) : undefined;
  const computerUse = "computerUse" in models ? readPinned(models.computerUse) : undefined;
  return {
    callId: v.callId,
    models: { main, fallbacks, ...(approval ? { approval } : {}), ...(computerUse ? { computerUse } : {}) },
  };
}

/** The pinned models with today's keys, found by connection; a model whose connection is gone keeps none. */
function repin(fresh: PiTarget, pause: PauseNote): PiTarget {
  const keys = new Map<string, string>();
  for (const t of [fresh, ...(fresh.fallbacks ?? []), fresh.approval, fresh.computerUse]) {
    if (t?.apiKey && !keys.has(t.connection.id)) keys.set(t.connection.id, t.apiKey);
  }
  const back = (p: PinnedModel): PiTarget => {
    const apiKey = keys.get(p.connection.id);
    return { ...p, ...(apiKey ? { apiKey } : {}) };
  };
  const m = pause.models;
  return {
    ...back(m.main),
    fallbacks: m.fallbacks.map(back),
    ...(m.approval ? { approval: back(m.approval) } : {}),
    ...(m.computerUse ? { computerUse: back(m.computerUse) } : {}),
  };
}

export const PAUSED_RESULT =
  "The app stopped while this was waiting for the user, so it didn't run. Ask again if it's still needed.";
export const NOT_RUN_RESULT = "Not run: the app stopped before this step.";

/** Answers the last model turn's unanswered calls, the waiting one under its own id (FR-AG-6). */
export function answerPaused(history: AgentMessage[], callId: string): AgentMessage[] {
  let at = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m && "role" in m && m.role === "assistant") {
      at = i;
      break;
    }
  }
  const turn = history[at];
  if (!turn || !("role" in turn) || turn.role !== "assistant") return history;
  const answered = new Set(
    history.slice(at + 1).flatMap((m) => ("role" in m && m.role === "toolResult" ? [m.toolCallId] : [])),
  );
  const added: AgentMessage[] = turn.content.flatMap((c) =>
    c.type === "toolCall" && !answered.has(c.id)
      ? [
          {
            role: "toolResult" as const,
            toolCallId: c.id,
            toolName: c.name,
            content: [{ type: "text" as const, text: c.id === callId ? PAUSED_RESULT : NOT_RUN_RESULT }],
            isError: true,
            timestamp: Date.now(),
          },
        ]
      : [],
  );
  return [...history, ...added];
}
