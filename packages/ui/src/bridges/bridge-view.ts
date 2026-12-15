// Settings › Bridges (issue 326), the parts without React: each app's token fields, the add form's checks and what it
// sends, a bridge's status line, the allow list's parsing, link lines, and where a bot is bridged.
import {
  BRIDGE_KINDS,
  type BridgeApp,
  type BridgeKind,
  type BridgeLink,
  type IgnoredMail,
  type NewBridge,
  type PublicBridge,
  type RecentChat,
  type TeamView,
} from "../../../contracts/src/index.ts";

export const BRIDGE_APPS: readonly BridgeKind[] = ["slack", "telegram", "discord", "teams"];

export const APP_NAMES: Readonly<Record<BridgeKind, string>> = {
  slack: "Slack",
  telegram: "Telegram",
  discord: "Discord",
  teams: "Microsoft Teams",
  whatsapp: "WhatsApp",
  matrix: "Matrix",
  signal: "Signal",
  email: "Email",
};

/** One token field. `name` is the secret's name the app's adapter asks for (issues 322 to 325). */
export interface SecretField {
  name: string;
  label: string;
  placeholder?: string;
  optional?: boolean;
  /** An id rather than a secret: shown as typed. */
  plain?: boolean;
}

export const SECRET_FIELDS: Readonly<Record<BridgeKind, readonly SecretField[]>> = {
  slack: [
    { name: "botToken", label: "Bot token", placeholder: "xoxb-…" },
    { name: "appToken", label: "App-level token (Socket Mode)", placeholder: "xapp-…" },
  ],
  telegram: [{ name: "botToken", label: "Bot token from BotFather", placeholder: "123456:ABC…" }],
  discord: [{ name: "botToken", label: "Bot token" }],
  teams: [
    { name: "appId", label: "Microsoft App ID", plain: true },
    { name: "appPassword", label: "Client secret" },
    { name: "tenantId", label: "Tenant ID", plain: true },
  ],
  // Phase 11 apps (issue 357) take their fields from GET /bridges/apps: see fieldsFor.
  whatsapp: [],
  matrix: [],
  signal: [],
  email: [],
};

/** Where each app shows a person's user id, for the allow list's hint. */
export const USER_ID_HINT: Readonly<Record<BridgeKind, string>> = {
  slack: "Slack member IDs, like U012AB3CD (a profile's ⋯ menu › Copy member ID).",
  telegram: "Telegram user IDs (numbers), like 123456789.",
  discord: "Discord user IDs, like 80351110224678912 (turn on Developer Mode, then Copy User ID).",
  teams: "Microsoft Entra object IDs, like 6f1c2e4a-… (Entra admin center › Users › the person › Object ID).",
  whatsapp: "Phone numbers with the country code, digits only, like 447700900123.",
  matrix: "Matrix user IDs, like @ada:matrix.org.",
  signal: "Phone numbers with the country code, like +447700900123.",
  email: "Email addresses, like ada@example.com, or a whole domain, like @example.com.",
};

/** Teams is the only app that calls the gateway: it needs more than a token. */
export const TEAMS_NOTE =
  "Teams needs an Azure Bot registration and this gateway reachable over HTTPS at GATEWAY_PUBLIC_URL. Set the bot's " +
  "messaging endpoint to <GATEWAY_PUBLIC_URL>/bridges/<id>/teams/messages once it's added.";

export const GUIDE_NOTE = "Step-by-step setup for each app is in the bridges guide (docs/bridges.md).";

/**
 * One field of the add form (issue 357): a secret (`secrets`) or a plain setting (`config`). `masked` ones are password
 * inputs, never shown again; Teams' IDs are secrets shown as typed.
 */
export interface FormField {
  name: string;
  label: string;
  secret: boolean;
  masked: boolean;
  required: boolean;
  hint?: string;
  placeholder?: string;
  /** The gateway fills a plain setting left empty with this. */
  default?: string;
}

/** The field WhatsApp's webhook handshake checks (issue 352): the dialog fills it with a fresh token to copy into Meta. */
export const VERIFY_TOKEN = "verifyToken";

/** Signal's "the server is secured" setting (issue 354): a checkbox here, "yes" when ticked. */
export const ALLOW_REMOTE = "allowRemote";
export const REMOTE_YES = "yes";
export const ALLOW_REMOTE_LABEL = "I've secured the Signal server myself";

/** A random verify token: 32 hex characters. */
export function newVerifyToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The add form's fields for an app: the hand-written ones for the Phase 10 apps, otherwise what the gateway declares
 * (GET /bridges/apps, issue 351). An app the gateway didn't list has none.
 */
export function fieldsFor(kind: BridgeKind, apps: readonly BridgeApp[] | undefined): FormField[] {
  const own = SECRET_FIELDS[kind];
  if (own.length > 0)
    return own.map((f) => ({
      name: f.name,
      label: f.label,
      secret: true,
      masked: f.plain !== true,
      required: f.optional !== true,
      ...(f.placeholder ? { placeholder: f.placeholder } : {}),
    }));
  const app = apps?.find((a) => a.kind === kind);
  return (app?.fields ?? []).map((f) => ({
    name: f.name,
    label: f.label,
    secret: f.secret,
    masked: f.secret && f.name !== VERIFY_TOKEN,
    required: f.required,
    ...(f.hint ? { hint: f.hint } : {}),
    ...(f.default ? { default: f.default, placeholder: f.default } : {}),
  }));
}

/** An app in the add dialog: offered, or listed but disabled with the gateway's reason. */
export interface OfferedApp {
  kind: BridgeKind;
  unavailable?: string;
}

/**
 * The apps the add dialog offers, in the apps' order: those the gateway lists, or the Phase 10 four when it couldn't
 * say (an older gateway, or the call failed).
 */
export function offeredApps(apps: readonly BridgeApp[] | undefined): OfferedApp[] {
  if (!apps) return BRIDGE_APPS.map((kind) => ({ kind }));
  return BRIDGE_KINDS.flatMap((kind) => {
    const app = apps.find((a) => a.kind === kind);
    if (!app) return [];
    return [app.unavailable ? { kind, unavailable: app.unavailable } : { kind }];
  });
}

/** Each newer app's limits in plain words (FR-MSG2-8), under its fields in the add dialog. */
export const APP_NOTES: Partial<Readonly<Record<BridgeKind, string>>> = {
  whatsapp:
    "WhatsApp can't edit messages, so each reply arrives whole, and approvals come as Approve and Deny buttons. Bots " +
    "can only write within 24 hours of a person's last message; after that, only your approved template goes out " +
    "and the reply waits until they write again. Once it's added, copy its webhook URL and this verify token into " +
    "your Meta app.",
  matrix:
    "Works in unencrypted rooms only: encrypted rooms show as not supported. Invite the bot's account to a room, " +
    "then approve by replying approve N or reacting ✅ or ❌.",
  signal:
    "Signal has no official bot API. This uses a spare number linked like a second device through your own " +
    "signal-cli server, and Signal may limit numbers that act like bots. Replies arrive whole; approve by replying " +
    "approve N.",
  email:
    "Mail to this address reaches the bot; everything else in the mailbox is left alone. Mail from anyone not on " +
    "the list stays unread and shows under Ignored email. The bot answers once it's done, in the same thread; " +
    "approve by replying approve N. Outlook can't reply from a plus alias, so give an Outlook bot a mailbox of its own.",
};

/** The email bridge's settings (issue 384), as its adapter declares them. */
export const EMAIL_MAILBOX = "mailboxId";
export const EMAIL_ALIAS = "alias";

/** The bot's address (issue 387): the mailbox's, with the alias as a plus tag. The gateway's `botAddress`, here to preview. */
export function emailAddress(mailboxAddress: string, alias?: string): string {
  const a = mailboxAddress.trim().toLowerCase();
  const tag = alias?.trim().toLowerCase().replace(/^\+/, "");
  if (!tag) return a;
  const at = a.lastIndexOf("@");
  return at < 0 ? a : `${a.slice(0, at)}+${tag}${a.slice(at)}`;
}

/** The bridge-wide link: every chat without its own goes to its bot (issue 384). */
export const ANY_CHAT = "*";

/**
 * An email bridge's links (issue 387): the `*` link that routes the address to a bot, and how many email threads have a
 * link of their own under it. Those are shown as a count, not listed.
 */
export function emailLinks(b: PublicBridge): { any?: BridgeLink; threads: number } {
  const any = b.links.find((l) => l.chatId === ANY_CHAT);
  const threads = b.links.filter((l) => l.chatId !== ANY_CHAT && l.threadId !== undefined).length;
  return any ? { any, threads } : { threads };
}

/** The links Settings lists: every one, except an email bridge's per-thread links (issue 387, issue 392). */
export function visibleLinks(b: PublicBridge): BridgeLink[] {
  if (b.kind !== "email") return b.links;
  return b.links.filter((l) => l.chatId === ANY_CHAT || l.threadId === undefined);
}

/** "All email to this address → Nova · 3 email threads". */
export function emailLinkText(b: PublicBridge, botName: (id: string) => string): string | undefined {
  const { any, threads } = emailLinks(b);
  if (!any) return undefined;
  const head = `All email to this address → ${botName(any.botId)}`;
  return threads > 0 ? `${head} · ${plural(threads, "email thread", "email threads")}` : head;
}

/** Why an email was ignored (issue 386), in plain words. */
export const IGNORED_REASONS: Readonly<Record<IgnoredMail["reason"], string>> = {
  "not-allowed": "Not on the allow list",
  "failed-auth": "Failed the sender check (SPF, DKIM or DMARC)",
  "auto-reply": "An automatic reply or mailing list",
  "too-many": "Too many in one thread this hour",
};

/** "Not on the allow list · 5 min ago". */
export function ignoredLine(m: IgnoredMail, now: number): string {
  return `${IGNORED_REASONS[m.reason]} · ${agoText(m.at, now)}`;
}

/** Under Signal's QR code: where to scan it. */
export const SIGNAL_LINK_STEPS =
  "On the phone with that number, open Signal › Settings › Linked devices › Link new device and scan this.";

export interface BridgeForm {
  kind: BridgeKind;
  name: string;
  /** What was typed in each field, by its name: secrets and plain settings alike. */
  secrets: Record<string, string>;
  allow: string;
}

export const emptyBridge = (): BridgeForm => ({ kind: "slack", name: "", secrets: {}, allow: "" });

/** User ids from what was typed: split at commas, spaces and new lines, without repeats. */
export function parseUserIds(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((s) => s.length > 0))];
}

export function bridgeProblems(
  form: BridgeForm,
  fields: readonly FormField[] = fieldsFor(form.kind, undefined),
): Partial<Record<string, string>> {
  const problems: Record<string, string> = {};
  if (form.name.trim() === "") problems.name = "Give the bridge a name.";
  for (const f of fields) {
    if (f.required && f.default === undefined && (form.secrets[f.name] ?? "").trim() === "")
      problems[f.name] = f.secret ? `Paste the ${f.label.toLowerCase()}.` : `Fill in the ${f.label.toLowerCase()}.`;
  }
  if (parseUserIds(form.allow).length === 0)
    problems.allow = "Add at least one person: the bridge ignores everyone else.";
  return problems;
}

/**
 * What Add sends: only this app's fields, trimmed, secrets in `secrets` and plain settings in `config`, and optional
 * ones (or ones with a default) only when filled.
 */
export function bridgeToNew(
  form: BridgeForm,
  fields: readonly FormField[] = fieldsFor(form.kind, undefined),
): NewBridge {
  const secrets: Record<string, string> = {};
  const config: Record<string, string> = {};
  for (const f of fields) {
    const v = (form.secrets[f.name] ?? "").trim();
    if (v !== "") (f.secret ? secrets : config)[f.name] = v;
  }
  return {
    kind: form.kind,
    name: form.name.trim(),
    secrets,
    ...(Object.keys(config).length > 0 ? { config } : {}),
    allow: parseUserIds(form.allow),
  };
}

/** The plain settings Signal's link step needs, from what's typed so far (defaults filled). */
export function signalConfig(form: BridgeForm, fields: readonly FormField[]): Record<string, string> {
  const config: Record<string, string> = {};
  for (const f of fields) {
    if (f.secret) continue;
    const v = (form.secrets[f.name] ?? "").trim() || f.default;
    if (v) config[f.name] = v;
  }
  return config;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** How the bridge is doing, in a few words. */
export function statusText(b: PublicBridge, now: number): string {
  const s = b.status;
  if (s.state === "connected") return "Connected";
  if (s.state === "connecting") return "Connecting…";
  if (s.state === "stopped") return "Stopped";
  if (s.state === "retrying") {
    const secs = s.retryAt === undefined ? 0 : Math.max(0, Math.ceil((s.retryAt - now) / 1000));
    const when = secs > 0 ? `Trying again in ${secs} s` : "Trying again…";
    return s.error ? `${s.error} ${when}` : when;
  }
  return s.error ?? "Not connected";
}

/** The row's line: "Slack · @smarty · Connected · 3 messages ignored". */
export function bridgeLine(b: PublicBridge, now: number): string {
  const parts = [APP_NAMES[b.kind]];
  if (b.account) parts.push(b.account);
  parts.push(statusText(b, now));
  if (b.status.dropped > 0) parts.push(`${plural(b.status.dropped, "message", "messages")} ignored`);
  return parts.join(" · ");
}

export type Tone = "ok" | "attention" | "error" | undefined;

export function statusTone(b: PublicBridge): Tone {
  const state = b.status.state;
  if (state === "connected") return "ok";
  if (state === "failed") return "error";
  if (state === "retrying") return "attention";
  return undefined;
}

/** Under a bridge's webhook URL (issue 357): where it goes in the app. */
export const WEBHOOK_HINT: Partial<Readonly<Record<BridgeKind, string>>> = {
  whatsapp:
    "Paste these into your Meta app › WhatsApp › Configuration › Webhook, then subscribe to messages. WhatsApp " +
    "posts each message here.",
  teams: "Set this as your Azure Bot's messaging endpoint.",
};
export const WEBHOOK_HINT_DEFAULT = "Paste this into the app's settings: it posts each message here.";

/** A recent chat's line when the bridge can't read it (issue 357): an encrypted Matrix room. */
export const ENCRYPTED_CHAT = "Encrypted: not supported";

/** "#general (C0123) → Nova", or the id alone when the app gave no name. */
export function linkText(link: { chatId: string; chatName?: string; botId: string }, botName: (id: string) => string) {
  const chat = link.chatName ? `${link.chatName} (${link.chatId})` : link.chatId;
  return `${chat} → ${botName(link.botId)}`;
}

/** A recent unlinked chat's name (issue 344): the app's name for it, else who wrote there, else its id. */
export function recentChatName(c: RecentChat): string {
  return c.chatName ?? (c.userName ? `Chat with ${c.userName}` : c.chatId);
}

/** "ana · 5 min ago": who wrote last and when, in a few words. */
export function recentChatLine(c: RecentChat, now: number): string {
  const when = agoText(c.lastSeen, now);
  return c.chatName && c.userName ? `${c.userName} · ${when}` : when;
}

/** "5 min ago", "2 hours ago". */
function agoText(at: number, now: number): string {
  const mins = Math.max(0, Math.floor((now - at) / 60_000));
  return mins < 1
    ? "just now"
    : mins < 60
      ? `${mins} min ago`
      : mins < 24 * 60
        ? `${plural(Math.floor(mins / 60), "hour", "hours")} ago`
        : `${plural(Math.floor(mins / (24 * 60)), "day", "days")} ago`;
}

/** The apps a bot answers in (for its chat header), in the apps' order, each once. */
export function bridgedApps(bridges: readonly PublicBridge[], botId: string): string[] {
  const kinds = new Set(bridges.filter((b) => b.links.some((l) => l.botId === botId)).map((b) => b.kind));
  return BRIDGE_KINDS.filter((k) => kinds.has(k)).map((k) => APP_NAMES[k]);
}

/**
 * Whether to show a bridge's "Share with the team" switch (issue 339): only to its owner, on a team with someone to share
 * it with, as with a bot's. The gateway refuses everyone else (FR-MSG-8).
 */
export function showsBridgeShare(bridge: PublicBridge, team: TeamView | undefined): boolean {
  const me = team?.me;
  return me !== null && me !== undefined && team !== undefined && team.people.length > 1 && bridge.ownerId === me.id;
}
