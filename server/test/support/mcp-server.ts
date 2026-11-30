// A small MCP server over stdio for the connector tests (#34): a read-only echo, a write tool, one that reads an
// environment variable, and one that fails.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "test-notes", version: "1.0.0" });

server.registerTool(
  "echo",
  {
    description: "Says the text back.",
    inputSchema: { text: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }),
);

server.registerTool(
  "add_note",
  { description: "Adds a note.", inputSchema: { title: z.string(), body: z.string().optional() } },
  async ({ title }) => ({ content: [{ type: "text", text: `Added "${title}".` }] }),
);

server.registerTool(
  "read_env",
  { description: "Reads TEST_NOTES_TOKEN.", annotations: { readOnlyHint: true } },
  async () => ({ content: [{ type: "text", text: `token=${process.env.TEST_NOTES_TOKEN ?? "(none)"}` }] }),
);

server.registerTool("broken", { description: "Always fails.", annotations: { readOnlyHint: true } }, async () => ({
  isError: true,
  content: [{ type: "text", text: "the notebook is locked" }],
}));

await server.connect(new StdioServerTransport());
