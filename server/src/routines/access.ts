// A run's view of its own bot's routines (#33), for the routine tools: answers in text for the model, each change after
// the user approves a card. No webhook URL or token ever goes into an answer.
import type { EmailTrigger, NewRoutine, Routine, RoutineAccess, RoutineChange, RoutineToolOpts } from "../types.ts";
import { describeSchedule, parseSchedule } from "./schedule.ts";
import { RoutineError, type RoutineStore } from "./store.ts";

const when = (ms: number) => new Date(ms).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/** A connected mailbox, as the routine tools name it (#281). */
export interface MailboxRef {
  id: string;
  address: string;
}

/** An email trigger in words: who from, which mailbox, which subject. */
export function emailWords(e: EmailTrigger, mailboxes: readonly MailboxRef[] = []): string {
  const box = mailboxes.find((m) => m.id === e.mailboxId)?.address ?? "a mailbox that isn't connected any more";
  const subject = e.subjectContains ? ` with "${clip(e.subjectContains, 60)}" in the subject` : "";
  const files = e.saveAttachments ? ", saving its attachments" : "";
  return `When an email from ${e.from.join(", ")} arrives in ${box}${subject}${files}`;
}

/** One routine in words, as list_routines and the change tools say it. */
export function routineLine(r: Routine, nextRunAt: number | undefined, mailboxes: readonly MailboxRef[] = []): string {
  const parsed = r.schedule ? parseSchedule(r.schedule) : undefined;
  const schedule = parsed?.ok ? `${describeSchedule(parsed.schedule)} (cron ${parsed.schedule.text})` : "no schedule";
  const parts = [
    `- ${r.name} (id ${r.id}): ${schedule}`,
    r.paused ? "paused" : nextRunAt !== undefined ? `next run ${when(nextRunAt)}` : undefined,
    r.webhook ? "webhook on" : undefined,
    r.email ? lower(emailWords(r.email, mailboxes)) : undefined,
    r.lastRun ? `last ran ${when(r.lastRun.at)} (${r.lastRun.trigger}${r.lastRun.late ? ", late" : ""})` : "never run",
  ];
  return `${parts.filter(Boolean).join("; ")}\n  Does: ${r.prompt}`;
}

const WEBHOOK_NOTE =
  "Its webhook is on. The user can copy its URL from the Routines section of your panel; it works only on this computer.";

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const describeChange = (c: RoutineChange, mailboxes: readonly MailboxRef[]): string =>
  [
    c.name !== undefined ? `name "${c.name}"` : undefined,
    c.prompt !== undefined ? `task: ${clip(c.prompt)}` : undefined,
    c.schedule === null || c.schedule === ""
      ? "no schedule"
      : c.schedule !== undefined
        ? scheduleWords(c.schedule)
        : undefined,
    c.webhook !== undefined ? (c.webhook ? "webhook on" : "webhook off") : undefined,
    c.paused !== undefined ? (c.paused ? "paused" : "running again") : undefined,
    c.email === null ? "no email trigger" : c.email ? lower(emailWords(c.email, mailboxes)) : undefined,
  ]
    .filter(Boolean)
    .join(", ");

function scheduleWords(cron: string): string {
  const parsed = parseSchedule(cron);
  return parsed.ok ? describeSchedule(parsed.schedule) : cron;
}

function clip(text: string, max = 200): string {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const denied = (decision: { allow: false; reason: string }) =>
  ({ ok: false, text: `The user said no: ${decision.reason} Nothing was changed.` }) as const;

/**
 * A bot's routines for its tools. `mailboxes` lists the connected mailboxes (#281): an email trigger from a tool names
 * its mailbox by address or id in `mailboxId`, and this turns it into the id.
 */
export function routineAccess(
  store: RoutineStore,
  botId: string,
  mailboxes: () => readonly MailboxRef[] = () => [],
): RoutineAccess {
  const next = (r: Routine) => store.view(r).nextRunAt;
  const line = (r: Routine) => routineLine(r, next(r), mailboxes());
  /** The trigger with its mailbox as an id, or what to tell the bot. */
  const resolve = (e: EmailTrigger): EmailTrigger | { ok: false; text: string } => {
    const all = mailboxes();
    const ref = String(e.mailboxId ?? "")
      .trim()
      .toLowerCase();
    const box = all.find((m) => m.id === e.mailboxId) ?? all.find((m) => m.address.toLowerCase() === ref);
    if (box) return { ...e, mailboxId: box.id };
    const names = all.map((m) => m.address).join(", ");
    return {
      ok: false,
      text: names
        ? `Error: "${clip(String(e.mailboxId ?? ""), 60)}" isn't a connected mailbox. Connected: ${names}.`
        : "Error: no mailbox is connected. The user can connect one in Settings › Mailboxes.",
    };
  };

  return {
    list: () => {
      const mine = store.list(botId);
      if (mine.length === 0) return "You have no routines yet.";
      return mine.map(line).join("\n");
    },

    create: async (given: NewRoutine, opts: RoutineToolOpts) => {
      let input = given;
      if (given.email) {
        const email = resolve(given.email);
        if ("ok" in email) return email;
        input = { ...given, email };
      }
      // Checked whole before the card, so the user isn't asked about something that would be refused.
      const problem = check(() => store.checkNew(botId, input));
      if (problem) return problem;
      const starts = upper(
        [
          input.schedule ? scheduleWords(input.schedule) : undefined,
          input.webhook ? (input.schedule ? "from its webhook" : "when its webhook is called") : undefined,
          input.email ? lower(emailWords(input.email, mailboxes())) : undefined,
        ]
          .filter(Boolean)
          .join(", and "),
      );
      const decision = await opts.requestApproval(
        {
          tool: "create_routine",
          summary: `Create the routine "${clip(input.name, 60)}"? ${starts}: ${clip(input.prompt)}`,
          input: { ...input },
        },
        opts.signal,
      );
      if (!decision.allow) return denied(decision);
      return attempt(() => {
        const r = store.create(botId, input);
        return `Created.\n${line(r)}${r.webhook ? `\n${WEBHOOK_NOTE}` : ""}`;
      });
    },

    update: async (ref: string, given: RoutineChange, opts: RoutineToolOpts) => {
      const r = store.find(botId, ref);
      if (!r) return { ok: false, text: notFound(ref, store.list(botId)) };
      let change = given;
      if (given.email) {
        const email = resolve(given.email);
        if ("ok" in email) return email;
        change = { ...given, email };
      }
      const what = describeChange(change, mailboxes());
      if (what === "")
        return { ok: false, text: "Nothing to change: give a name, prompt, schedule, webhook, email or paused." };
      const problem = check(() => store.checkChange(r.id, change));
      if (problem) return problem;
      const decision = await opts.requestApproval(
        {
          tool: "update_routine",
          summary: `Change the routine "${r.name}"? ${what}`,
          input: { routine: r.id, ...change },
        },
        opts.signal,
      );
      if (!decision.allow) return denied(decision);
      return attempt(() => {
        const updated = store.update(r.id, change);
        const note = updated.webhook && !r.webhook ? `\n${WEBHOOK_NOTE}` : "";
        return `Changed.\n${line(updated)}${note}`;
      });
    },

    remove: async (ref: string, opts: RoutineToolOpts) => {
      const r = store.find(botId, ref);
      if (!r) return { ok: false, text: notFound(ref, store.list(botId)) };
      const decision = await opts.requestApproval(
        { tool: "delete_routine", summary: `Delete the routine "${r.name}"?`, input: { routine: r.id } },
        opts.signal,
      );
      if (!decision.allow) return denied(decision);
      return attempt(() => {
        store.remove(r.id);
        return `Deleted the routine "${r.name}".`;
      });
    },
  };
}

function notFound(ref: string, mine: Routine[]): string {
  const names = mine.map((r) => `"${r.name}"`).join(", ");
  return `You have no routine called "${clip(ref, 60)}".${names ? ` Yours: ${names}.` : " You have none yet."}`;
}

function check(fn: () => void): { ok: false; text: string } | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof RoutineError) return { ok: false, text: `Error: ${err.message}` };
    throw err;
  }
}

function attempt(fn: () => string): { ok: boolean; text: string } {
  try {
    return { ok: true, text: fn() };
  } catch (err) {
    if (err instanceof RoutineError) return { ok: false, text: `Error: ${err.message}` };
    console.error("A routine change failed:", err);
    return { ok: false, text: `Error: ${err instanceof Error ? err.message : String(err)}` };
  }
}
