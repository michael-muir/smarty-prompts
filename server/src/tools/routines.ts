import { inputSchema } from "../local/tools.ts";
import { ROUTINE_TOOLS } from "../routines/tools.ts";
import type { Tool } from "./types.ts";

/**
 * The routine tools (#33). "Read-only" to the loop: each change asks the user on its own card, which says what the
 * routine will do, so the loop's card would ask twice.
 */
export const routineTools: Tool[] = ROUTINE_TOOLS.map((def) => ({
  spec: { name: def.name, description: def.description(undefined), inputSchema: inputSchema(def) },
  approval: "self",
  available: (run) => run.routines === true,
  summarize: (input) => def.summary(input),
  async run(input, ctx) {
    const r = ctx.routines
      ? await def.call(
          input,
          { routines: ctx.routines.access, requestApproval: ctx.routines.requestApproval },
          ctx.signal,
        )
      : { ok: false, text: "Routines aren't available in this run." };
    return { ok: r.ok, output: r.text };
  },
}));
