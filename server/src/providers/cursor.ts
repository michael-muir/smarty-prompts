// Cursor provider (#26): drives the user's own signed-in Cursor CLI through `cursor-agent acp` (Agent Client
// Protocol, JSON-RPC over stdio). The owner chose ACP over print mode so Cursor's tool calls get approval cards.
//
// Mapping to the gateway contract:
//   session/new | session/load                         -> session (the session id); load's replay is ignored
//   session/update agent_message_chunk                 -> text_delta, then text when a tool call or the turn ends it
//   session/update tool_call, tool_call_update         -> tool_start, tool_end
//   session/request_permission (with allow-once)       -> approval cards; Cursor's questions are skipped
//   mcpServers: our "smartyprompts" server (#114)       -> the tools for the user's computer, through LocalGate; its
//                                                          calls skip Cursor's card (the gate asks instead)
//   session/prompt stopReason                          -> the outcome
//   each finished or stopped turn                      -> checkpoint: how many messages the turn log holds
// Cursor has no session/fork, so the provider keeps a text log of each session's turns. A fork (resumeAt) opens a new
// Cursor session whose first prompt carries the conversation up to that checkpoint; the original is left as it was.
// No usage: ACP reports none.
//
// Isolation: the CLI reads MCP servers, hooks, plugins and its approval settings from the home folder, so every run
// gets a home of its own (isolatedEnv). Hooks in the bot's own workspace stop the run (workspaceHooks).
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../agent/model.ts";
import { SessionStore } from "../agent/sessions.ts";
import { childEnv } from "../child-env.ts";
import { sandboxLines } from "../container/sandbox.ts";
import {
  CURSOR_KEEPS,
  hostSigninFile,
  keepOnly,
  oneAtATime,
  SIGNIN_MOUNT,
  signinIn,
  syncSigninOut,
} from "../container/signin.ts";
import { NotConfiguredError } from "../errors.ts";
import { type HostedTool, hostedToolNamed, inputSchema, offeredTools, type ToolAccess } from "../hosted-tools.ts";
import { containerRoute, httpRoute, type McpRoute } from "../local/mcp-route.ts";
import { LOCAL_SERVER } from "../local/tools.ts";
import type {
  AgentProvider,
  ApprovalDecision,
  ProviderInfo,
  RunCallbacks,
  RunOutcome,
  RunRequest,
  SandboxRef,
} from "../types.ts";
import { EXIT_GRACE_MS, exited, findExecutable, type Json, type LineConnection, Rpc, spawnLines } from "./stdio-rpc.ts";

/** Where and how a Cursor process starts: its home folder, and the model it's to use (none: Cursor's default). */
export interface CursorLaunch {
  home: string;
  model?: string;
  /** The bot's container (#102): Cursor runs there, its config and sign-in in the bot's sign-in folder. */
  sandbox?: SandboxRef;
}

export interface CursorOptions {
  /** Where the bots' Cursor homes go (one per bot) and the turn log: kept between runs, so sessions can be resumed. */
  homeDir: string;
  /**
   * Opens the connection for a run in `cwd`, giving up when `signal` fires. Defaults to spawning `cursor-agent acp` in
   * `launch.home` with `launch.model` chosen.
   */
  connect?: (cwd: string, signal: AbortSignal, launch: CursorLaunch) => Promise<LineConnection>;
  /** The executable: CURSOR_AGENT_PATH, or `cursor-agent` on the PATH. */
  command?: string;
  /** How long Stop waits for Cursor to end the turn before the process is killed. */
  stopGraceMs?: number;
  /** The user's sign-in file on this computer (default: where the CLI keeps it); tests point it elsewhere. */
  hostSignin?: string;
}

const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Our tool names for ACP's tool kinds, so approval cards and steps read like other providers'. */
const TOOL_NAMES: Record<string, string> = {
  execute: "Bash",
  edit: "Edit",
  delete: "Edit",
  move: "Edit",
  read: "Read",
  fetch: "WebFetch",
  search: "Grep",
};
const toolName = (kind: string): string => (Object.hasOwn(TOOL_NAMES, kind) ? TOOL_NAMES[kind] : kind) || "Tool";

type ToolResult = Promise<{ ok: boolean; text: string }>;

/**
 * Our tool calls that already ran when Cursor asked permission for them, waiting for the MCP call that collects the
 * result: the one with the same inputs, or else the oldest of that tool. Never run twice for inputs Cursor wrote
 * differently the second time ("30" for 30, a default filled in). A call Cursor never makes leaves its result unread.
 */
export class RanAhead {
  private readonly waiting: { name: string; key: string; result: ToolResult }[] = [];

  add(name: string, args: Record<string, unknown>, result: ToolResult): void {
    this.waiting.push({ name, key: RanAhead.key(name, args), result });
  }

  take(name: string, args: Record<string, unknown>): ToolResult | undefined {
    const key = RanAhead.key(name, args);
    let i = this.waiting.findIndex((w) => w.key === key);
    if (i < 0) i = this.waiting.findIndex((w) => w.name === name);
    if (i < 0) return undefined;
    return this.waiting.splice(i, 1)[0]?.result;
  }

  /** The same inputs in any order make the same key. */
  private static key(name: string, args: Record<string, unknown>): string {
    const sorted = Object.keys(args)
      .sort()
      .map((k) => [k, args[k]]);
    return JSON.stringify([name, sorted]);
  }
}

/**
 * A call of one of our tools for the user's computer, as Cursor describes it: its rawInput names the MCP server and
 * tool ({providerIdentifier, toolName, args}), and its permission title reads "smartyprompts-<tool>: <tool>".
 */
export function ourToolCall(
  input: Json | undefined,
  title = "",
): { def: HostedTool; args: Record<string, unknown> } | undefined {
  if (input && input.providerIdentifier === LOCAL_SERVER) {
    const def = hostedToolNamed(str(input.toolName));
    if (def) return { def, args: isRecord(input.args) ? input.args : {} };
  }
  const m = /^smartyprompts-(\w+): (\w+)$/.exec(title);
  const def = m && m[1] === m[2] ? hostedToolNamed(m[1] ?? "") : undefined;
  return def ? { def, args: {} } : undefined;
}

/**
 * The environment for a bot's Cursor: the user's env without keys, with a home of its own so their MCP servers,
 * hooks, plugins and approval settings don't load. Their sign-in still works: on Windows it's under APPDATA (kept),
 * on Linux under XDG_CONFIG_HOME (pointed at the real one), on macOS through a link (see prepareHome).
 */
export function isolatedEnv(
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  realHome: string = homedir(),
): NodeJS.ProcessEnv {
  const out = childEnv(env);
  out.HOME = homeDir;
  out.USERPROFILE = homeDir;
  out.CURSOR_CONFIG_DIR = join(homeDir, ".cursor");
  if (platform === "linux") out.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME || join(realHome, ".config");
  return out;
}

/**
 * Creates the bots' Cursor home. On macOS the sign-in lives in ~/.cursor/auth.json, so it's linked, never read.
 * Checked on every start: if Cursor replaced the link with a file (a refreshed sign-in written by rename), that file
 * is the newer sign-in, so it's moved back over the user's own, and the link made again.
 */
export function prepareHome(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  realHome: string = homedir(),
): void {
  const dotCursor = join(homeDir, ".cursor");
  mkdirSync(dotCursor, { recursive: true });
  if (platform !== "darwin") return;
  const real = join(realHome, ".cursor", "auth.json");
  const link = join(dotCursor, "auth.json");
  let stat: ReturnType<typeof lstatSync> | undefined;
  try {
    stat = lstatSync(link);
  } catch {
    stat = undefined;
  }
  if (stat && !stat.isSymbolicLink()) {
    try {
      renameSync(link, real);
    } catch (err) {
      // On another volume it can't be moved; it's dropped, and Cursor may ask the user to sign in again.
      console.warn(`cursor: couldn't move a refreshed sign-in back (${(err as Error).message})`);
      rmSync(link, { force: true });
    }
    stat = undefined;
  }
  if (!stat && existsSync(real)) symlinkSync(real, link);
}

/** Workspace files whose hooks Cursor runs without asking: its own, and Claude's (it reads those too). */
const HOOK_FILES = [
  [".cursor", "hooks.json"],
  [".claude", "settings.json"],
  [".claude", "settings.local.json"],
] as const;

/**
 * Sets the model Cursor starts with in `home` (its acp-config.json, which Cursor reads at start); none means Cursor's
 * default. Other settings Cursor keeps there are left as they are.
 */
export function chooseModel(home: string, model: string | undefined): void {
  chooseModelIn(join(home, ".cursor"), model);
}

/** chooseModel for a config folder given directly (CURSOR_CONFIG_DIR). */
export function chooseModelIn(configDir: string, model: string | undefined): void {
  const file = join(configDir, "acp-config.json");
  let config: Json = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (isRecord(parsed)) config = parsed;
  } catch {
    // None yet, or unreadable: start from nothing.
  }
  if (model) config.selectedModelVariantId = model;
  else delete config.selectedModelVariantId;
  mkdirSync(configDir, { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 2));
}

/** The first hook file in the bot's workspace, if any. A bot can write these in its own workspace. */
export function workspaceHooks(workspaceDir: string): string | undefined {
  for (const [dir, name] of HOOK_FILES) {
    const file = join(workspaceDir, dir, name);
    if (!existsSync(file)) continue;
    if (name === "hooks.json") return file;
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isRecord(parsed) || parsed.hooks === undefined) continue;
      if (isRecord(parsed.hooks) && Object.keys(parsed.hooks).length === 0) continue;
      return file;
    } catch {
      // Unreadable: it might hold hooks, so it counts as if it did.
      return file;
    }
  }
  return undefined;
}

const CANCELLED = { outcome: { outcome: "cancelled" } } as const;
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

export class CursorProvider implements AgentProvider {
  readonly id = "cursor" as const;
  private readonly homeDir: string;
  private readonly command: string;
  private readonly connectFn: (cwd: string, signal: AbortSignal, launch: CursorLaunch) => Promise<LineConnection>;
  private readonly stopGraceMs: number;
  private readonly hostSignin: string;
  private turnLog: SessionStore | undefined;

  constructor(opts: CursorOptions) {
    this.homeDir = opts.homeDir;
    this.command = opts.command ?? process.env.CURSOR_AGENT_PATH ?? "cursor-agent";
    this.connectFn =
      opts.connect ??
      ((cwd, _signal, launch) =>
        launch.sandbox ? this.spawnInSandbox(launch.sandbox, launch.model) : this.spawnIsolated(cwd, launch));
    this.stopGraceMs = opts.stopGraceMs ?? 2000;
    this.hostSignin = opts.hostSignin ?? hostSigninFile("cursor");
  }

  /** Each session's turns, as text, for forks. Under the bots' Cursor home; created on first use. */
  private turns(): SessionStore {
    this.turnLog ??= new SessionStore(this.homeDir);
    return this.turnLog;
  }

  /**
   * A bot's own Cursor home. Cursor keeps the chosen model per home, and choosing it inside a session
   * (session/set_model) stops Cursor saving that session's conversation (#96), so each bot's home holds its model.
   * A bot runs one reply at a time, so its setting can't change under a running reply.
   */
  homeFor(botId: string | undefined): string {
    if (botId === undefined) return join(this.homeDir, "models");
    const safe = /^[\w-]{1,100}$/.test(botId) ? botId : createHash("sha256").update(botId).digest("hex").slice(0, 32);
    return join(this.homeDir, "bots", safe);
  }

  info(): ProviderInfo {
    return { label: "Cursor", local: false, configured: findExecutable(this.command) !== undefined };
  }

  /** The models the signed-in Cursor offers, from a session opened in an empty folder. */
  async listModels(signal: AbortSignal): Promise<string[]> {
    const cwd = mkdtempSync(join(tmpdir(), "smarty-cursor-models-"));
    let conn: LineConnection | undefined;
    const abort = () => conn?.close(true);
    let exited: Promise<void> | undefined;
    signal.addEventListener("abort", abort, { once: true });
    try {
      try {
        conn = await this.connectFn(cwd, signal, { home: this.homeFor(undefined) });
        const opened = conn;
        exited = new Promise((resolve) => opened.onExit(() => resolve()));
      } catch (err) {
        if (signal.aborted) throw err;
        throw new NotConfiguredError(
          `Couldn't start Cursor: ${(err as Error).message}. Install it and run "cursor-agent login".`,
        );
      }
      signal.throwIfAborted();
      const rpc = new Rpc(conn, "Cursor");
      await initialize(rpc);
      const opened = await rpc.request("session/new", { cwd, mcpServers: [] });
      const models = isRecord(opened.models) && Array.isArray(opened.models.availableModels) ? opened.models : {};
      return (Array.isArray(models.availableModels) ? models.availableModels : [])
        .filter(isRecord)
        .map((m) => str(m.modelId))
        .filter(Boolean);
    } finally {
      signal.removeEventListener("abort", abort);
      conn?.close();
      // Cursor holds the folder until it exits (Windows), so it's removed after, without holding up the answer.
      void removeAfter(cwd, exited);
    }
  }

  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    // In containers, Cursor runs take turns: two refreshing the same rotating token at once could kill the login.
    if (req.sandbox) {
      return oneAtATime(
        "cursor",
        req.signal,
        () => this.runNow(req, cb),
        () => ({ status: "interrupted", sessionId: req.sessionId }),
      );
    }
    return this.runNow(req, cb);
  }

  private async runNow(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    if (req.signal.aborted) return { status: "interrupted", sessionId: req.sessionId };
    const hooks = workspaceHooks(req.workspaceDir);
    if (hooks) {
      return {
        status: "failed",
        sessionId: req.sessionId,
        error: `This bot's folder has hooks Cursor would run without asking (${hooks}). Remove them to use Cursor here.`,
      };
    }
    let conn: LineConnection;
    try {
      conn = await this.connectFn(req.workspaceDir, req.signal, {
        home: this.homeFor(req.botId),
        ...(req.model ? { model: req.model } : {}),
        ...(req.sandbox ? { sandbox: req.sandbox } : {}),
      });
    } catch (err) {
      if (req.signal.aborted) return { status: "interrupted", sessionId: req.sessionId };
      return { status: "failed", sessionId: req.sessionId, error: `Couldn't start Cursor: ${(err as Error).message}` };
    }
    if (req.signal.aborted) {
      conn.close();
      return { status: "interrupted", sessionId: req.sessionId };
    }

    const rpc = new Rpc(conn, "Cursor");
    let sessionId: string | undefined;
    let live = false; // false while session/load replays history
    let blockSeq = 0;
    let block: { id: string; text: string } | undefined;
    const replyParts: string[] = []; // this turn's text, for the turn log
    const openTools = new Set<string>();
    const endedTools = new Set<string>(); // a repeated final update doesn't make a second step
    const thinking = new Set<string>(); // "think" calls are Cursor's reasoning, not steps
    const calls = new Map<string, { kind: string; title: string; input?: Json }>(); // what each call's tool_call said
    let route: McpRoute | undefined; // the tools for the user's computer, for this run (#114)
    const ranAhead = new RanAhead(); // our tool calls already run at Cursor's permission request
    let finish: (outcome: RunOutcome) => void = () => {};
    const ended = new Promise<RunOutcome>((resolve) => {
      finish = resolve;
    });
    const sid = () => sessionId ?? req.sessionId;
    // Once run() has returned, the setup steps still settling (rejected as the process closes) report nothing.
    let over = false;
    const emit: RunCallbacks["emit"] = (event) => {
      if (!over) cb.emit(event);
    };

    /** Ends the text block being streamed, so it gets its final text. */
    const endBlock = () => {
      if (block) {
        emit({ type: "text", blockId: block.id, text: block.text });
        if (block.text.trim()) replyParts.push(block.text);
      }
      block = undefined;
    };
    const closeOpen = () => {
      endBlock();
      for (const id of openTools) emit({ type: "tool_end", toolUseId: id, ok: false });
      openTools.clear();
    };
    type Call = { kind: string; title: string; input?: Json };
    const toolStart = (id: string, call: Call) => {
      if (openTools.has(id) || endedTools.has(id)) return;
      endBlock();
      openTools.add(id);
      const ours = ourToolCall(call.input);
      emit(
        ours
          ? { type: "tool_start", toolUseId: id, tool: ours.def.name, summary: ours.def.summary(ours.args) }
          : {
              type: "tool_start",
              toolUseId: id,
              tool: toolName(call.kind),
              summary: call.title || toolName(call.kind),
            },
      );
    };
    const toolEnd = (id: string, call: Call, ok: boolean) => {
      if (endedTools.has(id)) return;
      toolStart(id, call);
      openTools.delete(id);
      endedTools.add(id);
      emit({ type: "tool_end", toolUseId: id, ok });
    };

    // The turn log, for forks. A fork starts from the log of the session it forks; a resume continues the session's.
    let history: ChatMessage[] = [];
    let prompting = false; // the prompt went to Cursor, so its session now holds this turn
    let logged = false;
    /** Logs this turn (once) and reports the checkpoint: how many messages the log holds. Not for a failed turn. */
    const logTurn = () => {
      if (over || logged || !prompting || !sessionId) return;
      logged = true;
      const log: ChatMessage[] = [
        ...history,
        { role: "user", text: req.prompt },
        { role: "assistant", text: replyParts.join("\n\n"), toolCalls: [] },
      ];
      try {
        this.turns().save(sessionId, log);
        emit({ type: "checkpoint", at: String(log.length) });
      } catch (err) {
        // Without the log the turn just leaves no checkpoint; the reply itself is fine.
        console.warn(`cursor: couldn't save the turn log (${(err as Error).message})`);
      }
    };

    rpc.handle(
      (method, params) => {
        if (method !== "session/update" || !live) return;
        if (str(params.sessionId) && str(params.sessionId) !== sessionId) return;
        const update = isRecord(params.update) ? params.update : {};
        const kind = str(update.sessionUpdate);
        if (kind === "agent_message_chunk") {
          const content = isRecord(update.content) ? update.content : {};
          const text = content.type === "text" ? str(content.text) : "";
          if (!text) return;
          if (!block) block = { id: `cursor-text-${++blockSeq}`, text: "" };
          block.text += text;
          emit({ type: "text_delta", blockId: block.id, text });
        } else if (kind === "tool_call" || kind === "tool_call_update") {
          const id = str(update.toolCallId);
          if (!id) return;
          // Updates carry only what changed, so the kind and title come from what the call said before.
          const known = calls.get(id);
          const call = {
            kind: str(update.kind) || known?.kind || "",
            title: str(update.title) || known?.title || "",
            input: isRecord(update.rawInput) && Object.keys(update.rawInput).length ? update.rawInput : known?.input,
          };
          calls.set(id, call);
          if (call.kind === "think") thinking.add(id);
          if (thinking.has(id)) return;
          const status = str(update.status);
          // An MCP call first says only "MCP: tool"; which tool it is comes in the next update.
          const unnamed = call.input === undefined && call.title.startsWith("MCP");
          if (status === "completed" || status === "failed") toolEnd(id, call, status === "completed");
          else if (!unnamed && (kind === "tool_call" || known)) toolStart(id, call);
        }
      },
      async (method, params) => {
        if (method !== "session/request_permission") throw new Error(`${method} isn't supported here.`);
        const options = Array.isArray(params.options) ? params.options.filter(isRecord) : [];
        const reject =
          options.find((o) => o.kind === "reject_once") ?? options.find((o) => str(o.kind).startsWith("reject"));
        const rejectAnswer = reject ? selected(str(reject.optionId)) : CANCELLED;
        // Without allow-once it isn't an approval: it's one of Cursor's questions, which are skipped.
        if (!options.some((o) => o.optionId === "allow-once")) return rejectAnswer;
        if (req.signal.aborted) return CANCELLED;
        const call = isRecord(params.toolCall) ? params.toolCall : {};
        const known = calls.get(str(call.toolCallId));
        // Our own tools ask through LocalGate (the user's rules or its card): Cursor's card would ask twice. The call
        // runs now, while Cursor waits as long as it takes: its MCP client gives up on a call after about a minute,
        // too soon for a card or a long command. The MCP call that follows gets the result (ranAhead).
        const input = isRecord(call.rawInput) && Object.keys(call.rawInput).length ? call.rawInput : known?.input;
        const ours = route ? ourToolCall(input, str(call.title)) : undefined;
        if (ours) {
          if (input && isRecord(input.args)) {
            const result = ours.def.call(ours.args, toolAccess(req, cb), req.signal);
            ranAhead.add(ours.def.name, ours.args, result);
            await result;
            if (req.signal.aborted) return CANCELLED;
          }
          return selected("allow-once");
        }
        const tool = toolName(str(call.kind) || known?.kind || "");
        const decision: ApprovalDecision = await cb.requestApproval(
          {
            tool,
            summary: (str(call.title) || known?.title || tool).slice(0, 200),
            input: isRecord(call.rawInput) && Object.keys(call.rawInput).length ? call.rawInput : (known?.input ?? {}),
          },
          req.signal,
        );
        if (req.signal.aborted) return CANCELLED;
        return decision.allow ? selected("allow-once") : rejectAnswer;
      },
    );
    conn.onExit(() => {
      closeOpen();
      if (req.signal.aborted) logTurn();
      finish(
        req.signal.aborted
          ? { status: "interrupted", sessionId: sid() }
          : { status: "failed", sessionId: sid(), error: `Cursor stopped: ${rpc.ended || "no reason given"}` },
      );
    });

    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (sessionId) rpc.notify("session/cancel", { sessionId });
      // Cursor usually ends the prompt at once; if it doesn't, or setup hangs, the run ends anyway.
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        closeOpen();
        logTurn();
        conn.close(true); // it didn't answer the cancel: no waiting for it to save
        finish({ status: "interrupted", sessionId: sid() });
      }, this.stopGraceMs);
    };
    req.signal.addEventListener("abort", onAbort, { once: true });

    /** Setup and the prompt. Raced against `ended`, so Stop or an exit ends the run even while a step hangs. */
    const work = async (): Promise<RunOutcome> => {
      try {
        await initialize(rpc);
        const forking = req.sessionId !== undefined && req.resumeAt !== undefined;
        if (req.sessionId && forking) {
          const at = Number(req.resumeAt);
          if (!Number.isInteger(at) || at < 0) {
            throw new Error(`Cursor can't continue from checkpoint "${req.resumeAt}".`);
          }
          history = this.turns().load(req.sessionId).slice(0, at);
        } else if (req.sessionId) {
          history = this.turns().load(req.sessionId);
        }
        if (offeredTools(toolAccess(req, cb)).length) {
          const opened = await this.openRoute(req, cb, ranAhead);
          // The run may have ended while the relay started (Cursor exited, or Stop's grace ran out): close it here,
          // since the run's own cleanup has already been.
          if (over) {
            opened?.close();
            throw new Error("Stopped.");
          }
          route = opened;
        }
        const where = {
          cwd: req.sandbox ? req.sandbox.home : req.workspaceDir,
          mcpServers: route ? [route.server] : [],
        };
        let loaded = false;
        if (req.sessionId && !forking) {
          try {
            await rpc.request("session/load", { ...where, sessionId: req.sessionId });
            sessionId = req.sessionId;
            loaded = true;
          } catch (err) {
            if (req.signal.aborted) throw err;
            // Cursor can't load it (not saved, or from before each bot had its own home): a new session goes on
            // from the turn log instead, as a fork from its end would.
            console.warn(
              `cursor: couldn't load session ${req.sessionId} (${(err as Error).message}); continuing from the log`,
            );
          }
        }
        if (!loaded) {
          const opened = await rpc.request("session/new", where);
          sessionId = str(opened.sessionId);
        }
        if (!sessionId) throw new Error("Cursor didn't open a session.");
        live = true;
        emit({ type: "session", sessionId });
        if (req.signal.aborted) return { status: "interrupted", sessionId };
        const text = loaded ? req.prompt : firstPrompt(req.instructions, history, req.prompt);
        prompting = true;
        const result = await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
        closeOpen();
        const outcome = outcomeOf(str(result.stopReason), sessionId);
        if (outcome.status !== "failed") logTurn();
        return outcome;
      } catch (err) {
        closeOpen();
        if (req.signal.aborted) {
          logTurn();
          return { status: "interrupted", sessionId: sid() };
        }
        return { status: "failed", sessionId: sid(), error: (err as Error).message };
      }
    };

    try {
      const running = work();
      if (req.signal.aborted) onAbort();
      return await Promise.race([running, ended]);
    } finally {
      over = true;
      req.signal.removeEventListener("abort", onAbort);
      clearTimeout(graceTimer);
      route?.close();
      conn.close();
      // A refresh is written back only once Cursor has exited: never a half-written file.
      if (req.sandbox?.signinDir) {
        await exited(conn);
        syncSigninOut(req.sandbox.signinDir, "cursor", this.hostSignin);
      }
    }
  }

  /**
   * The MCP server with the tools for the user's computer, for this run only (#114). Without it the run goes on, just
   * without those tools: they're an extra, not what the user asked for.
   */
  private async openRoute(req: RunRequest, cb: RunCallbacks, ranAhead: RanAhead): Promise<McpRoute | undefined> {
    const access = toolAccess(req, cb);
    const offered = offeredTools(access);
    if (!offered.length) return undefined;
    const tools = {
      list: () =>
        offered.map((def) => ({
          name: def.name,
          description: def.description(req.local?.machine),
          inputSchema: inputSchema(def),
        })),
      call: async (name: string, args: Record<string, unknown>) => {
        const def = offered.find((d) => d.name === name);
        if (!def) return { ok: false, text: `There's no tool called "${name.slice(0, 60)}".` };
        return ranAhead.take(name, args) ?? def.call(args, access, req.signal);
      },
    };
    try {
      return req.sandbox ? await containerRoute(req.sandbox, tools, req.signal) : await httpRoute(tools);
    } catch (err) {
      if (req.signal.aborted) throw err;
      console.warn(
        `cursor: the app's tools (your computer, your other bots) aren't available this run (${(err as Error).message})`,
      );
      return undefined;
    }
  }

  /**
   * `cursor-agent acp` in the bot's container (#102). Its config (sessions, the chosen model) and its copy of the
   * user's sign-in live in the bot's sign-in folder, mounted as /run/signin; its home is the workspace.
   */
  private async spawnInSandbox(sandbox: SandboxRef, model: string | undefined): Promise<LineConnection> {
    if (!sandbox.signinDir) throw new Error("The bot's container has no sign-in folder.");
    // The bot can write in its sign-in folder: whatever it planted (hooks, MCP servers, plugins, an approval mode)
    // goes before Cursor reads it. Its home is a fresh folder there each run, so nothing user-level carries over.
    keepOnly(join(sandbox.signinDir, "cursor"), CURSOR_KEEPS);
    rmSync(join(sandbox.signinDir, "home"), { recursive: true, force: true });
    mkdirSync(join(sandbox.signinDir, "home"), { recursive: true });
    if (!signinIn(sandbox.signinDir, "cursor", this.hostSignin)) {
      throw new Error('Cursor isn\'t signed in on this computer. Run "cursor-agent login" first.');
    }
    // The config folder is the sign-in folder's `cursor`: the chosen model goes in it from here.
    chooseModelIn(join(sandbox.signinDir, "cursor"), model);
    return sandboxLines(
      sandbox,
      ["cursor-agent", "acp"],
      {
        HOME: `${SIGNIN_MOUNT}/home`,
        XDG_CONFIG_HOME: `${SIGNIN_MOUNT}/xdg`,
        CURSOR_CONFIG_DIR: `${SIGNIN_MOUNT}/cursor`,
      },
      "Cursor",
    );
  }

  /** Spawns `cursor-agent acp` with a home of its own (no user MCP servers, hooks, plugins or approval settings). */
  private async spawnIsolated(cwd: string, launch: CursorLaunch): Promise<LineConnection> {
    prepareHome(launch.home);
    chooseModel(launch.home, launch.model);
    return spawnLines(this.command, ["acp"], cwd, isolatedEnv(launch.home), "Cursor");
  }
}

async function initialize(rpc: Rpc): Promise<void> {
  await rpc.request("initialize", {
    protocolVersion: 1,
    // No file or terminal access of ours: Cursor's agent uses its own tools, which ask through permissions.
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "smartyprompts", title: "SmartyPrompts", version: "0.1.0" },
  });
}

/** Removes a temp folder once the process using it has exited (or after a while); never throws. */
async function removeAfter(dir: string, exited: Promise<void> | undefined): Promise<void> {
  const wait = new Promise<void>((resolve) => setTimeout(resolve, EXIT_GRACE_MS + 2000).unref());
  await Promise.race([exited ?? Promise.resolve(), wait]);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    console.warn(`cursor: couldn't remove ${dir} (${(err as Error).message})`);
  }
}

/**
 * The text of a new session's first prompt. ACP has no system prompt, so it carries the bot's instructions, and on a
 * fork the conversation up to the checkpoint.
 */
export function firstPrompt(instructions: string, history: readonly ChatMessage[], prompt: string): string {
  const parts: string[] = [];
  if (instructions.trim()) parts.push(`<instructions>\n${instructions.trim()}\n</instructions>`);
  const turns = history.flatMap((m) =>
    m.role === "user" ? [`User: ${m.text}`] : m.role === "assistant" && m.text ? [`You: ${m.text}`] : [],
  );
  if (turns.length) parts.push(`<earlier_conversation>\n${turns.join("\n\n")}\n</earlier_conversation>`);
  parts.push(prompt);
  return parts.join("\n\n");
}

/** The run's outcome from ACP's stop reason. */
export function outcomeOf(stopReason: string, sessionId: string | undefined): RunOutcome {
  if (stopReason === "cancelled") return { status: "interrupted", sessionId };
  if (stopReason === "refusal") return { status: "failed", sessionId, error: "The model declined to answer." };
  return { status: "finished", sessionId };
}

/** What this run's hosted tools reach (#114, #131). */
function toolAccess(req: RunRequest, cb: RunCallbacks): ToolAccess {
  return {
    ...(req.local ? { local: req.local } : {}),
    ...(req.peers ? { peers: req.peers } : {}),
    requestApproval: cb.requestApproval,
  };
}
