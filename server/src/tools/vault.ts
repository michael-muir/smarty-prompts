import { inputSchema } from "../local/tools.ts";
import type { RunCallbacks, VaultAccess } from "../types.ts";
import { VAULT_TOOLS } from "../vault/tools.ts";
import type { Tool } from "./types.ts";

/**
 * The vault tools (#35). "Read-only" to the loop: using an item asks the user on its own card, which says what the
 * bot will get, so the loop's card would ask twice.
 */
export function vaultTools(access: VaultAccess, requestApproval: RunCallbacks["requestApproval"]): Tool[] {
  return VAULT_TOOLS.map((def) => ({
    spec: { name: def.name, description: def.description(undefined), inputSchema: inputSchema(def) },
    approval: "self",
    summarize: (input) => def.summary(input),
    async run(input, ctx) {
      const r = await def.call(input, { vault: access, requestApproval }, ctx.signal);
      return { ok: r.ok, output: r.text };
    },
  }));
}
