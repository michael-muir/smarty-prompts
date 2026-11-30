// Routines saved to <dataDir>/routines.json (#33), with each webhook's token in the secret store (never in the file).
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretStore } from "../secrets.ts";
import type { NewRoutine, PublicRoutine, Routine, RoutineChange, RoutineTrigger } from "../types.ts";
import { describeSchedule, nextRun, parseSchedule } from "./schedule.ts";

export const MAX_ROUTINE_NAME = 60;
export const MAX_ROUTINE_PROMPT = 4000;

/** A change the store refuses, with a message for the user (or the bot). */
export class RoutineError extends Error {}

interface SavedFile {
  webhookPort?: number;
  routines: Routine[];
}

const tokenAccount = (routineId: string) => `routine-webhook:${routineId}`;

export class RoutineStore {
  private readonly file: string;
  private readonly secrets: SecretStore;
  private readonly routines = new Map<string, Routine>();
  private port: number | undefined;
  private readonly now: () => number;

  constructor(dataDir: string, secrets: SecretStore, now: () => number = Date.now) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "routines.json");
    this.secrets = secrets;
    this.now = now;
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as SavedFile;
      this.port = typeof saved.webhookPort === "number" ? saved.webhookPort : undefined;
      for (const r of saved.routines ?? []) this.routines.set(r.id, r);
    }
  }

  list(botId?: string): Routine[] {
    const all = [...this.routines.values()];
    return botId === undefined ? all : all.filter((r) => r.botId === botId);
  }

  get(id: string): Routine | undefined {
    return this.routines.get(id);
  }

  /** A bot's routine by id, or by name (any case), for the bot tools. */
  find(botId: string, ref: string): Routine | undefined {
    const mine = this.list(botId);
    const want = ref.trim().toLowerCase();
    return mine.find((r) => r.id === ref.trim()) ?? mine.find((r) => r.name.toLowerCase() === want);
  }

  create(botId: string, input: NewRoutine): Routine {
    const name = cleanName(input.name);
    const prompt = cleanPrompt(input.prompt);
    const schedule = input.schedule === undefined || input.schedule.trim() === "" ? undefined : cron(input.schedule);
    const now = this.now();
    const routine: Routine = {
      id: randomUUID(),
      botId,
      name,
      prompt,
      ...(schedule ? { schedule } : {}),
      webhook: input.webhook === true,
      paused: false,
      createdAt: now,
      lastDueAt: now,
    };
    if (routine.webhook) this.newToken(routine.id);
    this.routines.set(routine.id, routine);
    this.save();
    return routine;
  }

  update(id: string, change: RoutineChange): Routine {
    const routine = this.routines.get(id);
    if (!routine) throw new RoutineError("There's no such routine.");
    const next: Routine = { ...routine };
    const now = this.now();
    if (change.name !== undefined) next.name = cleanName(change.name);
    if (change.prompt !== undefined) next.prompt = cleanPrompt(change.prompt);
    if (change.schedule !== undefined) {
      const schedule = change.schedule === null || change.schedule.trim() === "" ? undefined : cron(change.schedule);
      if (schedule === undefined) delete next.schedule;
      else next.schedule = schedule;
      // A new schedule starts from now: nothing before it fires.
      if (schedule !== routine.schedule) next.lastDueAt = now;
    }
    if (change.paused !== undefined) {
      // Resuming starts from now: the times it was paused for don't fire.
      if (routine.paused && !change.paused) next.lastDueAt = now;
      next.paused = change.paused;
    }
    if (change.webhook !== undefined && change.webhook !== routine.webhook) {
      if (change.webhook) this.newToken(id);
      else this.dropToken(id);
      next.webhook = change.webhook;
    }
    this.routines.set(id, next);
    this.save();
    return next;
  }

  remove(id: string): void {
    const routine = this.routines.get(id);
    if (!routine) throw new RoutineError("There's no such routine.");
    if (routine.webhook) this.dropToken(id);
    this.routines.delete(id);
    this.save();
  }

  /** A deleted bot's routines go with it, tokens and all. */
  removeBot(botId: string): void {
    const mine = this.list(botId);
    if (mine.length === 0) return;
    for (const r of mine) {
      if (!r.webhook) continue;
      try {
        this.dropToken(r.id);
      } catch (err) {
        console.warn(`Couldn't remove routine ${r.id}'s webhook token:`, err instanceof Error ? err.message : err);
      }
    }
    for (const r of mine) this.routines.delete(r.id);
    this.save();
  }

  /** Records that a scheduled time was dealt with. */
  markDue(id: string, at: number): void {
    const r = this.routines.get(id);
    if (!r || r.lastDueAt >= at) return;
    this.routines.set(id, { ...r, lastDueAt: at });
    this.save();
  }

  /** Records a run the routine started. */
  markRun(id: string, run: { at: number; trigger: RoutineTrigger; runId: string; late?: true }): void {
    const r = this.routines.get(id);
    if (!r) return;
    this.routines.set(id, { ...r, lastRun: run });
    this.save();
  }

  /** Whether `token` is this routine's webhook token, compared in constant time. */
  tokenMatches(id: string, token: string): boolean {
    const r = this.routines.get(id);
    if (!r?.webhook) return false;
    const saved = this.secrets.get(tokenAccount(id));
    if (saved === undefined) return false;
    const a = Buffer.from(saved);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  webhookPort(): number | undefined {
    return this.port;
  }

  setWebhookPort(port: number): void {
    if (this.port === port) return;
    this.port = port;
    this.save();
  }

  /** A routine for the app: in words, when it next runs, and its webhook URL when the webhooks are listening. */
  view(r: Routine, webhookBase?: string): PublicRoutine {
    const { lastDueAt, ...rest } = r;
    const parsed = r.schedule ? parseSchedule(r.schedule) : undefined;
    const next = parsed?.ok && !r.paused ? nextRun(parsed.schedule, Math.max(lastDueAt, this.now())) : undefined;
    const token = r.webhook && webhookBase ? this.secrets.get(tokenAccount(r.id)) : undefined;
    return {
      ...rest,
      ...(parsed?.ok ? { scheduleText: describeSchedule(parsed.schedule) } : {}),
      ...(next !== undefined ? { nextRunAt: next } : {}),
      ...(token ? { webhookUrl: `${webhookBase}/hooks/${r.id}/${token}` } : {}),
    };
  }

  private newToken(id: string): void {
    this.secrets.set(tokenAccount(id), randomBytes(24).toString("base64url"));
  }

  private dropToken(id: string): void {
    this.secrets.delete(tokenAccount(id));
  }

  private save(): void {
    const data: SavedFile = { ...(this.port ? { webhookPort: this.port } : {}), routines: this.list() };
    // Written whole and swapped in, so a crash mid-write can't leave half a file.
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(data, null, 2));
    renameSync(temp, this.file);
  }
}

function cleanName(v: unknown): string {
  const name = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (name === "") throw new RoutineError("Give the routine a name.");
  if (name.length > MAX_ROUTINE_NAME)
    throw new RoutineError(`A routine's name can be ${MAX_ROUTINE_NAME} characters at most.`);
  return name;
}

function cleanPrompt(v: unknown): string {
  const prompt = typeof v === "string" ? v.trim() : "";
  if (prompt === "") throw new RoutineError("Say what the routine should do.");
  if (prompt.length > MAX_ROUTINE_PROMPT) {
    throw new RoutineError(
      `What the routine does can be ${MAX_ROUTINE_PROMPT.toLocaleString("en-US")} characters at most.`,
    );
  }
  return prompt;
}

function cron(text: string): string {
  const parsed = parseSchedule(text);
  if (!parsed.ok) throw new RoutineError(parsed.error);
  return parsed.schedule.text;
}
