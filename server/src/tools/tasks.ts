// The task tools (#259): a bot keeps tasks and to-dos for multi-step work, which the person sees in Activity.
import { TASK_KINDS, TASK_STATES, type TaskAccess } from "../types.ts";
import { optStr, short, str, type Tool, type ToolResult } from "./types.ts";

const unavailable: ToolResult = { ok: false, output: "Tasks aren't available in this run." };

/** Runs a change; the store's refusals are the tool's result, in words the model can act on. */
function attempt(tasks: TaskAccess | undefined, act: (tasks: TaskAccess) => string): ToolResult {
  if (!tasks) return unavailable;
  try {
    return { ok: true, output: act(tasks) };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}

const taskRef = { type: "string", description: "The task's id, or its exact title" };

export const taskAddTool: Tool = {
  spec: {
    name: "task_add",
    description:
      "Add a task (a piece of work) or a to-do (a smaller step or reminder) to your list, which the user sees in " +
      "Activity. Use it for work with several steps; mark each done as you finish it.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        kind: { type: "string", enum: [...TASK_KINDS] },
        note: { type: "string" },
      },
      required: ["title"],
    },
  },
  approval: "none",
  available: (run) => run.tasks === true,
  promptNote: "For work with several steps, keep a list with task_add, task_update and task_done.",
  summarize: (input) => `Adding ${short(input.title, 60)}`,
  async run(input, ctx) {
    const title = str(input, "title");
    const kind = TASK_KINDS.find((k) => k === input.kind);
    const note = optStr(input, "note");
    return attempt(ctx.tasks, (tasks) => {
      const t = tasks.add({ title, ...(kind ? { kind } : {}), ...(note ? { note } : {}) });
      return `Added ${t.kind === "todo" ? "to-do" : "task"} "${t.title}" (id ${t.id}).`;
    });
  },
};

export const taskUpdateTool: Tool = {
  spec: {
    name: "task_update",
    description: "Change a task or to-do: its title, its note, or its state (open, done or cancelled).",
    inputSchema: {
      type: "object",
      properties: {
        task: taskRef,
        title: { type: "string" },
        note: { type: "string" },
        state: { type: "string", enum: [...TASK_STATES] },
      },
      required: ["task"],
    },
  },
  approval: "none",
  available: (run) => run.tasks === true,
  summarize: (input) => `Updating ${short(input.task, 60)}`,
  async run(input, ctx) {
    const ref = str(input, "task");
    const title = optStr(input, "title");
    const note = typeof input.note === "string" ? input.note : undefined;
    const given = optStr(input, "state");
    const state = TASK_STATES.find((s) => s === given);
    if (given !== undefined && !state) {
      return { ok: false, output: `state must be one of ${TASK_STATES.join(", ")}.` };
    }
    return attempt(ctx.tasks, (tasks) => {
      const t = tasks.update(ref, {
        ...(title ? { title } : {}),
        ...(note !== undefined ? { note } : {}),
        ...(state ? { state } : {}),
      });
      return `Updated "${t.title}" (${t.state}).`;
    });
  },
};

export const taskDoneTool: Tool = {
  spec: {
    name: "task_done",
    description: "Mark a task or to-do done.",
    inputSchema: { type: "object", properties: { task: taskRef }, required: ["task"] },
  },
  approval: "none",
  available: (run) => run.tasks === true,
  summarize: (input) => `Finishing ${short(input.task, 60)}`,
  async run(input, ctx) {
    const ref = str(input, "task");
    return attempt(ctx.tasks, (tasks) => `Done: "${tasks.update(ref, { state: "done" }).title}".`);
  },
};

export const taskTools: Tool[] = [taskAddTool, taskUpdateTool, taskDoneTool];
