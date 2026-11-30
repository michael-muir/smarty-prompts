// A minimal MCP server for the tools on the user's computer (#114), transport-free: one JSON-RPC message in, its
// answer out. Cursor loads it per run, over HTTP when it runs on this computer or through a relay in the bot's
// container (mcp-route.ts). Only what an agent needs to list and call tools: initialize, ping, tools/list, tools/call.

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpTools {
  list(): readonly McpTool[];
  call(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }>;
}

type Id = string | number;
export type McpAnswer = { jsonrpc: "2.0"; id: Id } & (
  | { result: unknown }
  | { error: { code: number; message: string } }
);

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The answer to one message, or undefined for a notification (or anything without an id, which gets none). */
export async function mcpAnswer(message: unknown, tools: McpTools): Promise<McpAnswer | undefined> {
  if (!isRecord(message)) return undefined;
  const id = message.id;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  const ok = (result: unknown): McpAnswer => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, msg: string): McpAnswer => ({ jsonrpc: "2.0", id, error: { code, message: msg } });
  const params = isRecord(message.params) ? message.params : {};
  switch (message.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "smartyprompts", version: "1.0.0" },
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: tools.list() });
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      if (!tools.list().some((t) => t.name === name)) return fail(-32602, `No tool called "${name.slice(0, 60)}".`);
      const args = isRecord(params.arguments) ? params.arguments : {};
      const r = await tools.call(name, args);
      return ok({ content: [{ type: "text", text: r.text }], isError: !r.ok });
    }
    default:
      return fail(-32601, "Not supported here.");
  }
}
