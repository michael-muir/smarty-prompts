// Routines saved to <dataDir>/routines.json (#33), with each webhook's token in the secret store (never in the file).
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretStore } from "../secrets.ts";
import type {
  EmailTrigger,
  NewRoutine,
  PublicRoutine,
  Routine,
  RoutineChange,
  RoutineEmail,
  RoutineEvent,
  RoutineTrigger,
} from "../types.ts";
import { describeSchedule, nextRun, parseSchedule } from "./schedule.ts";

export const MAX_ROUTINE_NAME = 60;
export const MAX_ROUTINE_PROMPT = 4000;
export const MAX_SENDERS = 20;
export const MAX_SUBJECT_FILTER = 200;
/** How many events a routine keeps in its history. */
export const MAX_HISTORY = 20;
const SENDER = /^([^\s@]+)?@[^\s@]+\.[^\s@]+$/;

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
  /** Whether a mailbox is connected (#280); without it, no email trigger can be set. */
  private mailboxOk: ((id: string) => boolean) | undefined;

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

  /** Lets email triggers name the connected mailboxes (#281). */
  useMailboxes(isConnected: (id: string) => boolean): void {
    this.mailboxOk = isConnected;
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

  /** The routine `input` would make, checked (RoutineError says what's wrong). Nothing is saved. */
  checkNew(botId: string, input: NewRoutine): Routine {
    const name = cleanName(input.name);
    const prompt = cleanPrompt(input.prompt);
    const schedule = input.schedule === undefined || input.schedule.trim() === "" ? undefined : cron(input.schedule);
    const email = input.email === undefined ? undefined : this.cleanEmail(input.email);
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
      ...(email ? { email, emailSince: now } : {}),
      ...(input.forTeam ? { forTeam: true as const } : {}),
    };
    this.checkWhole(routine);
    return routine;
  }

  /** The routine as `change` would leave it, checked (RoutineError says what's wrong). Nothing is saved. */
  checkChange(id: string, change: RoutineChange): Routine {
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
      if (routine.paused && !change.paused) {
        next.lastDueAt = now;
        if (next.email) next.emailSince = now;
      }
      next.paused = change.paused;
    }
    if (change.webhook !== undefined) next.webhook = change.webhook;
    if (change.email === null) {
      delete next.email;
      delete next.emailSince;
    } else if (change.email !== undefined) {
      // A new or changed trigger starts from now: mail already there doesn't fire.
      next.email = this.cleanEmail(change.email);
      next.emailSince = now;
    }
    if (change.roles === null) delete next.roles;
    else if (change.roles !== undefined) next.roles = change.roles;
    this.checkWhole(next);
    return next;
  }

  create(botId: string, input: NewRoutine): Routine {
    const routine = this.checkNew(botId, input);
    if (routine.webhook) this.newToken(routine.id);
    this.routines.set(routine.id, routine);
    this.save();
    return routine;
  }

  update(id: string, change: RoutineChange): Routine {
    const before = this.routines.get(id);
    const next = this.checkChange(id, change);
    if (before && next.webhook !== before.webhook) {
      if (next.webhook) this.newToken(id);
      else this.dropToken(id);
    }
    this.routines.set(id, next);
    this.save();
    return next;
  }

  /** Deletes a routine. Its token goes too; one the keychain won't drop is logged, and can't be used without it. */
  remove(id: string): void {
    const routine = this.routines.get(id);
    if (!routine) throw new RoutineError("There's no such routine.");
    this.routines.delete(id);
    this.save();
    if (routine.webhook) this.dropTokenQuietly(id);
  }

  /** Rules about the routine as a whole: something must start it, and a bot's routines have different names. */
  private checkWhole(r: Routine): void {
    if (!r.schedule && !r.webhook && !r.email) {
      throw new RoutineError("Give the routine a schedule, a webhook or an email trigger, or it would never run.");
    }
    const lower = r.name.toLowerCase();
    if (this.list(r.botId).some((o) => o.id !== r.id && o.name.toLowerCase() === lower)) {
      throw new RoutineError(`There's already a routine called "${r.name}". Pick another name.`);
    }
  }

  /** A deleted bot's routines go with it, tokens and all. */
  removeBot(botId: string): void {
    const mine = this.list(botId);
    if (mine.length === 0) return;
    for (const r of mine) this.routines.delete(r.id);
    this.save();
    for (const r of mine) if (r.webhook) this.dropTokenQuietly(r.id);
  }

  /** Records that a scheduled time was dealt with. */
  markDue(id: string, at: number): void {
    const r = this.routines.get(id);
    if (!r || r.lastDueAt >= at) return;
    this.routines.set(id, { ...r, lastDueAt: at });
    this.save();
  }

  /** Records a run the routine started. */
  markRun(
    id: string,
    run: { at: number; trigger: RoutineTrigger; runId: string; late?: true; email?: RoutineEmail },
  ): void {
    const r = this.routines.get(id);
    if (!r) return;
    const { email, ...last } = run;
    this.routines.set(id, { ...r, lastRun: last, history: withEvent(r, { ...last, ...(email ? { email } : {}) }) });
    this.save();
  }

  /**
   * Records the resume of a routine's run a restart cut off (#371): a `resumed` event with the cut run's trigger, and
   * the resumed run as the routine's last. False when no event has `resumes` as its run (not this routine's).
   */
  markResumed(id: string, run: { at: number; runId: string; resumes: string }): boolean {
    const r = this.routines.get(id);
    const cut = r?.history?.find((e) => e.runId === run.resumes);
    if (!r || !cut) return false;
    const event: RoutineEvent = {
      at: run.at,
      trigger: cut.trigger,
      runId: run.runId,
      resumed: true,
      resumes: run.resumes,
      ...(cut.email ? { email: cut.email } : {}),
    };
    this.routines.set(id, {
      ...r,
      lastRun: { at: run.at, trigger: cut.trigger, runId: run.runId },
      history: withEvent(r, event),
    });
    this.save();
    return true;
  }

  /** Records how a routine's run ended (#371), on the history event with its run id; any routine, none if no event. */
  markOutcome(runId: string, outcome: NonNullable<RoutineEvent["outcome"]>): void {
    for (const r of this.routines.values()) {
      if (!r.history?.some((e) => e.runId === runId)) continue;
      this.routines.set(r.id, { ...r, history: r.history.map((e) => (e.runId === runId ? { ...e, outcome } : e)) });
      this.save();
      return;
    }
  }

  /** Records an email the routine skipped (#281). */
  markSkipped(id: string, event: RoutineEvent): void {
    const r = this.routines.get(id);
    if (!r) return;
    this.routines.set(id, { ...r, history: withEvent(r, event) });
    this.save();
  }

  /** An email trigger, checked: a connected mailbox and at least one sender. */
  private cleanEmail(v: EmailTrigger): EmailTrigger {
    if (typeof v !== "object" || v === null) throw new RoutineError("The email trigger must be an object.");
    const mailboxId = typeof v.mailboxId === "string" ? v.mailboxId : "";
    if (!mailboxId || !this.mailboxOk?.(mailboxId)) {
      throw new RoutineError("Pick a connected mailbox for the email trigger (Settings › Mailboxes).");
    }
    if (!Array.isArray(v.from)) throw new RoutineError("Senders are a list of addresses.");
    const from: string[] = [];
    for (const raw of v.from) {
      const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (s === "") continue;
      if (!SENDER.test(s) || s.length > 254) {
        throw new RoutineError(`"${s.slice(0, 60)}" isn't an email address or a domain like @example.com.`);
      }
      if (!from.includes(s)) from.push(s);
    }
    if (from.length === 0) {
      throw new RoutineError("Give at least one sender: an address, or a domain like @example.com.");
    }
    if (from.length > MAX_SENDERS) throw new RoutineError(`An email trigger has ${MAX_SENDERS} senders at most.`);
    const subject = typeof v.subjectContains === "string" ? v.subjectContains.trim() : "";
    if (subject.length > MAX_SUBJECT_FILTER) {
      throw new RoutineError(`The subject filter is ${MAX_SUBJECT_FILTER} characters at most.`);
    }
    return {
      mailboxId,
      from,
      ...(subject ? { subjectContains: subject } : {}),
      ...(v.saveAttachments === true ? { saveAttachments: true } : {}),
    };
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

  /** For a routine that's gone: its token can't be used without it, so a failure is only logged. */
  private dropTokenQuietly(id: string): void {
    try {
      this.dropToken(id);
    } catch (err) {
      console.warn(`Couldn't remove routine ${id}'s webhook token:`, err instanceof Error ? err.message : err);
    }
  }

  private save(): void {
    const data: SavedFile = { ...(this.port ? { webhookPort: this.port } : {}), routines: this.list() };
    // Written whole and swapped in, so a crash mid-write can't leave half a file.
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(data, null, 2));
    renameSync(temp, this.file);
  }
}

/** The routine's history with `event` first, cut to MAX_HISTORY. */
function withEvent(r: Routine, event: RoutineEvent): RoutineEvent[] {
  return [event, ...(r.history ?? [])].slice(0, MAX_HISTORY);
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
