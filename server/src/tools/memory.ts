// The memory tools (#256): remember, recall and forget, for runs whose bot has memory on.
import { MemoryError } from "../memory/store.ts";
import { optInt, short, str, type Tool, type ToolContext, ToolInputError } from "./types.ts";

const off = { ok: false, output: "Memory is off for this bot." };

const memoryOf = (ctx: ToolContext) => ctx.memory;

export const rememberTool: Tool = {
  spec: {
    name: "remember",
    description:
      "Save a short fact to remember in later chats: the user's preferences, names, decisions. " +
      "Never passwords or keys. Set shared to true for something every bot should know.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The fact, in one or two sentences." },
        shared: { type: "boolean", description: "Share it with every bot (default: only this bot)." },
      },
      required: ["text"],
    },
  },
  approval: "none",
  promptNote: "You have a memory: save what's worth keeping with remember, look things up with recall.",
  available: (run) => run.memory === true,
  summarize: (input) => `Remembering ${short(input.text, 60)}`,
  async run(input, ctx) {
    const memory = memoryOf(ctx);
    if (!memory) return off;
    const text = str(input, "text");
    if (input.shared !== undefined && typeof input.shared !== "boolean") {
      throw new ToolInputError('"shared" must be true or false.');
    }
    try {
      const m = memory.remember(text, input.shared === true);
      return { ok: true, output: `Remembered (${m.id}).` };
    } catch (err) {
      if (err instanceof MemoryError) return { ok: false, output: err.message };
      throw err;
    }
  },
};

export const recallTool: Tool = {
  spec: {
    name: "recall",
    description: "Search what you remember (yours and shared memories) by keywords.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to look for." },
        limit: { type: "integer", description: "At most this many memories (default 10)." },
      },
      required: ["query"],
    },
  },
  approval: "none",
  available: (run) => run.memory === true,
  summarize: (input) => `Recalling ${short(input.query, 60)}`,
  async run(input, ctx) {
    const memory = memoryOf(ctx);
    if (!memory) return off;
    const found = memory.recall(str(input, "query"), Math.min(optInt(input, "limit") ?? 10, 50));
    if (!found.length) return { ok: true, output: "Nothing remembered about that." };
    return { ok: true, output: found.map((m) => `${m.id}: ${m.text}`).join("\n") };
  },
};

export const forgetTool: Tool = {
  spec: {
    name: "forget",
    description: "Delete a memory by its id (from recall or the memory list), when it's wrong or the user asks.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The memory's id." } },
      required: ["id"],
    },
  },
  approval: "none",
  available: (run) => run.memory === true,
  summarize: (input) => `Forgetting ${short(input.id, 20)}`,
  async run(input, ctx) {
    const memory = memoryOf(ctx);
    if (!memory) return off;
    return memory.forget(str(input, "id"))
      ? { ok: true, output: "Forgotten." }
      : { ok: false, output: "No memory with that id." };
  },
};

export const memoryTools: Tool[] = [rememberTool, recallTool, forgetTool];
