// Each bot's tasks and to-dos (#259), saved to <dataDir>/tasks/<botId>.json; listeners hear every change.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BotTask,
  type NewTask,
  TASK_KINDS,
  TASK_STATES,
  type TaskAccess,
  type TaskChange,
  type TaskChanged,
} from "../types.ts";

export const MAX_TASK_TITLE = 200;
export const MAX_TASK_NOTE = 2000;
export const MAX_OPEN_TASKS = 200;

/** A change the store refuses, with a message for the bot or the user. */
export class TaskError extends Error {}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export class TaskStore {
  private readonly root: string;
  private readonly now: () => number;
  private readonly listeners = new Set<(change: TaskChanged) => void>();

  constructor(dataDir: string, now: () => number = Date.now) {
    this.root = join(dataDir, "tasks");
    this.now = now;
  }

  /** The bot's tasks: open first, then the newest. */
  list(botId: string): BotTask[] {
    return this.read(botId).sort(
      (a, b) => Number(b.state === "open") - Number(a.state === "open") || b.updatedAt - a.updatedAt,
    );
  }

  get(botId: string, id: string): BotTask | undefined {
    return this.read(botId).find((t) => t.id === id);
  }

  /** A task by id, or by its exact title (any case), for the bot tools. */
  find(botId: string, ref: string): BotTask | undefined {
    const all = this.read(botId);
    const want = ref.trim().toLowerCase();
    return all.find((t) => t.id === ref.trim()) ?? all.find((t) => t.title.toLowerCase() === want);
  }

  add(botId: string, input: NewTask): BotTask {
    const tasks = this.read(botId);
    if (tasks.filter((t) => t.state === "open").length >= MAX_OPEN_TASKS) {
      throw new TaskError(`There are already ${MAX_OPEN_TASKS} open tasks. Finish or cancel some first.`);
    }
    const kind = input.kind === undefined ? "task" : TASK_KINDS.find((k) => k === input.kind);
    if (!kind) throw new TaskError(`kind must be one of ${TASK_KINDS.join(", ")}.`);
    const now = this.now();
    const note = cleanNote(input.note);
    const task: BotTask = {
      id: randomUUID(),
      kind,
      title: cleanTitle(input.title),
      state: "open",
      ...(note ? { note } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.write(botId, [...tasks, task]);
    this.tell({ botId, task });
    return task;
  }

  update(botId: string, id: string, change: TaskChange): BotTask {
    const tasks = this.read(botId);
    const old = tasks.find((t) => t.id === id);
    if (!old) throw new TaskError("There's no such task.");
    if (change.state !== undefined && !TASK_STATES.includes(change.state)) {
      throw new TaskError(`state must be one of ${TASK_STATES.join(", ")}.`);
    }
    const { note: _old, ...rest } = old;
    const note = change.note === undefined ? old.note : cleanNote(change.note);
    const task: BotTask = {
      ...rest,
      ...(change.title !== undefined ? { title: cleanTitle(change.title) } : {}),
      ...(change.state !== undefined ? { state: change.state } : {}),
      ...(note ? { note } : {}),
      updatedAt: this.now(),
    };
    this.write(
      botId,
      tasks.map((t) => (t.id === id ? task : t)),
    );
    this.tell({ botId, task });
    return task;
  }

  remove(botId: string, id: string): boolean {
    const tasks = this.read(botId);
    const task = tasks.find((t) => t.id === id);
    if (!task) return false;
    this.write(
      botId,
      tasks.filter((t) => t.id !== id),
    );
    this.tell({ botId, task, removed: true });
    return true;
  }

  removeBot(botId: string): void {
    rmSync(this.file(botId), { force: true });
  }

  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe(listener: (change: TaskChanged) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A run's view of one bot's tasks. */
  access(botId: string): TaskAccess {
    return {
      add: (input) => this.add(botId, input),
      update: (ref, change) => {
        const task = this.find(botId, ref);
        if (!task) throw new TaskError(`There's no task "${ref}". Use the id from task_add.`);
        return this.update(botId, task.id, change);
      },
      list: () => this.list(botId),
    };
  }

  private tell(change: TaskChanged): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (err) {
        console.error("A task listener failed:", err);
      }
    }
  }

  private file(botId: string): string {
    if (!SAFE_ID.test(botId)) throw new TaskError("That isn't a bot id.");
    return join(this.root, `${botId}.json`);
  }

  private read(botId: string): BotTask[] {
    const file = this.file(botId);
    if (!existsSync(file)) return [];
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(saved) ? (saved as BotTask[]) : [];
  }

  private write(botId: string, tasks: BotTask[]): void {
    const file = this.file(botId);
    mkdirSync(this.root, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(tasks, null, 2));
    renameSync(tmp, file);
  }
}

function cleanTitle(title: unknown): string {
  const t = typeof title === "string" ? title.trim().replace(/\s+/g, " ") : "";
  if (!t) throw new TaskError("A task needs a title.");
  if (t.length > MAX_TASK_TITLE) throw new TaskError(`Keep the title to ${MAX_TASK_TITLE} characters.`);
  return t;
}

function cleanNote(note: unknown): string | undefined {
  if (note === undefined || note === null) return undefined;
  if (typeof note !== "string") throw new TaskError("note must be text.");
  const n = note.trim();
  if (n.length > MAX_TASK_NOTE) throw new TaskError(`Keep the note to ${MAX_TASK_NOTE} characters.`);
  return n || undefined;
}
