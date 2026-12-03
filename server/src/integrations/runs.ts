// Integrations in runs (#171-#173): every source's tools for one bot's run, merged into the one ConnectorAccess the
// gateway hands to the agent loop. Each call goes back to its source, which applies approvals, bots and redaction.
import { runToolName, slugs } from "../connectors/tools.ts";
import type { DataOwner } from "../teams/owner.ts";
import type { ConnectorAccess, RunCallbacks, RunConnectorTool } from "../types.ts";
import type { IntegrationProvider, RunPrepared, ToolResult, ToolSpec } from "./types.ts";

/** How long a run waits for its sources, in all (the same budget connectors had). */
export const PREPARE_MS = 3000;

export interface RunApp {
  /** A stable id for naming (a connection id). */
  id: string;
  name: string;
  tools: readonly ToolSpec[];
  call(
    tool: string,
    args: Record<string, unknown>,
    opts: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] },
  ): Promise<ToolResult>;
}

/** One source's apps as run tools, named `<app slug>__<tool>` like connectors; blocked tools are left out. */
export function accessFrom(apps: readonly RunApp[]): ConnectorAccess | undefined {
  const names = slugs(apps);
  const tools: RunConnectorTool[] = [];
  const route = new Map<string, { app: RunApp; tool: string }>();
  for (const app of apps) {
    const slug = names.get(app.id) ?? "app";
    for (const t of app.tools) {
      if (t.permission === "block") continue;
      const name = runToolName(slug, t.name);
      if (route.has(name)) continue;
      route.set(name, { app, tool: t.name });
      tools.push({
        name,
        app: app.name,
        tool: t.name,
        description: `${t.description || t.name} (from ${app.name})`.slice(0, 1024),
        inputSchema: t.inputSchema,
      });
    }
  }
  if (!tools.length) return undefined;
  return {
    tools,
    call: (name, args, opts) => {
      const found = route.get(name);
      if (!found) return Promise.resolve({ ok: false, text: `There's no tool called "${name.slice(0, 80)}".` });
      return found.app.call(found.tool, args, opts);
    },
  };
}

export class IntegrationRuns {
  private readonly providers: readonly IntegrationProvider[];

  constructor(providers: readonly IntegrationProvider[]) {
    this.providers = providers;
  }

  /**
   * `owner` (#285): the person who started the run. Connected apps are theirs; the catalog connections and API
   * sources are set up by the team's owner and admins as gateway settings, so only the owner's runs get them.
   */
  async prepare(botId: string, signal: AbortSignal, waitMs = PREPARE_MS, owner?: DataOwner): Promise<RunPrepared> {
    const budget = AbortSignal.any([signal, AbortSignal.timeout(waitMs)]);
    const results = await Promise.all(
      this.providers.map(async (p): Promise<RunPrepared> => {
        if (!p.prepare) return { missing: [] };
        const personal = p.id === "builtin" || p.id === "mcp";
        if (!personal && owner && !owner.teamOwner) return { missing: [] };
        try {
          return await p.prepare(botId, budget, owner);
        } catch (err) {
          if (signal.aborted) return { missing: [] };
          console.warn(`the ${p.id} source couldn't prepare a run`, err instanceof Error ? err.message : err);
          return { missing: [{ name: p.id, why: err instanceof Error ? err.message : "it isn't available" }] };
        }
      }),
    );
    const missing = results.flatMap((r) => r.missing);
    const tools: RunConnectorTool[] = [];
    const route = new Map<string, { access: ConnectorAccess; name: string }>();
    for (const r of results) {
      if (!r.access) continue;
      for (const t of r.access.tools) {
        // Two sources can make the same name; the later one gets a number.
        let name = t.name;
        for (let n = 2; route.has(name); n++) name = `${t.name.slice(0, 60)}_${n}`;
        route.set(name, { access: r.access, name: t.name });
        tools.push({ ...t, name });
      }
    }
    if (!tools.length) return { missing };
    return {
      access: {
        tools,
        call: (name, args, opts) => {
          const found = route.get(name);
          if (!found) return Promise.resolve({ ok: false, text: `There's no tool called "${name.slice(0, 80)}".` });
          return found.access.call(found.name, args, opts);
        },
      },
      missing,
    };
  }
}
