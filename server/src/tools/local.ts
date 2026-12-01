import { describeResult, inputSchema, LOCAL_TOOLS } from "../local/tools.ts";
import { type Tool, ToolInputError } from "./types.ts";

/**
 * The tools for the user's own computer (#112). "Read-only" to the loop: LocalGate asks (or a rule allows) for each
 * action, so the loop's own card would ask twice.
 */
export const localTools: Tool[] = LOCAL_TOOLS.map((def) => ({
  spec: { name: def.name, description: "", inputSchema: inputSchema(def) },
  approval: "self",
  available: (run) => run.local !== undefined,
  specFor: (run) => ({
    name: def.name,
    description: run.local ? def.description(run.local) : "",
    inputSchema: inputSchema(def),
  }),
  summarize: (input) => def.summary(input),
  async run(input, ctx) {
    if (!ctx.local) return { ok: false, output: "The user's computer isn't connected." };
    const action = def.action(input);
    if (typeof action === "string") throw new ToolInputError(action);
    const r = describeResult(action, await ctx.local(action));
    return { ok: r.ok, output: r.text };
  },
}));
