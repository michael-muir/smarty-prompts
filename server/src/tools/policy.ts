// The approval policy (#164): one place that decides whether a tool call may run, for every model and loop.
import type { ApprovalRequest, RunCallbacks, RunRequest } from "../types.ts";
import type { Tool } from "./types.ts";

export type PolicyDecision =
  | { allow: true; via: "read-only" | "tool" | "user" | "model" }
  | { allow: false; reason: string };

/**
 * Decides a call when the bot's approvals are automatic (#165): "allow" runs it, "ask" falls back to the user's card.
 * Never sees secret values; any failure must answer "ask".
 */
export type ApprovalJudge = (call: ApprovalRequest, signal: AbortSignal) => Promise<"allow" | "ask">;

export interface ApprovalPolicy {
  decide(tool: Tool, call: ApprovalRequest, req: RunRequest, cb: RunCallbacks): Promise<PolicyDecision>;
}

/**
 * The default policy:
 * - "none" tools (reading the workspace, asking the user) run without a card;
 * - "self" tools (the user's computer, connectors, vault, routines) run their own grants and cards, so this policy
 *   doesn't ask a second time; anything acting outside the bot's sandbox still meets a card or a grant (NFR-SEC-2);
 * - "ask" tools ask the user, unless a judge (the approval model, #165) allows the call.
 */
export function defaultPolicy(judge?: ApprovalJudge): ApprovalPolicy {
  return {
    async decide(tool, call, req, cb) {
      if (tool.approval === "none") return { allow: true, via: "read-only" };
      if (tool.approval === "self") return { allow: true, via: "tool" };
      if (judge) {
        let verdict: "allow" | "ask" = "ask";
        try {
          verdict = await judge(call, req.signal);
        } catch (err) {
          console.warn(
            `approval model failed for ${call.tool}; asking the user`,
            err instanceof Error ? err.message : err,
          );
        }
        if (verdict === "allow") return { allow: true, via: "model" };
      }
      const decision = await cb.requestApproval(call, req.signal);
      return decision.allow ? { allow: true, via: "user" } : decision;
    },
  };
}
