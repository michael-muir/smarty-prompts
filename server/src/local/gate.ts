// The way in to the user's computer for a bot's run (#31): asks the computer's own rules first, then the user on an
// approval card when they say "ask", and only then sends the request, naming the grant or the card that allowed it.
import type {
  ApprovalRequest,
  LocalAction,
  LocalCardInput,
  LocalMachine,
  LocalResult,
  RunCallbacks,
} from "../types.ts";
import { type LocalExecutor, NOT_CONNECTED } from "./executor.ts";
import { describeAction, LOCAL_TOOL } from "./rules.ts";

export { LOCAL_TOOL };

export const TURNED_OFF = "Running things on the user's computer is turned off in Settings.";
export const NOT_ALLOWED = "The user has set this not to be allowed.";

export class LocalGate {
  private readonly executor: LocalExecutor;

  constructor(executor: LocalExecutor) {
    this.executor = executor;
  }

  /** Which computer is connected, so a run can tell if it changed under it. */
  machineId(): string | undefined {
    return this.executor.machine()?.machineId;
  }

  /** The connected computer, for a run's tools to describe; undefined when none is. */
  machine(): LocalMachine | undefined {
    const m = this.executor.machine();
    return m ? { name: m.name, platform: m.platform, shell: m.shell, localRoot: m.localRoot } : undefined;
  }

  async act(
    botId: string,
    action: LocalAction,
    run: {
      requestApproval: RunCallbacks["requestApproval"];
      signal: AbortSignal;
      onOutput?: (text: string) => void;
    },
  ): Promise<LocalResult> {
    const machine = this.executor.machine();
    const check = machine ? await this.executor.check(botId, action, run.signal) : undefined;
    if (run.signal.aborted) return { ok: false, message: "Stopped." };
    if (!machine || !check) return { ok: false, message: NOT_CONNECTED };
    if ("failed" in check) return { ok: false, message: check.failed };
    const opts = { signal: run.signal, ...(run.onOutput ? { onOutput: run.onOutput } : {}) };

    if (check.decision === "refused") {
      return { ok: false, refused: true, message: check.why === "off" ? TURNED_OFF : NOT_ALLOWED };
    }
    if (check.decision === "allow") {
      return this.executor.run({ ...action, botId, authorizedBy: { grant: check.rule } }, opts);
    }
    const input: LocalCardInput = {
      local: action,
      machine: { name: machine.name, platform: machine.platform, localRoot: machine.localRoot },
    };
    const card: ApprovalRequest = {
      tool: LOCAL_TOOL,
      summary: describeAction(action, machine.name),
      input: input as unknown as Record<string, unknown>,
    };
    const decision = await run.requestApproval(card, run.signal);
    // Stopped while the card waited: that's not the user saying no.
    if (run.signal.aborted) return { ok: false, message: "Stopped." };
    if (!decision.allow) return { ok: false, refused: true, message: decision.reason };
    if (!decision.cardId) return { ok: false, message: "The approval didn't say which card it was for." };
    return this.executor.run({ ...action, botId, authorizedBy: { approval: decision.cardId } }, opts);
  }
}
