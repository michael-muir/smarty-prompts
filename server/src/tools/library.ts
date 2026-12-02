// The Library tools (#258): a bot saves what it made (a page, document, file or small app) and lists what it has.
import { LIBRARY_KINDS } from "../types.ts";
import { writeFileTool } from "./files.ts";
import { short, str, type Tool, ToolInputError } from "./types.ts";

const unavailable = { ok: false, output: "The Library isn't available in this run." };

export const librarySaveTool: Tool = {
  spec: {
    name: "library_save",
    description:
      "Save something you made to your Library, where the user can open, pin and share it: a page (a full HTML " +
      "document, shown in a sandbox with no network), a doc (Markdown), a file (text) or an app (HTML with " +
      "inline scripts). Writes the file in your workspace too. Saving the same path again updates the item.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...LIBRARY_KINDS] },
        title: { type: "string" },
        path: { type: "string", description: "Where the file goes in your workspace, like pages/report.html" },
        content: { type: "string" },
      },
      required: ["kind", "title", "path", "content"],
    },
  },
  // It writes a workspace file, as write_file does, so it asks as write_file does.
  approval: "ask",
  available: (run) => run.library === true,
  promptNote: "Save pages, documents and small apps you make for the user with library_save, so they can find them.",
  summarize: (input) => `Saving ${short(input.title, 60)} to the Library`,
  async run(input, ctx) {
    if (!ctx.library) return unavailable;
    const kind = LIBRARY_KINDS.find((k) => k === input.kind);
    if (!kind) throw new ToolInputError(`"kind" must be one of ${LIBRARY_KINDS.join(", ")}.`);
    const title = str(input, "title");
    const path = str(input, "path");
    const content = input.content;
    if (typeof content !== "string") throw new ToolInputError(`"content" must be a string.`);
    // The store checks first, so a refused item doesn't leave a file behind.
    let checked: { path: string };
    try {
      checked = ctx.library.check({ kind, title, path, content });
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err) };
    }
    const wrote = await writeFileTool.run({ path: checked.path, content }, ctx);
    if (!wrote.ok) return wrote;
    const saved = ctx.library.save({ kind, title, path, content });
    return { ok: true, output: `Saved "${saved.title}" to your Library (id ${saved.id}, ${saved.path}).` };
  },
};

export const libraryListTool: Tool = {
  spec: {
    name: "library_list",
    description: "List the items in your Library: id, kind, title, workspace path, and whether the user pinned it.",
    inputSchema: { type: "object", properties: {} },
  },
  approval: "none",
  available: (run) => run.library === true,
  summarize: () => "Looking at the Library",
  async run(_input, ctx) {
    if (!ctx.library) return unavailable;
    const items = ctx.library.list();
    if (!items.length) return { ok: true, output: "Your Library is empty." };
    return {
      ok: true,
      output: items.map((i) => `${i.id} · ${i.kind} · ${i.title} · ${i.path}${i.pinned ? " · pinned" : ""}`).join("\n"),
    };
  },
};

export const libraryTools: Tool[] = [librarySaveTool, libraryListTool];
