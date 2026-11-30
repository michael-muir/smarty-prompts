// The app's own tools that every bot's AI gets, whatever runs it: the user's computer (#112) and the user's other bots
// (#131). Defined once here; the built-in loop, Claude's MCP server, Codex's dynamic tools and Cursor's MCP server
// (#114) wrap them.
import { callLocalTool, LOCAL_TOOLS, type LocalParam, type LocalToolDef } from "./local/tools.ts";

export { inputSchema } from "./local/tools.ts";

import { PEER_TOOLS } from "./peers/tools.ts";
import type { LocalAccess, LocalMachine, PeerAccess, RunCallbacks } from "./types.ts";

/** What a run's tools can reach. */
export interface ToolAccess {
  local?: LocalAccess;
  peers?: PeerAccess;
  requestApproval: RunCallbacks["requestApproval"];
}

export interface HostedTool {
  name: string;
  /** Names the user's computer when it's known; Codex fixes its tools when a thread starts, maybe before it's connected. */
  description(machine: LocalMachine | undefined): string;
  params: Record<string, LocalParam>;
  /** A few words for the status row. */
  summary(input: Record<string, unknown>): string;
  /** Whether a run with this access offers the tool. */
  offered(access: Omit<ToolAccess, "requestApproval">): boolean;
  /** One call, start to finish. Never throws: a failure is the tool's result, which the model can tell the user. */
  call(args: Record<string, unknown>, access: ToolAccess, signal: AbortSignal): Promise<{ ok: boolean; text: string }>;
}

const fromLocal = (def: LocalToolDef): HostedTool => ({
  name: def.name,
  description: def.description,
  params: def.params,
  summary: def.summary,
  offered: (a) => a.local !== undefined,
  call: (args, a, signal) => callLocalTool(def, args, a.local, a.requestApproval, signal),
});

export const HOSTED_TOOLS: readonly HostedTool[] = [...LOCAL_TOOLS.map(fromLocal), ...PEER_TOOLS];

export const hostedToolNamed = (name: string): HostedTool | undefined => HOSTED_TOOLS.find((d) => d.name === name);

/** The tools a run with this access offers. */
export const offeredTools = (access: Omit<ToolAccess, "requestApproval">): HostedTool[] =>
  HOSTED_TOOLS.filter((d) => d.offered(access));

/** Calls a tool by name, for the providers that host the tools themselves; an unknown name is the call's result. */
export async function callHostedTool(
  name: string,
  args: Record<string, unknown>,
  access: ToolAccess,
  signal: AbortSignal,
): Promise<{ ok: boolean; text: string }> {
  const def = hostedToolNamed(name);
  if (!def) return { ok: false, text: `There's no tool called "${name.slice(0, 60)}".` };
  return def.call(args, access, signal);
}
