import type { ToolSpec } from "../agent/model.ts";
import type {
  CardAnswer,
  CardKind,
  CardRequest,
  ChoiceRequest,
  LibraryAccess,
  LocalAction,
  LocalMachine,
  LocalResult,
  MemoryAccess,
  PeerAccess,
  RoutineAccess,
  RunCallbacks,
  RunRemote,
  SandboxRef,
  SkillAccess,
  SubagentAccess,
  TaskAccess,
} from "../types.ts";

export interface ToolContext {
  workspaceDir: string;
  /** The bot's container: commands run there (#100). The workspace folder is its home. */
  sandbox?: SandboxRef;
  /** The bot's cloud sandbox (#170): commands and files go there; `workspaceDir` is only its copy on this host. */
  remote?: RunRemote;
  signal: AbortSignal;
  /** Asks the user a question with choices; undefined if the run was stopped. Absent where nobody can answer. */
  ask?(request: ChoiceRequest): Promise<string | undefined>;
  /** The card kinds the user's app can show. */
  cardKinds?: readonly CardKind[];
  /** Shows a card and waits; undefined if the run was stopped. */
  card?(card: CardRequest): Promise<CardAnswer | undefined>;
  /** The bot's secrets, for the environment of its commands (#20). Never put into output: the loop redacts it. */
  secrets?(): Readonly<Record<string, string>>;
  /** Acts on the user's own computer (#112), already bound to this run; the user's rules or a card decide. */
  local?(action: LocalAction): Promise<LocalResult>;
  /** The user's other bots (#131). */
  peers?: PeerAccess;
  /** The bot's tasks and to-dos (#259). */
  tasks?: TaskAccess;
  /** Starting helpers (#260). */
  subagents?: SubagentAccess;
  /** The bot's routines (#33), with the run's approval cards: each change asks the user. */
  routines?: { access: RoutineAccess; requestApproval: RunCallbacks["requestApproval"] };
  /** The bot's Library (#258). */
  library?: LibraryAccess;
  /** The bot's memory (#256), when it's on. */
  memory?: MemoryAccess;
  /** The skills every bot shares (#257). */
  skills?: SkillAccess;
}

/** What a tool may depend on in a run: the user's app (card kinds) and where commands run. */
export interface RunShape {
  cardKinds?: readonly CardKind[];
  inContainer?: boolean;
  /** The user's computer, when it's connected (#112). */
  local?: LocalMachine;
  /** The run can reach the user's other bots (#131). */
  peers?: boolean;
  /** The run keeps the bot's tasks (#259). */
  tasks?: boolean;
  /** The run can start helpers (#260). */
  subagents?: boolean;
  /** The run can change the bot's routines (#33). */
  routines?: boolean;
  /** The run can save to the bot's Library (#258). */
  library?: boolean;
  /** The bot's memory is on (#256). */
  memory?: boolean;
  /** The run can use and save skills (#257). */
  skills?: boolean;
}

export interface ToolImage {
  data: Uint8Array;
  mimeType: "image/png";
}

export interface ToolResult {
  ok: boolean;
  output: string;
  /** A picture for models that can read images (a screenshot); the output still says what it is. */
  image?: ToolImage;
}

export interface Tool {
  spec: ToolSpec;
  /**
   * How the approval policy treats a call: "none" runs without asking (it only reads the workspace or asks the
   * user itself), "ask" needs the user's approval, "self" means the tool's own subsystem applies the user's grants
   * and cards (the user's computer, connectors, vault, routines), so the policy doesn't ask twice.
   */
  approval: ToolApproval;
  /** Needs to see the screen (#165): for a main model without images, it moves behind enter_computer_mode. */
  screen?: boolean;
  /** A line for the system prompt, when the model needs to know something about this tool. */
  promptNote?: string;
  /** Whether a run offers this tool at all (default: always). */
  available?(run: RunShape): boolean;
  /** The spec for one run, when it depends on the run (default: `spec`). */
  specFor?(run: RunShape): ToolSpec;
  /** The system prompt line for one run, when it depends on the run (default: `promptNote`). */
  noteFor?(run: RunShape): string | undefined;
  /** Short label for the status row, like "Running npm test". Paths in it are shown relative to the workspace. */
  summarize(input: Record<string, unknown>, workspaceDir: string): string;
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export type ToolApproval = "none" | "ask" | "self";

export class ToolInputError extends Error {}

export const str = (input: Record<string, unknown>, key: string): string => {
  const v = input[key];
  if (typeof v !== "string" || !v) throw new ToolInputError(`"${key}" must be a non-empty string.`);
  return v;
};
export const optStr = (input: Record<string, unknown>, key: string): string | undefined => {
  const v = input[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ToolInputError(`"${key}" must be a string.`);
  return v;
};
export const optInt = (input: Record<string, unknown>, key: string): number | undefined => {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1)
    throw new ToolInputError(`"${key}" must be a positive integer.`);
  return v;
};

/** Short form of a value for a status row. */
export function short(v: unknown, max = 80): string {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The bot tools never ask; a call that somehow did is refused. */
export const noApproval = async () => ({ allow: false as const, reason: "This tool can't ask for approval." });
