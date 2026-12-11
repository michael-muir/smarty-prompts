// Settings › Bridges (issue 326), the parts without React: each app's token fields, the add form's checks and what it
// sends, a bridge's status line, the allow list's parsing, link lines, and where a bot is bridged.
import type { BridgeKind, NewBridge, PublicBridge, RecentChat, TeamView } from "../../../contracts/src/index.ts";

export const BRIDGE_APPS: readonly BridgeKind[] = ["slack", "telegram", "discord", "teams"];

export const APP_NAMES: Readonly<Record<BridgeKind, string>> = {
  slack: "Slack",
  telegram: "Telegram",
  discord: "Discord",
  teams: "Microsoft Teams",
  whatsapp: "WhatsApp",
  matrix: "Matrix",
  signal: "Signal",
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
  // Phase 11 apps (issue 351) aren't offered in the add dialog yet: issue 357 takes their fields from GET /bridges/apps.
  whatsapp: [],
  matrix: [],
  signal: [],
};

/** Where each app shows a person's user id, for the allow list's hint. */
export const USER_ID_HINT: Readonly<Record<BridgeKind, string>> = {
  slack: "Slack member IDs, like U012AB3CD (a profile's ⋯ menu › Copy member ID).",
  telegram: "Telegram user IDs (numbers), like 123456789.",
  discord: "Discord user IDs, like 80351110224678912 (turn on Developer Mode, then Copy User ID).",
  teams: "Microsoft Entra object IDs, like 6f1c2e4a-… (Entra admin center › Users › the person › Object ID).",
  whatsapp: "Phone numbers with the country code, like +447700900123.",
  matrix: "Matrix user IDs, like @ada:matrix.org.",
  signal: "Phone numbers with the country code, like +447700900123.",
};

/** Teams is the only app that calls the gateway: it needs more than a token. */
export const TEAMS_NOTE =
  "Teams needs an Azure Bot registration and this gateway reachable over HTTPS at GATEWAY_PUBLIC_URL. Set the bot's " +
  "messaging endpoint to <GATEWAY_PUBLIC_URL>/bridges/<id>/teams/messages once it's added.";

export const GUIDE_NOTE = "Step-by-step setup for each app is in the bridges guide (docs/bridges.md).";

export interface BridgeForm {
  kind: BridgeKind;
  name: string;
  secrets: Record<string, string>;
  allow: string;
}

export const emptyBridge = (): BridgeForm => ({ kind: "slack", name: "", secrets: {}, allow: "" });

/** User ids from what was typed: split at commas, spaces and new lines, without repeats. */
export function parseUserIds(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((s) => s.length > 0))];
}

export function bridgeProblems(form: BridgeForm): Partial<Record<string, string>> {
  const problems: Record<string, string> = {};
  if (form.name.trim() === "") problems.name = "Give the bridge a name.";
  for (const f of SECRET_FIELDS[form.kind]) {
    if (!f.optional && (form.secrets[f.name] ?? "").trim() === "")
      problems[f.name] = `Paste the ${f.label.toLowerCase()}.`;
  }
  if (parseUserIds(form.allow).length === 0)
    problems.allow = "Add at least one person: the bridge ignores everyone else.";
  return problems;
}

/** What Add sends: only this app's fields, trimmed, and optional ones only when filled. */
export function bridgeToNew(form: BridgeForm): NewBridge {
  const secrets: Record<string, string> = {};
  for (const f of SECRET_FIELDS[form.kind]) {
    const v = (form.secrets[f.name] ?? "").trim();
    if (v !== "") secrets[f.name] = v;
  }
  return { kind: form.kind, name: form.name.trim(), secrets, allow: parseUserIds(form.allow) };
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
  const mins = Math.max(0, Math.floor((now - c.lastSeen) / 60_000));
  const when =
    mins < 1
      ? "just now"
      : mins < 60
        ? `${mins} min ago`
        : mins < 24 * 60
          ? `${plural(Math.floor(mins / 60), "hour", "hours")} ago`
          : `${plural(Math.floor(mins / (24 * 60)), "day", "days")} ago`;
  return c.chatName && c.userName ? `${c.userName} · ${when}` : when;
}

/** The apps a bot answers in (for its chat header), in the apps' order, each once. */
export function bridgedApps(bridges: readonly PublicBridge[], botId: string): string[] {
  const kinds = new Set(bridges.filter((b) => b.links.some((l) => l.botId === botId)).map((b) => b.kind));
  return BRIDGE_APPS.filter((k) => kinds.has(k)).map((k) => APP_NAMES[k]);
}

/**
 * Whether to show a bridge's "Share with the team" switch (issue 339): only to its owner, on a team with someone to share
 * it with, as with a bot's. The gateway refuses everyone else (FR-MSG-8).
 */
export function showsBridgeShare(bridge: PublicBridge, team: TeamView | undefined): boolean {
  const me = team?.me;
  return me !== null && me !== undefined && team !== undefined && team.people.length > 1 && bridge.ownerId === me.id;
}
