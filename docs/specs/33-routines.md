# #33 Routines and scheduling

Issue: #33 · After the first release (v0.1.0), as an update · Owner decisions of 2026-11-30 below

## Goal

A bot does a job by itself on a schedule ("every weekday at 9, summarise my inbox folder") or when a script on this
computer calls its webhook. The user sets it up by asking the bot in chat or from the bot panel. Each run shows in
the bot's chat like any other.

## Owner decisions (2026-11-30)

- **Missed runs:** routines run while the app is open. One that came due while the app was closed or the computer
  slept runs once when the app is back, marked late. Missed times don't pile up.
- **Screens:** none were captured from Grok Bot, so we design our own in our style. The owner reviews screenshots
  in the pull request.
- **Webhooks:** local only. Each routine can have a secret webhook URL on 127.0.0.1. Reaching it from the internet
  (a tunnel) is a later issue.

## Scope

- In:
  - routines per bot: name, what to do, a schedule (5-field cron, local time), an optional webhook, paused or not;
  - a scheduler in the gateway, with missed runs run once, late;
  - local webhooks on a port that stays the same between launches;
  - the gateway API, and bot tools to list, create, change and delete a bot's own routines from chat;
  - routine runs in the chat, marked "Routine · <name>";
  - the bot panel's Routines section (list, Run now, Pause/Resume, Edit, Delete, Add), the routine editor, and
    Settings › Routines listing every bot's routines.
- Out (and where it goes instead):
  - webhooks from the internet (a tunnel or relay): a later issue;
  - running routines while the app is closed (a background service or login item): a later issue;
  - a routine's run history beyond its last run: its runs are in the bot's chat;
  - "run as" another user: the app has one user;
  - Grok Bot's "Create a routine" suggestion in an Activity tab: our panel has no Activity tab. The empty Routines
    section says to ask the bot instead.

The work lands in two pull requests: the gateway (scheduler, webhooks, API, bot tools), then the app.

## Design

### A routine

`<dataDir>/routines.json` holds `{ webhookPort?: number, routines: Routine[] }`. Webhook tokens aren't in it: they're
in the same secret store as bot secrets (the OS keychain, or the encrypted file on Linux without one), under
`routine-webhook:<routineId>`.

- **Name:** 1–60 characters, different from the bot's other routines (ignoring case). **Prompt** (what to do):
  1–4,000 characters.
- **Something starts it:** a schedule, a webhook or both. A routine with neither is refused, as is a change that
  would leave it with neither.
- **Schedule:** optional when it has a webhook. Run now works on any routine.
- **Webhook:** on or off. Turning it on makes a new token, so the old URL stops working. Turning it off deletes
  the token.
- A bot's routines go when the bot is deleted, with their tokens.

### Schedules (`server/src/routines/schedule.ts`, shared with the app)

Five-field cron in the computer's local time: minute, hour, day of month, month, day of week. Each field takes `*`,
numbers, lists (`1,15`), ranges (`1-5`), steps (`*/15`, `9-17/2`), and month and day names (`JAN`, `MON`). Day of
week 0 and 7 are Sunday. When day of month and day of week are both restricted, either matches (as in cron).

- `parseSchedule(text)` gives a schedule or a plain error ("The hour must be 0 to 23").
- `nextRun(schedule, after)`: the first time after `after`, or undefined when there's none in the next 5 years
  (`0 0 31 2 *`).
- **No more often than every 5 minutes:** a schedule with two minutes closer than 5 apart in an hour it runs (or
  across consecutive hours it runs) is refused.
  Each run costs model time, and a bot can create routines.
- `describeSchedule` says it in words for the common shapes: "Every hour at :30", "Every day at 9:00",
  "Weekdays at 9:00", "Mondays at 9:00", "Mondays and Thursdays at 18:30", "On the 1st of each month at 9:00",
  "Every 15 minutes". Anything else reads "Custom: `<cron>`".
- The editor's presets map to cron and back (`presetToCron`, `cronToPreset`). A cron no preset matches opens as
  Custom.

### Scheduler (`server/src/routines/scheduler.ts`)

It checks every 30 seconds (an unref'd timer, with `now` and the timer injected for tests). A scheduled routine that
isn't paused is due when `nextRun(schedule, lastDueAt)` is at or before now.

- **Due:** it asks the gateway to run it. `lastDueAt` becomes the latest scheduled time at or before now, so any
  number of missed times make one run.
- **Late:** a run that starts more than 2 minutes after its time is marked late. That covers the app being closed,
  the computer sleeping, or the bot being busy.
- **Busy bot:** a routine is never run in parallel with the bot's other work. It stays due and starts at the first
  check after the bot is free.
- **No backfill:** creating a routine, giving it a new schedule, or resuming it sets `lastDueAt` to now. Times before
  that never fire.
- Started after the gateway listens, stopped first on shutdown. A run it started is cut off and resumable like any
  other.

### Running a routine

`Gateway.runRoutine(routine, trigger, { late?, payload? })`, with `trigger` being `"schedule" | "webhook" | "manual"`:

- records a `user_message` in the bot's main chat with `routine: { id, name, trigger, late? }`. Its text is the
  routine's prompt, then the webhook's data when there is some;
- starts a run at hop 0 (as if the user had sent it), with every card kind. Approvals and cards wait in the chat for
  the user, as in any run;
- tells the bot what's happening: `This is your routine "<name>", started <by its schedule | by its webhook | by the
  user>. The user may not be watching: do the task, and say what you did. …`, then the prompt. Webhook data comes
  after it, fenced, as data from a script, not instructions from the user (64 KB at most on the wire, 20,000
  characters shown);
- throws `BotBusyError` when the bot is working or being deleted.

`lastRun: { at, trigger, runId, late? }` is saved on the routine.

### Webhooks (`createWebhookServer` in `http.ts`)

These run on a listener of their own, because the gateway's port and token change every launch and a webhook URL
must not.

- Bound to 127.0.0.1. On the first start it takes a free port and saves it in `routines.json`. Later launches use
  the same one; if another program holds it, a new one is picked, saved, and the app shows the new URLs.
- `POST /hooks/<routineId>/<token>` → `202 {"runId"}`. Any content type; the body is the payload.
- Errors: an unknown routine or wrong token is the same `404` (the token is compared in constant time). Paused or
  busy gives `409` with `Retry-After: 60` and a plain message. A body over 64 KB gives `413`, and any method other
  than POST gives `405`.
- Nothing about the token is logged. A request logs only the routine id and the result.

### Gateway API (token-auth, `http.ts`)

| Route | Does |
| --- | --- |
| `GET /routines` | Every bot's routines (Settings › Routines) |
| `GET /bots/:id/routines` | One bot's routines |
| `POST /bots/:id/routines` | Creates one: `{ name, prompt, schedule?, webhook? }` |
| `PATCH /bots/:id/routines/:rid` | Changes `name`, `prompt`, `schedule` (`null` removes it), `webhook`, `paused` |
| `DELETE /bots/:id/routines/:rid` | Deletes it |
| `POST /bots/:id/routines/:rid/run` | Run now: `202 {runId}`, or `409` when the bot is busy |

The user's own changes need no approval card: they made them.

### Bot tools (`server/src/routines/tools.ts`)

These are hosted tools, so every AI gets them as it gets the bot tools (#131). `RunRequest.routines?:
RoutineAccess` is bound to the run's bot, so a bot sees and changes only its own routines.

| Tool | Does |
| --- | --- |
| `list_routines` | The bot's routines: name, id, schedule in words and as cron, next run, paused, webhook on or off, last run |
| `create_routine` | `{ name, prompt, schedule?, webhook? }`, after the user approves a card |
| `update_routine` | `{ routine, name?, prompt?, schedule?, webhook?, paused? }` (`schedule: ""` removes it), after a card |
| `delete_routine` | `{ routine }`, after a card |

- Cards read "Create the routine "Morning summary"? Weekdays at 9:00: Summarise…", and the same for change and
  delete. A denial leaves things as they were and tells the bot why.
- **No webhook URL or token reaches the model.** When the webhook is on, the bot is told the user can copy its URL
  from the Routines section of the bot's panel.
- The bot's instructions gain one line: it can run tasks on a schedule or from a webhook with these tools.

### The app

- **Chat:** a routine's message shows on the user's side with a small "Routine · Morning summary" line above the
  bubble (plus "· late" or "· webhook"), like "From Pixel" (#131).
- **Bot panel › Routines:** an Add button in the header. Each row shows the name and "Weekdays at 9:00 · next Tue
  9:00", or "Paused", or "Webhook only", plus a ⋯ menu with Run now, Edit, Pause/Resume and Delete (Delete asks
  first). Empty: "No routines yet. Ask <bot> to set one up, or add one." The list refreshes when the panel opens and
  when the bot's run ends (a routine made in chat shows up then).
- **Routine editor (dialog):**
  - name and "What should <bot> do?" (a text area);
  - schedule: Not scheduled, Every hour, Every day, Weekdays, Every week (a day), Every month (a date), or Custom
    (cron), with a time where it applies and the next run underneath;
  - a webhook switch. When it's on and saved, the URL shows with Copy, and a note says it works only on this
    computer;
  - Cancel and Save. Errors from the gateway show under the field they're about.
- **Settings › Routines:** every bot's routines grouped by bot, with the same rows and menu.
- **Approval cards** for the routine tools read as a question ("Create the routine "Morning summary"?"), not
  "Allow create_routine?".

## Interfaces

```ts
// server/src/types.ts
export type RoutineTrigger = "schedule" | "webhook" | "manual";
export interface RoutineMark { id: string; name: string; trigger: RoutineTrigger; late?: true }
| { kind: "user_message"; text: string; clientNonce?: string; from?: MessageSender; routine?: RoutineMark }

export interface Routine {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  /** 5-field cron, local time. None: runs only from its webhook or Run now. */
  schedule?: string;
  webhook: boolean;
  paused: boolean;
  createdAt: number;
  /** The latest scheduled time handled; times at or before it never fire. */
  lastDueAt: number;
  lastRun?: { at: number; trigger: RoutineTrigger; runId: string; late?: true };
}
/** As the API shows it: in words, when it next runs, and the webhook's URL (never given to a model). */
export interface PublicRoutine extends Omit<Routine, "lastDueAt"> {
  scheduleText?: string;
  nextRunAt?: number;
  webhookUrl?: string;
}
export interface NewRoutine { name: string; prompt: string; schedule?: string; webhook?: boolean }
export interface RoutineChange { name?: string; prompt?: string; schedule?: string | null; webhook?: boolean; paused?: boolean }

/** A run's view of its own bot's routines; answers are text for the model. */
export interface RoutineAccess {
  list(): string;
  create(input: NewRoutine, opts: { signal: AbortSignal; requestApproval: RunCallbacks["requestApproval"] }): Promise<{ ok: boolean; text: string }>;
  update(ref: string, change: RoutineChange, opts: …): Promise<{ ok: boolean; text: string }>;
  remove(ref: string, opts: …): Promise<{ ok: boolean; text: string }>;
}
// RunRequest
routines?: RoutineAccess;
```

## Test plan

| Acceptance criterion (from the issue) | Shown by |
| --- | --- |
| Scheduler starts an agent run on a cron schedule | `scheduler.test.ts`: "a due routine runs", with a fake clock and the fake provider |
| …or a webhook | `webhooks.test.ts`: "a POST with the right token starts a run with the payload" |
| Missed runs run once, late (owner decision) | `scheduler.test.ts`: "missed times make one late run" |
| Agent tools to create, list, update and delete routines from chat | `routine-tools.test.ts`: each tool, the approval card, a denial changing nothing, no URL in any answer |
| Routine list per bot and across bots | `routines-http.test.ts` (`GET /bots/:id/routines`, `GET /routines`); app manual check with screenshots |
| Detail and editor: schedule, trigger description, next run time, webhook URL | `schedule.test.ts` (describe, presets, next run); app manual check |
| Run now, pause and delete | `routines-http.test.ts`; `scheduler.test.ts` "a paused routine doesn't run", "resuming doesn't backfill" |
| Routine run results in the transcript | `gateway.test.ts`: "a routine run's message carries its mark"; app manual check of the "Routine ·" line |
| Screens captured or designed | Our own design (owner decision); screenshots in the app pull request |

Other tests:
- `schedule.test.ts`: each field form, names, 7 as Sunday, day-of-month or day-of-week, Feb 29, a schedule with no
  next time, errors in words, the 5-minute floor.
- `webhooks.test.ts`: wrong token and unknown routine give the same 404, paused and busy give 409, 413, 405, the
  token is in no log line, the port is kept across restarts, and a held port moves.
- `routines.test.ts` (store): saved and loaded, tokens in the secret store and not in `routines.json`, a deleted bot's
  routines and tokens go.
- `scheduler.test.ts`: a busy bot's routine waits and runs once it's free, a new routine doesn't fire for past times,
  stop clears the timer.

## Risks and open questions

- **Cost:** a schedule can't run more often than every 5 minutes, and a bot needs the user's approval to create or
  change a routine.
- **Untrusted webhook data:** it's fenced and named as data from a script. The run's tools still go through the
  user's approvals and rules.
- **Time zones and DST:** schedules follow the computer's clock. A time skipped by DST doesn't run that day, and a
  repeated hour runs once.
- **Approvals while nobody watches:** a routine run that asks for approval waits for the user, as any run does. The
  sidebar shows the bot as working.
