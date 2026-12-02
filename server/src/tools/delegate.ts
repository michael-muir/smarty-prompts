// The delegate tool (#260): hands one part of a job to a helper with a goal and some of the bot's tools.
import { DELEGATE_TOOL, MAX_GOAL } from "../tasks/subagents.ts";
import { short, str, type Tool, ToolInputError } from "./types.ts";

export const delegateTool: Tool = {
  spec: {
    name: DELEGATE_TOOL,
    description:
      "Hand one part of a job to a helper: it works on the goal by itself with only the tools you name, under the " +
      "same approvals, and returns a summary. Give it a complete goal; it can't see this conversation.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string", description: "What the helper should do and report back" },
        tools: { type: "array", items: { type: "string" }, description: "Names of your tools the helper may use" },
      },
      required: ["goal", "tools"],
    },
  },
  // The helper's own calls go through the approval policy; starting it acts on nothing.
  approval: "none",
  available: (run) => run.subagents === true,
  summarize: (input) => `Handing off: ${short(input.goal, 60)}`,
  async run(input, ctx) {
    const goal = str(input, "goal");
    if (goal.length > MAX_GOAL) throw new ToolInputError(`Keep the goal to ${MAX_GOAL} characters.`);
    const tools = input.tools;
    if (!Array.isArray(tools) || !tools.every((t): t is string => typeof t === "string")) {
      throw new ToolInputError(`"tools" must be a list of tool names.`);
    }
    if (!ctx.subagents) return { ok: false, output: "Helpers aren't available in this run." };
    const r = await ctx.subagents.run(goal, tools, ctx.signal);
    if (r.state === "finished") return { ok: true, output: `The helper finished:\n${r.summary}` };
    return { ok: false, output: `The helper ${r.state === "interrupted" ? "was stopped" : "failed"}: ${r.summary}` };
  },
};
