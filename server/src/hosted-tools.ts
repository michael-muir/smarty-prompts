// The app's own tools that every bot's AI gets, whatever runs it: the user's computer (#112), the user's other bots
// (#131), the bot's routines (#33), its connected apps (#34) and the user's vault (#35, loop and Claude only).
// Defined once here; the built-in loop, Claude's MCP server, Codex's dynamic tools and Cursor's MCP server (#114)
// wrap them.
import { callLocalTool, inputSchema, LOCAL_TOOLS, type LocalParam, type LocalToolDef } from "./local/tools.ts";

export { inputSchema } from "./local/tools.ts";

import { PEER_TOOLS } from "./peers/tools.ts";
import { ROOM_TOOLS } from "./rooms/tools.ts";
import { ROUTINE_TOOLS } from "./routines/tools.ts";
import type {
  ConnectorAccess,
  LocalAccess,
  LocalMachine,
  PeerAccess,
  RoomAccess,
  RoutineAccess,
  RunCallbacks,
  RunRequest,
  VaultAccess,
} from "./types.ts";
import { VAULT_TOOLS } from "./vault/tools.ts";

/** What a run's tools can reach. */
export interface ToolAccess {
  local?: LocalAccess;
  peers?: PeerAccess;
  routines?: RoutineAccess;
  connectors?: ConnectorAccess;
  /** Only loop and Claude runs get it: their commands can take the values, and their output can be redacted. */
  vault?: VaultAccess;
  /** A turn in a group chat (#37). */
  room?: RoomAccess;
  requestApproval: RunCallbacks["requestApproval"];
}

/** What a run's hosted tools reach, from its request. */
export const hostedAccess = (
  req: Pick<RunRequest, "local" | "peers" | "routines" | "connectors" | "vault" | "room">,
  requestApproval: RunCallbacks["requestApproval"],
): ToolAccess => ({
  ...(req.local ? { local: req.local } : {}),
  ...(req.peers ? { peers: req.peers } : {}),
  ...(req.routines ? { routines: req.routines } : {}),
  ...(req.connectors ? { connectors: req.connectors } : {}),
  ...(req.vault ? { vault: req.vault } : {}),
  ...(req.room ? { room: req.room } : {}),
  requestApproval,
});

export interface HostedTool {
  name: string;
  /** Names the user's computer when it's known; Codex fixes its tools when a thread starts, maybe before it's connected. */
  description(machine: LocalMachine | undefined): string;
  params: Record<string, LocalParam>;
  /** The tool's own JSON Schema, in place of `params`: a connected app's tool (#34). */
  schema?: Record<string, unknown>;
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

export const HOSTED_TOOLS: readonly HostedTool[] = [...LOCAL_TOOLS.map(fromLocal), ...PEER_TOOLS, ...ROUTINE_TOOLS];

/**
 * The vault tools (#35) are kept apart from HOSTED_TOOLS: Codex declares every hosted tool when its thread starts, and
 * a Codex run can't use a vault value (its commands' environment is fixed, and their output isn't redacted).
 */
const ALL_TOOLS: readonly HostedTool[] = [...HOSTED_TOOLS, ...VAULT_TOOLS, ...ROOM_TOOLS];

export const hostedToolNamed = (name: string): HostedTool | undefined => ALL_TOOLS.find((d) => d.name === name);

/** The tools a run with this access offers. */
export const offeredTools = (access: Omit<ToolAccess, "requestApproval">): HostedTool[] =>
  ALL_TOOLS.filter((d) => d.offered(access));

/** A tool's input schema as JSON Schema. */
export const schemaOf = (def: HostedTool): Record<string, unknown> => def.schema ?? inputSchema(def);

/** A run's connected-app tools (#34) as hosted tools: each call goes through the hub's permission check. */
export function connectorHosted(access: ConnectorAccess): HostedTool[] {
  return access.tools.map((t) => ({
    name: t.name,
    description: () => t.description,
    params: {},
    schema: t.inputSchema,
    summary: () => `${t.app}: ${t.tool}`,
    offered: (a) => a.connectors !== undefined,
    call: (args, a, signal) =>
      a.connectors
        ? a.connectors.call(t.name, args, { signal, requestApproval: a.requestApproval })
        : Promise.resolve({ ok: false, text: "The connected apps aren't available in this run." }),
  }));
}

/** Every tool a run with this access offers: the app's own, then its connected apps'. */
export const runTools = (access: Omit<ToolAccess, "requestApproval">): HostedTool[] => [
  ...offeredTools(access),
  ...(access.connectors ? connectorHosted(access.connectors) : []),
];

/** A tool by name in a run: the app's own, else a connected app's. */
export const runToolNamed = (name: string, access?: Omit<ToolAccess, "requestApproval">): HostedTool | undefined =>
  hostedToolNamed(name) ??
  (access?.connectors ? connectorHosted(access.connectors).find((d) => d.name === name) : undefined);

/** Calls a tool by name, for the providers that host the tools themselves; an unknown name is the call's result. */
export async function callHostedTool(
  name: string,
  args: Record<string, unknown>,
  access: ToolAccess,
  signal: AbortSignal,
): Promise<{ ok: boolean; text: string }> {
  const def = runToolNamed(name, access);
  if (!def) return { ok: false, text: `There's no tool called "${name.slice(0, 60)}".` };
  return def.call(args, access, signal);
}
