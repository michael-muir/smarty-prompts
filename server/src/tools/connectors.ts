import type { ConnectorAccess, RunCallbacks } from "../types.ts";
import type { Tool } from "./types.ts";

/**
 * A run's connector tools (#34). "Read-only" to the loop: the hub applies the user's permission for each tool,
 * asking on its own card when it's Ask, so the loop's card would ask twice.
 */
export function connectorTools(access: ConnectorAccess, requestApproval: RunCallbacks["requestApproval"]): Tool[] {
  return access.tools.map((t) => ({
    spec: { name: t.name, description: t.description, inputSchema: t.inputSchema },
    approval: "self",
    summarize: () => `${t.app}: ${t.tool}`,
    async run(input, ctx) {
      const r = await access.call(t.name, input, { signal: ctx.signal, requestApproval });
      return { ok: r.ok, output: r.text };
    },
  }));
}
