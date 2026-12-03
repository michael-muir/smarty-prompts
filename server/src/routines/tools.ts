// The routine tools (#33): a bot lists, creates, changes and deletes its own routines from chat, each change after the
// user approves a card. The run's RoutineAccess does the work.
import type { HostedTool } from "../hosted-tools.ts";
import type { EmailTrigger, NewRoutine, RoutineChange } from "../types.ts";

const NONE = "Routines aren't available in this run.";
const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const clip = (v: unknown, max = 60) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const SCHEDULE =
  "Five-field cron in the user's local time: minute hour day-of-month month day-of-week, like 0 9 * * 1-5 for " +
  "weekdays at 9:00. At most every 5 minutes.";

/** A string, a boolean or nothing; anything else is the error. */
function optional<T extends "string" | "boolean">(
  args: Record<string, unknown>,
  key: string,
  type: T,
): string | undefined {
  const v = args[key];
  return v === undefined || typeof v === type ? undefined : `Invalid input: ${key} must be a ${type}.`;
}

/** The email trigger's parameters (#281), flat: tools take plain values. */
const EMAIL_PARAMS = {
  email_mailbox: {
    type: "string",
    description:
      "Start when an email arrives in this connected mailbox (its address). The user connects mailboxes in " +
      "Settings › Mailboxes.",
  },
  email_from: {
    type: "string",
    description:
      "With email_mailbox, required: who the email must be from, comma-separated addresses or whole domains like " +
      "@example.com.",
  },
  email_subject: { type: "string", description: "Only emails whose subject contains this text." },
  email_save_attachments: {
    type: "boolean",
    description: "Save the email's attachments to your workspace before the run (default false).",
  },
} as const;

/** The email trigger from a tool's arguments: none, the trigger (its mailbox by address), or what's wrong. */
function emailFrom(args: Record<string, unknown>): EmailTrigger | undefined | string {
  const bad =
    optional(args, "email_mailbox", "string") ??
    optional(args, "email_from", "string") ??
    optional(args, "email_subject", "string") ??
    optional(args, "email_save_attachments", "boolean");
  if (bad) return bad;
  const mailbox = str(args.email_mailbox);
  if (!mailbox) {
    return args.email_from !== undefined || args.email_subject !== undefined
      ? "Invalid input: give email_mailbox with the email filters."
      : undefined;
  }
  const from = String(args.email_from ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (from.length === 0) return "Invalid input: email_from is required: who the email must be from.";
  const subject = str(args.email_subject);
  return {
    mailboxId: mailbox,
    from,
    ...(subject ? { subjectContains: subject } : {}),
    ...(args.email_save_attachments === true ? { saveAttachments: true } : {}),
  };
}

export const ROUTINE_TOOLS: readonly HostedTool[] = [
  {
    name: "list_routines",
    description: () =>
      "List your routines: tasks you do by yourself on a schedule, when the user's script calls a webhook, or when " +
      "an email arrives. For each: name, id, schedule, next run, paused, webhook, email trigger and last run.",
    params: {},
    summary: () => "Checking your routines",
    offered: (a) => a.routines !== undefined,
    call: async (_args, a) => (a.routines ? { ok: true, text: a.routines.list() } : { ok: false, text: NONE }),
  },
  {
    name: "create_routine",
    description: () =>
      "Create a routine: a task you'll do by yourself on a schedule, when a script on the user's computer calls " +
      "its webhook, or when an email from given senders arrives in a connected mailbox. Each run starts in your " +
      "chat with the prompt as its message. The user approves it on a card first. Use it when the user asks for " +
      "something to happen regularly, later, or when mail comes.",
    params: {
      name: {
        type: "string",
        description: "A short name, like Morning summary (60 characters at most).",
        required: true,
      },
      prompt: {
        type: "string",
        description: "What to do each time, written as a message to yourself, complete enough to act on alone.",
        required: true,
      },
      schedule: { type: "string", description: `${SCHEDULE} Leave out for a webhook-only routine.` },
      webhook: { type: "boolean", description: "Give it a webhook on the user's computer (default false)." },
      ...EMAIL_PARAMS,
    },
    summary: (i) => `Creating the routine ${clip(i.name)}`,
    offered: (a) => a.routines !== undefined,
    call: async (args, a, signal) => {
      if (!a.routines) return { ok: false, text: NONE };
      const name = str(args.name);
      const prompt = str(args.prompt);
      if (!name || !prompt) return { ok: false, text: "Invalid input: name and prompt are required." };
      const bad = optional(args, "schedule", "string") ?? optional(args, "webhook", "boolean");
      if (bad) return { ok: false, text: bad };
      const email = emailFrom(args);
      if (typeof email === "string") return { ok: false, text: email };
      const schedule = str(args.schedule);
      if (!schedule && args.webhook !== true && !email) {
        return {
          ok: false,
          text: "Invalid input: give a schedule, webhook: true or email_mailbox, or the routine would never run.",
        };
      }
      const input: NewRoutine = {
        name,
        prompt,
        ...(schedule ? { schedule } : {}),
        ...(args.webhook === true ? { webhook: true } : {}),
        ...(email ? { email } : {}),
      };
      return a.routines.create(input, { signal, requestApproval: a.requestApproval });
    },
  },
  {
    name: "update_routine",
    description: () =>
      'Change one of your routines: its name, prompt, schedule ("" removes it), webhook, email trigger (all its ' +
      "email_ fields together), or pause and resume it. The user approves the change on a card first.",
    params: {
      routine: { type: "string", description: "The routine's name or id (from list_routines).", required: true },
      name: { type: "string", description: "A new name." },
      prompt: { type: "string", description: "What to do each time, from now on." },
      schedule: { type: "string", description: `${SCHEDULE} "" removes the schedule.` },
      webhook: { type: "boolean", description: "Turn its webhook on (a new URL) or off." },
      paused: { type: "boolean", description: "Pause it (true) or resume it (false)." },
      ...EMAIL_PARAMS,
      remove_email: { type: "boolean", description: "true removes its email trigger." },
    },
    summary: (i) => `Changing the routine ${clip(i.routine)}`,
    offered: (a) => a.routines !== undefined,
    call: async (args, a, signal) => {
      if (!a.routines) return { ok: false, text: NONE };
      const ref = str(args.routine);
      if (!ref) return { ok: false, text: "Invalid input: routine is required." };
      const bad =
        optional(args, "name", "string") ??
        optional(args, "prompt", "string") ??
        optional(args, "schedule", "string") ??
        optional(args, "webhook", "boolean") ??
        optional(args, "paused", "boolean") ??
        optional(args, "remove_email", "boolean");
      if (bad) return { ok: false, text: bad };
      const email = emailFrom(args);
      if (typeof email === "string") return { ok: false, text: email };
      if (email && args.remove_email === true) {
        return { ok: false, text: "Invalid input: give email_ fields or remove_email, not both." };
      }
      const change: RoutineChange = {};
      if (email) change.email = email;
      if (args.remove_email === true) change.email = null;
      if (typeof args.name === "string") change.name = args.name;
      if (typeof args.prompt === "string") change.prompt = args.prompt;
      if (typeof args.schedule === "string") change.schedule = args.schedule.trim() === "" ? null : args.schedule;
      if (typeof args.webhook === "boolean") change.webhook = args.webhook;
      if (typeof args.paused === "boolean") change.paused = args.paused;
      return a.routines.update(ref, change, { signal, requestApproval: a.requestApproval });
    },
  },
  {
    name: "delete_routine",
    description: () => "Delete one of your routines. The user approves it on a card first.",
    params: {
      routine: { type: "string", description: "The routine's name or id (from list_routines).", required: true },
    },
    summary: (i) => `Deleting the routine ${clip(i.routine)}`,
    offered: (a) => a.routines !== undefined,
    call: async (args, a, signal) => {
      if (!a.routines) return { ok: false, text: NONE };
      const ref = str(args.routine);
      if (!ref) return { ok: false, text: "Invalid input: routine is required." };
      return a.routines.remove(ref, { signal, requestApproval: a.requestApproval });
    },
  },
];
