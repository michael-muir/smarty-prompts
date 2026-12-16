// The core screens the visual review captures, and the fixture data the app renders for them.
import type { ProviderTest } from "../../../packages/client/src/gateway-client.ts";
import type { UpdateStatus } from "../../../packages/contracts/src/updates.ts";
import type {
  BotActivity,
  BotTask,
  BridgeApp,
  LibraryItem,
  Memory,
  MemoryList,
  NewInvite,
  Proposal,
  ProviderSummary,
  PublicBot,
  PublicBridge,
  PublicConnector,
  PublicMailbox,
  PublicRoom,
  PublicRoutine,
  Skill,
  TeamView,
  TranscriptEntry,
  VaultDetails,
  VaultItem,
} from "../../../server/src/types.ts";

/** The reference shots in reference/screens are all this size. */
export const CAPTURE_WIDTH = 1040;
export const CAPTURE_HEIGHT = 760;

export type ReviewStep =
  | { kind: "click"; text: string }
  | { kind: "press"; selector: string }
  | { kind: "wait"; selector: string }
  | { kind: "menu"; selector: string }
  /** A finger held on the element (issue 174): a touch pointerdown, then the long-press wait. */
  | { kind: "longpress"; selector: string }
  /** Scrolls the element into view, at the top of its scroller. */
  | { kind: "scroll"; selector: string }
  /** Sets an input's or select's value as typing or picking would (issue 387). */
  | { kind: "fill"; selector: string; value: string }
  | { kind: "settings" };

/** Phone and tablet captures (issue 174), beside reference/screens/mobile and narrow. */
export const PHONE_SIZE = { width: 390, height: 844 } as const;
export const TABLET_SIZE = { width: 820, height: 1180 } as const;

export interface ReviewScene {
  id: string;
  title: string;
  /** File name in reference/screens, or null when this screen has no reference shot. */
  reference: string | null;
  note: string;
  onboarded: boolean;
  entries: readonly TranscriptEntry[];
  steps: readonly ReviewStep[];
  /** On screen before the steps, so the page has loaded. */
  start: string;
  /** On screen after the steps. This is the frame that is captured. */
  until: string;
  /** The update status the app is told; "not checked yet" when left out. */
  update?: UpdateStatus;
  /** Which bots are working; none when left out. */
  activity?: readonly BotActivity[];
  /** The window's size; the desktop's 1040×760 when left out. */
  size?: { width: number; height: number };
}

const at = 1_700_000_000_000;

/** The account's model roles (issue 165): a local main model with a hosted fallback, a model for approvals. */
export const REVIEW_ROLES = {
  roles: {
    main: [
      { provider: "ollama", model: "llama3.2" },
      { provider: "openai", model: "gpt-5.4-mini", thinking: "low" },
    ],
    approval: { provider: "openai", model: "gpt-5.4-mini" },
  },
  approvals: "automatic",
} as const;

/** Connected apps from more sources (issues 171-173): an OpenAPI source, a Composio app, Composio's key saved. */
export const REVIEW_INTEGRATION_SOURCES = {
  sources: ["builtin", "mcp", "openapi", "graphql", "composio"],
  composio: { configured: true },
  pipedream: { configured: false },
} as const;
export const REVIEW_INTEGRATION_CONNECTIONS = [
  {
    id: "billing",
    provider: "openapi",
    name: "Billing API",
    url: "https://api.example.com/openapi.json",
    tools: 12,
    bots: null,
    shared: true,
  },
  { id: "gh-work", provider: "composio", name: "GitHub (work)", app: "github", bots: ["smarty"] },
] as const;

export const REVIEW_BOTS: readonly PublicBot[] = [
  {
    id: "smarty",
    name: "SmartyPrompt",
    provider: "ollama",
    model: "llama3.2",
    avatar: { shape: "face", color: "amber" },
  },
  { id: "nova", name: "Nova", provider: "claude", avatar: { shape: "face", color: "purple" } },
];

/** Issue 308: the bots on Mia's team, the open one private and holding two secrets. */
export const REVIEW_SHARE_BOTS: readonly PublicBot[] = REVIEW_BOTS.map((b) => ({
  ...b,
  sharing: { ownerId: "p-mia", visibility: "private" },
  computerSharing: { ownerId: "p-mia", visibility: "private" },
  ...(b.id === "smarty" ? { secretCount: 2 } : {}),
}));

/** Issue 402: the open bot is a team bot Mia added, with a routine; the other is Mia's own. */
export const REVIEW_TEAM_BOTS: readonly PublicBot[] = REVIEW_SHARE_BOTS.map((b, i) =>
  i === 0
    ? {
        ...b,
        team: true as const,
        ownerId: "p-mia",
        sharing: { ownerId: "p-mia", visibility: "team" as const },
        lastActiveAt: Date.parse("2026-12-01T09:40:00.000Z"),
        routines: [{ id: "r-digest", name: "Morning digest" }],
      }
    : b,
);

/** Issue 402: Bo's proposals on the team bot, one waiting and one decided; and a team fact. */
export const REVIEW_PROPOSALS: readonly Proposal[] = [
  {
    id: "pr-1",
    botId: "smarty",
    by: "p-bo",
    change: { method: "POST", path: "routines", body: { name: "Friday wrap-up", prompt: "Sum up the week" } },
    createdAt: Date.parse("2026-12-01T09:00:00.000Z"),
    status: "pending",
  },
  {
    id: "pr-2",
    botId: "smarty",
    by: "p-cy",
    change: { method: "POST", path: "memory/promote", body: { factIds: ["m1", "m2"] } },
    createdAt: Date.parse("2026-12-01T08:00:00.000Z"),
    status: "pending",
  },
  {
    id: "pr-0",
    botId: "smarty",
    by: "p-bo",
    change: { method: "PATCH", path: "", body: { name: "Smarty Pants" } },
    createdAt: Date.parse("2026-11-30T08:00:00.000Z"),
    status: "rejected",
    decidedBy: "p-mia",
    decidedAt: Date.parse("2026-11-30T09:00:00.000Z"),
  },
];

export const REVIEW_TEAM_FACTS: readonly Memory[] = [
  {
    id: "tf-1",
    botId: "smarty",
    personId: "p-cy",
    scope: "team",
    text: "Deploys go out on Tuesdays.",
    createdAt: Date.parse("2026-11-28T08:00:00.000Z"),
    updatedAt: Date.parse("2026-11-28T08:00:00.000Z"),
  },
];

export const REVIEW_PROVIDERS: readonly ProviderSummary[] = [
  { id: "ollama", label: "Ollama", local: true, configured: true, needsKey: false, keySource: null },
  { id: "claude", label: "Claude", local: false, configured: false, needsKey: true, keySource: null },
  { id: "openai", label: "OpenAI", local: false, configured: false, needsKey: true, keySource: null },
];

export const REVIEW_ACTIVITY: readonly BotActivity[] = [];

export const REVIEW_MODELS = ["llama3.2", "llama3.1"];

export const REVIEW_TEST: ProviderTest = { ok: true, models: [...REVIEW_MODELS] };

/** The team (#286): Mia owns the gateway, Cy is an admin, Bo a member, and one invite is open. */
const TEAM_AT = "2026-12-01T10:00:00.000Z";
export const REVIEW_TEAM: TeamView = {
  me: { id: "p-mia", name: "Mia", role: "owner", createdAt: TEAM_AT },
  name: "Mia's team",
  settings: { invitesByAdminsOnly: true, membersEditTeamBots: false, inviteMailboxId: "mb-work" },
  people: [
    { id: "p-mia", name: "Mia", role: "owner", createdAt: TEAM_AT },
    { id: "p-cy", name: "Cy Twombly", role: "admin", createdAt: TEAM_AT, lastActiveAt: "2026-12-01T09:20:00.000Z" },
    { id: "p-bo", name: "Bo Diddley", role: "member", createdAt: TEAM_AT },
  ],
  invites: [
    {
      id: "inv-1",
      createdAt: TEAM_AT,
      expiresAt: "2026-12-08T10:00:00.000Z",
      createdBy: "p-mia",
      role: "member",
      email: "ana@example.com",
      sentBy: "email",
      expired: false,
    },
    {
      id: "inv-0",
      createdAt: "2026-11-20T10:00:00.000Z",
      expiresAt: "2026-11-27T10:00:00.000Z",
      createdBy: "p-mia",
      role: "admin",
      sentBy: "link",
      expired: true,
    },
  ],
};

/** Usage by person (#402): Mia (you), Cy and Bo. */
export const REVIEW_USAGE_BY_PERSON = [
  { personId: "p-cy", inputTokens: 182_000, outputTokens: 41_000, costUsd: 1.92, runs: 38 },
  { personId: "p-mia", inputTokens: 96_000, outputTokens: 22_500, costUsd: 0.84, runs: 21 },
  { personId: "p-bo", inputTokens: 12_400, outputTokens: 3_100, costUsd: 0.11, runs: 4 },
];

export const REVIEW_INVITE: NewInvite = {
  invite: {
    id: "inv-2",
    createdAt: TEAM_AT,
    expiresAt: "2026-12-08T10:00:00.000Z",
    createdBy: "p-mia",
    role: "member",
    sentBy: "link",
    expired: false,
  },
  token: "R".repeat(43),
  url: `https://bots.example.com/#join=${"R".repeat(43)}`,
};

/** Memory (issue 262): two of the main bot's, one shared, and Nova's memory turned off. */
export const REVIEW_MEMORIES: MemoryList = {
  memories: [
    {
      id: "m-tea",
      botId: "smarty",
      text: "Prefers short answers with the command first.",
      createdAt: 1_764_000_000_000,
      updatedAt: 1_764_300_000_000,
    },
    {
      id: "m-repo",
      botId: "shared",
      text: "The main project uses npm and Node 23.",
      createdAt: 1_764_000_000_000,
      updatedAt: 1_764_200_000_000,
    },
    {
      id: "m-deploy",
      botId: "smarty",
      text: "Releases go out on Fridays after the weekly check.",
      createdAt: 1_764_000_000_000,
      updatedAt: 1_764_100_000_000,
    },
  ],
  off: ["nova"],
};

/** Skills (issue 262): three shared skills, as in the reference's list. */
export const REVIEW_SKILLS: readonly Skill[] = [
  {
    slug: "release-notes",
    name: "Release notes",
    description: "Collects merged pull requests since the last tag into short release notes.",
    instructions:
      "1. List the merged pull requests since the last tag.\n2. Group them by area.\n3. Write one line each.",
    updatedAt: 1_764_300_000_000,
  },
  {
    slug: "weekly-report",
    name: "Weekly report",
    description: "Sums up the week's work from the chat and the files changed.",
    instructions: "1. Read this week's chats.\n2. Note what changed.\n3. Write five bullet points.",
    updatedAt: 1_764_200_000_000,
  },
  {
    slug: "inbox-triage",
    name: "Inbox triage",
    description: "Sorts new files in the inbox folder and flags anything urgent.",
    instructions: "1. List new files.\n2. Move each to its folder.\n3. Flag anything urgent.",
    updatedAt: 1_764_100_000_000,
  },
];

/** Routines (issue 33): the main bot's two, and one of Nova's. Times are in the week after "now". */
const day = 86_400_000;
export const REVIEW_ROUTINES: readonly PublicRoutine[] = [
  {
    id: "rt-inbox",
    botId: "smarty",
    name: "Morning summary",
    prompt: "Summarise the new files in my inbox folder and list anything urgent.",
    schedule: "0 9 * * 1-5",
    scheduleText: "Weekdays at 9:00",
    nextRunAt: new Date(Date.now() + day).setHours(9, 0, 0, 0),
    webhook: false,
    paused: false,
    createdAt: 0,
  },
  {
    id: "rt-deploy",
    botId: "smarty",
    name: "Check the deploy",
    prompt: "Check the site's deploy log and tell me if anything failed.",
    webhook: true,
    webhookUrl: "http://127.0.0.1:48213/hooks/rt-deploy/q7Vx2mN8cL1pR4tY6uW0zA3bD5eF9gH",
    paused: false,
    createdAt: 0,
  },
  {
    id: "rt-backup",
    botId: "nova",
    name: "Weekly backup",
    prompt: "Copy this week's notes to the backup folder.",
    schedule: "0 18 * * 5",
    scheduleText: "Fridays at 18:00",
    webhook: false,
    paused: true,
    createdAt: 0,
  },
];

/** Bridges (#326): a connected Slack one with two linked chats and a few ignored messages, and a Telegram one
 * trying again after its connection dropped. Only the bridge scenes have them, so earlier captures don't change. */
export const REVIEW_BRIDGES: readonly PublicBridge[] = [
  {
    id: "br-slack",
    ownerId: "owner",
    visibility: "private",
    kind: "slack",
    name: "Team Slack",
    secretRefs: ["botToken", "appToken"],
    allow: ["U012AB3CD", "U045EF6GH"],
    links: [
      { chatId: "C0123ABCD", chatName: "#general", botId: "smarty", linkedAt: 0 },
      { chatId: "D0456EFGH", chatName: "Sam (DM)", botId: "nova", linkedAt: 0 },
    ],
    account: "@smarty",
    createdAt: 0,
    status: { state: "connected", dropped: 3 },
  },
  {
    id: "br-telegram",
    ownerId: "owner",
    visibility: "private",
    kind: "telegram",
    name: "Family Telegram",
    secretRefs: ["botToken"],
    allow: ["123456789"],
    links: [{ chatId: "-100200300", chatName: "Family", botId: "smarty", linkedAt: 0 }],
    account: "@smarty_family_bot",
    createdAt: 0,
    status: { state: "retrying", error: "The connection dropped.", retryAt: Date.now() + 20_000, dropped: 0 },
  },
];

/**
 * The Phase 11 apps (#357), as GET /bridges/apps would list them with their adapters' fields: only in the scenes
 * that add one, so the earlier dialog captures keep the four apps.
 */
export const REVIEW_BRIDGE_APPS: readonly BridgeApp[] = [
  ...(["slack", "telegram", "discord", "teams"] as const).map((kind) => ({
    kind,
    fields: [],
    webhook: kind === "teams",
  })),
  {
    kind: "whatsapp",
    webhook: true,
    fields: [
      {
        name: "phoneNumberId",
        label: "Phone number ID",
        secret: false,
        required: true,
        hint: "Meta app › WhatsApp › API Setup.",
      },
      { name: "accessToken", label: "Access token (system user)", secret: true, required: true },
      { name: "appSecret", label: "App secret", secret: true, required: true },
      { name: "verifyToken", label: "Verify token", secret: false, required: true },
      {
        name: "template",
        label: "Template name",
        secret: false,
        required: false,
        hint: "An approved template, sent when a chat's 24-hour window has closed.",
      },
      { name: "language", label: "Template language", secret: false, required: false, default: "en_US" },
    ],
  },
  {
    kind: "matrix",
    webhook: false,
    fields: [
      { name: "homeserver", label: "Homeserver URL", secret: false, required: true, hint: "Like https://matrix.org." },
      { name: "accessToken", label: "Access token", secret: true, required: true },
    ],
  },
  {
    kind: "signal",
    webhook: false,
    fields: [
      {
        name: "serverUrl",
        label: "signal-cli server URL",
        secret: false,
        required: true,
        default: "http://signal-cli:8080",
      },
      {
        name: "number",
        label: "Phone number",
        secret: false,
        required: true,
        hint: "With the country code, like +447700900123.",
      },
      {
        name: "allowRemote",
        label: "I've secured this server",
        secret: false,
        required: false,
        hint: "Only for a server off this machine: it has no password.",
      },
    ],
  },
];

/** A made-up QR-like picture for Signal's link step (#357): finder squares and a fixed pattern, not a real code. */
export const REVIEW_SIGNAL_QR = ((): string => {
  const n = 25;
  const cells: string[] = [];
  const finder = (x: number, y: number) =>
    `<rect x="${x}" y="${y}" width="7" height="7"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" fill="#fff"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const inFinder = (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
      if (!inFinder && (x * 7 + y * 13 + x * y) % 3 === 0) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
    }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}${cells.join("")}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
})();

/**
 * A WhatsApp bridge with its webhook URL and a chat waiting for its 24-hour window, and a Matrix one with an
 * encrypted room among its recent chats (#357). Only in their scenes.
 */
export const REVIEW_NEW_APP_BRIDGES: readonly PublicBridge[] = [
  {
    id: "br-whatsapp",
    ownerId: "owner",
    visibility: "private",
    kind: "whatsapp",
    name: "Shop WhatsApp",
    secretRefs: ["accessToken", "appSecret"],
    config: { phoneNumberId: "105512345678901", verifyToken: "3f9c0a7d51e24b6c8a1d0e9f7b2c4d6e", language: "en_US" },
    allow: ["447700900123"],
    links: [{ chatId: "447700900123", chatName: "Sam", botId: "smarty", linkedAt: 0 }],
    account: "+44 7700 900456",
    createdAt: 0,
    webhookUrl: "https://bots.example.com/bridges/br-whatsapp/whatsapp/webhook",
    status: {
      state: "connected",
      dropped: 0,
      notice: "A reply is waiting for Sam: their 24-hour window closed and no message template is set.",
    },
  },
  {
    id: "br-matrix",
    ownerId: "owner",
    visibility: "private",
    kind: "matrix",
    name: "Home Matrix",
    secretRefs: ["accessToken"],
    config: { homeserver: "https://matrix.example.org" },
    allow: ["@ada:example.org"],
    links: [{ chatId: "!kTqv:example.org", chatName: "Projects", botId: "smarty", linkedAt: 0 }],
    account: "@smarty:example.org",
    createdAt: 0,
    status: { state: "connected", dropped: 0 },
    recentChats: [
      { chatId: "!pLmx:example.org", chatName: "Reading group", userName: "Ada", lastSeen: Date.now() - 6 * 60_000 },
      {
        chatId: "!eNcr:example.org",
        chatName: "Family",
        encrypted: true,
        userName: "Ada",
        lastSeen: Date.now() - 3 * 3_600_000,
      },
    ],
  },
];

/** The email app (#387), as GET /bridges/apps lists it: only in the scene that adds one. */
export const REVIEW_EMAIL_APP: BridgeApp = {
  kind: "email",
  webhook: false,
  fields: [
    {
      name: "mailboxId",
      label: "Mailbox",
      secret: false,
      required: true,
      hint: "A mailbox from Settings › Mailboxes.",
    },
    {
      name: "alias",
      label: "Alias",
      secret: false,
      required: false,
      hint: "Optional: research gives you+research@example.com. Leave empty to use the whole mailbox.",
    },
  ],
};

/** An email bridge (#387): a plus alias of the Gmail mailbox, linked to a bot, with two threads and ignored mail. */
export const REVIEW_EMAIL_BRIDGE: PublicBridge = {
  id: "br-email",
  ownerId: "owner",
  visibility: "private",
  kind: "email",
  name: "Research inbox",
  secretRefs: [],
  config: { mailboxId: "mb-personal", alias: "research" },
  allow: ["ada@example.com", "@lab.example.org"],
  links: [
    { chatId: "*", botId: "smarty", linkedAt: 0 },
    { chatId: "<a1@example.com>", botId: "smarty", threadId: "e1", chatName: "Paper notes", linkedAt: 0 },
    { chatId: "<b2@example.com>", botId: "smarty", threadId: "e2", chatName: "Lab budget", linkedAt: 0 },
  ],
  account: "sam.lee+research@gmail.example",
  createdAt: 0,
  status: {
    state: "connected",
    dropped: 0,
    ignored: [
      { from: "offers@shop.example", subject: "This week only", at: Date.now() - 12 * 60_000, reason: "not-allowed" },
      {
        from: "ada@example.com",
        subject: "Out of office",
        at: Date.now() - 2 * 3_600_000,
        reason: "auto-reply",
      },
      { from: "ada@example.com", subject: "Invoice", at: Date.now() - 26 * 3_600_000, reason: "failed-auth" },
    ],
  },
};

/** Mailboxes that say whether they can send (#387): IMAP without SMTP, Gmail that can, Outlook without the scope. */
export const REVIEW_SEND_MAILBOXES: readonly PublicMailbox[] = [
  {
    id: "mb-work",
    ownerId: "owner",
    kind: "imap",
    address: "sam@example.com",
    host: "imap.example.com",
    createdAt: 0,
    checkedAt: Date.now() - 4 * 60_000,
    canSend: false,
  },
  {
    id: "mb-personal",
    ownerId: "owner",
    kind: "gmail",
    address: "sam.lee@gmail.example",
    createdAt: 0,
    checkedAt: Date.now() - 3 * 60 * 60_000,
    canSend: true,
  },
  {
    id: "mb-office",
    ownerId: "owner",
    kind: "outlook",
    address: "sam@office.example",
    createdAt: 0,
    checkedAt: Date.now() - 60 * 60_000,
    canSend: false,
  },
];

/** Connected mailboxes (#282): an IMAP one checked a few minutes ago, and a Gmail one. */
export const REVIEW_MAILBOXES: readonly PublicMailbox[] = [
  {
    id: "mb-work",
    ownerId: "owner",
    kind: "imap",
    address: "sam@example.com",
    host: "imap.example.com",
    createdAt: 0,
    checkedAt: Date.now() - 4 * 60_000,
  },
  {
    id: "mb-personal",
    ownerId: "owner",
    kind: "gmail",
    address: "sam.lee@gmail.example",
    createdAt: 0,
    checkedAt: Date.now() - 3 * 60 * 60_000,
  },
];

/** A routine an email starts (#282), with a run and a skipped email in its history: in its scene only. */
export const REVIEW_EMAIL_ROUTINE: PublicRoutine = {
  id: "rt-invoices",
  botId: "smarty",
  name: "File invoices",
  prompt: "Save each invoice to the Invoices folder and add it to this month's list.",
  webhook: false,
  paused: false,
  createdAt: 0,
  email: { mailboxId: "mb-work", from: ["@billing.example.com"], subjectContains: "Invoice", saveAttachments: true },
  history: [
    {
      at: Date.now() - 6 * 60_000,
      trigger: "email",
      skipped: "rate",
      email: { from: "noreply@billing.example.com", subject: "Invoice 1043" },
    },
    {
      at: Date.now() - 40 * 60_000,
      trigger: "email",
      runId: "run-1",
      email: { from: "noreply@billing.example.com", subject: "Invoice 1042" },
    },
  ],
};

function entry(id: string, body: TranscriptEntry["body"]): TranscriptEntry {
  const n = Number(id.slice(1));
  return { seq: n, updatedSeq: n, id, botId: "smarty", body, createdAt: at, updatedAt: at };
}

const thread: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Summarize what you can do." }),
  entry("e2", {
    kind: "assistant_text",
    text: "I can chat, use tools you approve, and remember this conversation.",
    streaming: false,
  }),
  entry("e3", { kind: "run", provider: "ollama", state: "finished" }),
];

/** A bot at work on a plan (#263): its tasks, and a helper it handed a part to. */
export const REVIEW_TASKS: readonly BotTask[] = [
  { id: "t1", kind: "task", title: "Collect this week's invoices", state: "done", createdAt: at, updatedAt: at + 3 },
  {
    id: "t2",
    kind: "task",
    title: "Draft the summary for the team",
    state: "open",
    createdAt: at + 1,
    updatedAt: at + 1,
  },
  {
    id: "t3",
    kind: "todo",
    title: "Ask about the missing receipt",
    state: "open",
    note: "Taxi on Tuesday",
    createdAt: at + 2,
    updatedAt: at + 2,
  },
];

const withHelper: readonly TranscriptEntry[] = [
  ...thread,
  entry("e5", {
    kind: "subagent_result",
    goal: "Total the invoices in invoices/",
    tools: ["list_files", "read_file"],
    state: "finished",
    summary: "Seven invoices, $4,210 in all.",
  }),
];

/** What the bot made (#258, #263), for the viewer scene. */
export const REVIEW_LIBRARY: readonly LibraryItem[] = [
  { id: "lib-report", kind: "page", title: "Weekly report", path: "pages/report.html", pinned: true, updatedAt: at },
  { id: "lib-notes", kind: "doc", title: "Meeting notes", path: "notes.md", pinned: false, updatedAt: at - 86_400_000 },
];

export const REVIEW_PAGE =
  '<!doctype html><html><body style="font: 15px system-ui; margin: 32px"><h1>Weekly report</h1>' +
  "<p>Seven invoices, $4,210 in all.</p></body></html>";

const choice: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Help me choose." }),
  entry("e4", {
    kind: "choice",
    prompt: "Which model should I use?",
    options: [
      { label: "Fast", value: "Fast" },
      { label: "Careful", value: "Careful" },
    ],
    allowCustom: false,
    state: "pending",
  }),
];

/**
 * Work a restart cut off (issue 373): the run picked up by itself, a step that may not have finished, and a card
 * asked before the restart, still pending.
 */
const inRun = (runId: string, id: string, body: TranscriptEntry["body"]): TranscriptEntry => ({
  ...entry(id, body),
  runId,
});

const restart: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Tidy the downloads folder and email me what you moved." }),
  inRun("r1", "e2", {
    kind: "run",
    provider: "ollama",
    state: "interrupted",
    cutOff: true,
    resumed: true,
    autoResume: "tried",
  }),
  inRun("r1", "e3", { kind: "status", label: "Listing Downloads", tool: "list_files", state: "done" }),
  inRun("r1", "e4", { kind: "status", label: "Moving 14 files to Archive", tool: "move_files", state: "unknown" }),
  inRun("r2", "e5", { kind: "run", provider: "ollama", state: "finished", resumes: "r1" }),
  inRun("r2", "e6", { kind: "notice", text: "Picked up after a restart" }),
  inRun("r2", "e7", {
    kind: "assistant_text",
    text: "I checked Archive: all 14 files made it, so I won't move them again. Next, the email.",
    streaming: false,
  }),
];

/** A card asked just before a restart (issue 373): still pending, and answering it carries the run on. */
const orphanedCard: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Email me a summary of what you moved." }),
  inRun("r1", "e2", { kind: "run", provider: "ollama", state: "interrupted", cutOff: true }),
  inRun("r1", "e3", {
    kind: "approval",
    tool: "send_email",
    summary: "To: you@example.com · Subject: Downloads tidied",
    input: {},
    state: "pending",
    orphaned: true,
  }),
];

/** A bot asking to act on the user's own computer (issue 31), as a card. */
const localApproval: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "What changed in my site repo today?" }),
  entry("e5", {
    kind: "approval",
    tool: "your computer",
    summary: "Run on Workstation: git log --since=midnight --oneline",
    input: {
      local: { kind: "exec", command: "git log --since=midnight --oneline", cwd: "Projects\\site" },
      machine: { name: "Workstation", platform: "win32", localRoot: "C:\\Users\\me" },
    },
    state: "pending",
  }),
];

/** Bots talking to each other (issue 131): the user asks one about another, which asks it and passes on the reply. */
const peers: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Ask Nova how the trip plan is going." }),
  entry("e2", { kind: "status", label: "Checking your bots", tool: "list_bots", state: "done" }),
  entry("e3", { kind: "status", label: "Messaging Nova", tool: "message_bot", state: "done" }),
  entry("e4", {
    kind: "assistant_text",
    text: "Nova says the flights are booked and it's comparing two hotels near the old town. It'll have a pick by tonight.",
    streaming: false,
  }),
  entry("e5", { kind: "run", provider: "ollama", state: "finished" }),
  entry("e6", {
    kind: "user_message",
    text: "Can you send me the hotel shortlist when it's ready?",
    from: { botId: "nova", name: "Nova", avatar: { shape: "face", color: "purple" } },
  }),
  entry("e7", { kind: "assistant_text", text: "Will do. I'll pass it on as soon as it arrives.", streaming: false }),
  entry("e8", { kind: "run", provider: "ollama", state: "finished" }),
];

/** Connected apps (issue 34): one signed in and ready, one waiting for sign-in, and a command on this computer. */
export const REVIEW_CONNECTORS: readonly PublicConnector[] = [
  {
    id: "cn-linear",
    name: "Linear",
    catalogId: "linear",
    transport: { kind: "url", url: "https://mcp.linear.app/mcp", headerNames: [] },
    enabled: true,
    bots: "all",
    permissions: { create_issue: "ask" },
    createdAt: 0,
    status: "ready",
    signedIn: true,
    tools: [
      {
        name: "list_issues",
        description: "List issues, filtered by team, state or assignee.",
        readOnly: true,
        permission: "allow",
      },
      { name: "get_issue", description: "Read one issue with its comments.", readOnly: true, permission: "allow" },
      { name: "create_issue", description: "Create an issue in a team.", readOnly: false, permission: "ask" },
      {
        name: "update_issue",
        description: "Change an issue's state, assignee or labels.",
        readOnly: false,
        permission: "ask",
      },
      { name: "delete_comment", description: "Delete a comment.", readOnly: false, permission: "block" },
    ],
  },
  {
    id: "cn-notion",
    name: "Notion",
    catalogId: "notion",
    transport: { kind: "url", url: "https://mcp.notion.com/mcp", headerNames: [] },
    enabled: true,
    bots: ["smarty"],
    permissions: {},
    createdAt: 0,
    status: "needs-sign-in",
    signedIn: false,
    tools: [],
  },
  {
    id: "cn-notes",
    name: "Local notes",
    transport: { kind: "command", command: "npx", args: ["-y", "@example/notes-mcp"], envNames: ["NOTES_DIR"] },
    enabled: true,
    bots: "all",
    permissions: {},
    createdAt: 0,
    status: "off",
    signedIn: false,
    tools: [],
  },
];

export const REVIEW_CATALOG = [
  { id: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", description: "Issues, projects and cycles" },
  { id: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", description: "Pages, databases and search" },
  { id: "sentry", name: "Sentry", url: "https://mcp.sentry.dev/mcp", description: "Errors, issues and releases" },
  { id: "stripe", name: "Stripe", url: "https://mcp.stripe.com", description: "Customers, payments and invoices" },
];

/** A routine's run in the chat, and the card a bot shows to make one (issue 33). */
const routineChat: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Every weekday at 9, sum up my inbox folder for me." }),
  entry("e2", {
    kind: "approval",
    tool: "create_routine",
    summary:
      'Create the routine "Morning summary"? Weekdays at 9:00: Summarise the new files in my inbox folder and list anything urgent.',
    input: {},
    state: "approved",
  }),
  entry("e3", {
    kind: "assistant_text",
    text: "Done. I'll do it every weekday at 9:00, starting tomorrow.",
    streaming: false,
  }),
  entry("e4", { kind: "run", provider: "ollama", state: "finished" }),
  entry("e5", {
    kind: "user_message",
    text: "Summarise the new files in my inbox folder and list anything urgent.",
    routine: { id: "rt-inbox", name: "Morning summary", trigger: "schedule", late: true },
  }),
  entry("e6", {
    kind: "assistant_text",
    text: "Three new files since yesterday. One is urgent: the contract renewal is due Friday.",
    streaming: false,
  }),
  entry("e7", { kind: "run", provider: "ollama", state: "finished" }),
];

/** A bot asking to create a routine (issue 33). */
const routineCard: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "When my deploy script finishes, check the log for me." }),
  entry("e2", {
    kind: "approval",
    tool: "create_routine",
    summary:
      'Create the routine "Check the deploy"? When its webhook is called: Check the site\'s deploy log and tell me if anything failed.',
    input: {},
    state: "pending",
  }),
];

/** The vault (issue 35): a login, a payment card and contact info. */
export const REVIEW_VAULT: readonly VaultItem[] = [
  {
    id: "v-github",
    kind: "login",
    title: "GitHub",
    createdAt: 0,
    updatedAt: 0,
    grants: ["nova"],
    username: "pat@example.com",
    sites: ["github.com"],
  },
  {
    id: "v-home",
    kind: "contact",
    title: "Home",
    createdAt: 0,
    updatedAt: 0,
    grants: [],
    name: "Pat Lee",
  },
  {
    id: "v-visa",
    kind: "card",
    title: "Travel card",
    createdAt: 0,
    updatedAt: 0,
    grants: [],
    brand: "Visa",
    last4: "4242",
    expMonth: 8,
    expYear: 2031,
    holder: "Pat Lee",
  },
];

export const REVIEW_VAULT_DETAILS: Readonly<Record<string, VaultDetails>> = {
  "v-visa": { billing: { line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" } },
  "v-home": { email: "pat@example.com", phone: "+1 555 0100" },
};

const vaultCard: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "Book the 9:40 train to Leeds on my travel card." }),
  entry("e2", {
    kind: "approval",
    tool: "use_vault_item",
    summary: "",
    input: {
      item: "v-visa",
      site: "trains.example.com",
      question: "Use your Visa ending 4242 on trains.example.com?",
      detail:
        "To pay for your 9:40 ticket to Leeds (£42.50). The bot's commands get the number and security code for " +
        "this run; the AI sees the name, expiry and billing address.",
    },
    state: "pending",
  }),
];

/** A group chat (issue 37) of the two review bots. */
export const REVIEW_ROOMS: readonly PublicRoom[] = [
  {
    id: "room-trip",
    name: "Trip planning",
    botIds: ["smarty", "nova"],
    leadId: "smarty",
    createdAt: 0,
    working: null,
    running: false,
  },
];

const spoke = (id: string, speaker: string, text: string): TranscriptEntry => ({
  ...entry(id, { kind: "assistant_text", text, streaming: false }),
  speaker,
});

const roomChat: readonly TranscriptEntry[] = [
  entry("e1", { kind: "user_message", text: "We have three days in Portugal in May. Where should we go?" }),
  spoke("e2", "smarty", "Lisbon makes a good base: easy trains, and day trips to Sintra and Cascais."),
  entry("e3", { kind: "notice", text: "SmartyPrompt asked Nova to answer." }),
  spoke("e4", "nova", "If you'd like the coast, add a night in Porto. The train from Lisbon takes under 3 hours."),
  entry("e5", { kind: "user_message", text: "@Nova can you price the train for two?" }),
  spoke("e6", "nova", "About €50 return each in second class, booked a week ahead."),
];

const chatStart = ".name-pill";

/** Teach a task (#264): the model that sees the frames, and the skill it drafts, in the teach scenes only. */
export const REVIEW_TEACH_INFO = { model: "gpt-5.4-mini" } as const;
export const REVIEW_TEACH_DRAFT = {
  draft: {
    name: "weekly-sales-report",
    description: "Exports the weekly sales sheet as a PDF and emails it to the team on Mondays.",
    steps: [
      "Open the Sales 2026 sheet in Google Sheets",
      "Choose File › Download › PDF, current sheet only",
      "Open Gmail and start a new email to sales-team",
      "Attach the PDF, set the subject to “Weekly sales”, and send",
    ],
  },
  model: "gpt-5.4-mini",
} as const;
export const TEACH_SCENES: readonly string[] = ["teach-menu", "teach-start", "teach-review"];

export const SCENES: readonly ReviewScene[] = [
  {
    id: "welcome",
    title: "Onboarding welcome",
    reference: "03-onb1.png",
    note: "Our welcome takes the place of the reference's first onboarding screen. 01-launch.png is an account sign-in, which this app does not have.",
    onboarded: false,
    entries: [],
    steps: [],
    start: "h1.onboarding-wordmark",
    until: "h1.onboarding-wordmark",
  },
  {
    id: "choose-server",
    title: "Where bots run",
    reference: null,
    note: "Onboarding asks where the bots run (issue 161), as reference/screens/mobile/12-choose-server.png.",
    onboarded: false,
    entries: [],
    steps: [{ kind: "click", text: "Get started" }],
    start: "h1.onboarding-wordmark",
    until: ".server-choice",
  },
  {
    id: "onboarding-model",
    title: "Onboarding model",
    reference: "04-onb2.png",
    note: "The model step, before the provider has been tested.",
    onboarded: false,
    entries: [],
    steps: [
      { kind: "click", text: "Get started" },
      // Where bots run (issue 161): this computer, then the model step as before.
      { kind: "press", selector: ".server-choice .choice" },
      { kind: "wait", selector: "form.onboarding-form" },
    ],
    start: "h1.onboarding-wordmark",
    until: "form.onboarding-form",
  },
  {
    id: "onboarding-name",
    title: "Onboarding name",
    reference: null,
    note: "The name step has no reference shot. 08-after-name.png is the chat after a name was chosen.",
    onboarded: false,
    entries: [],
    steps: [
      { kind: "click", text: "Get started" },
      // Where bots run (issue 161): this computer, then the model step as before.
      { kind: "press", selector: ".server-choice .choice" },
      { kind: "wait", selector: "form.onboarding-form" },
      { kind: "click", text: "Connect" },
      { kind: "click", text: "Continue" },
      { kind: "wait", selector: "#onboarding-name-note" },
    ],
    start: "h1.onboarding-wordmark",
    until: "#onboarding-name-note",
  },
  {
    id: "chat",
    title: "Empty chat",
    reference: "06-main-welcome.png",
    note: "A new conversation: sidebar, header, empty transcript, composer.",
    onboarded: true,
    entries: [],
    steps: [],
    start: chatStart,
    until: chatStart,
  },
  {
    id: "sidebar",
    title: "Sidebar",
    reference: "07-sidebar.png",
    note: "The same empty chat, compared with the sidebar reference.",
    onboarded: true,
    entries: [],
    steps: [],
    start: chatStart,
    until: ".sidebar",
  },
  {
    id: "thread",
    title: "Conversation",
    reference: "12-main-full.png",
    note: "A finished exchange. Run rows are hidden; the text stays.",
    onboarded: true,
    entries: thread,
    steps: [],
    start: chatStart,
    until: "[role='log']",
  },
  {
    id: "peers",
    title: "Bots talking to each other",
    reference: null,
    note: "The bot checked on Nova and messaged it; later Nova's own message arrives, marked as from Nova.",
    onboarded: true,
    entries: peers,
    steps: [],
    start: chatStart,
    until: ".peer-message",
  },
  {
    id: "chat-restart",
    title: "Picked up after a restart",
    reference: null,
    note: "Issue 373: a run picked up by itself after a restart, with a step that may not have finished.",
    onboarded: true,
    entries: restart,
    steps: [],
    start: chatStart,
    until: ".status-note",
  },
  {
    id: "chat-orphaned-card",
    title: "Card from before a restart",
    reference: null,
    note: "Issue 373: a pending approval card from before the restart, answered like any other.",
    onboarded: true,
    entries: orphanedCard,
    steps: [],
    start: chatStart,
    until: ".card-hint",
  },
  {
    id: "choice",
    title: "Choice card",
    reference: null,
    note: "A pending choice card. The reference app asks this in its own way and has no matching shot.",
    onboarded: true,
    entries: choice,
    steps: [],
    start: chatStart,
    until: "[aria-label^='Question:']",
  },
  {
    id: "bot-sandbox",
    title: "Move a bot's computer",
    reference: null,
    note: "Bot panel › Computer › Runs on › Move, at the confirm step: files move to the new provider (#170).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#bot-panel" },
      { kind: "click", text: "Move" },
      { kind: "wait", selector: ".sandbox-options" },
      { kind: "click", text: "E2B" },
      { kind: "wait", selector: ".confirm-dialog .button.primary" },
    ],
    start: chatStart,
    until: ".confirm-dialog .button.primary",
  },
  {
    id: "voice",
    title: "Voice picker",
    reference: "33-voice.png",
    note: "Bot panel › Voice chat › Voice: speed and the speech provider's voices (#36).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: ".voice-card" },
      { kind: "press", selector: ".voice-card .panel-row-button" },
      { kind: "wait", selector: ".voice-popover .voice-grid" },
    ],
    start: chatStart,
    until: ".voice-popover .voice-grid",
  },
  {
    id: "language",
    title: "Voice language",
    reference: "34-language.png",
    note: "Bot panel › Voice chat › Language: Auto-detect first (#36).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: ".voice-card" },
      { kind: "press", selector: ".voice-card .panel-row-button:nth-of-type(2)" },
      { kind: "wait", selector: ".voice-languages" },
    ],
    start: chatStart,
    until: ".voice-languages",
  },
  {
    id: "panel",
    title: "Bot panel",
    reference: "30-panel-activity.png",
    note: "Opened from the name pill.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#bot-panel" },
    ],
    start: chatStart,
    until: "#bot-panel",
  },
  {
    id: "panel-tasks",
    title: "Bot panel: Activity with tasks",
    reference: null,
    note: "Open tasks and to-dos with a Mark done button, the latest done ones struck through, and a helper (#263).",
    onboarded: true,
    entries: withHelper,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: ".task-list" },
    ],
    start: chatStart,
    until: ".task-list",
  },
  {
    id: "panel-team-add",
    title: "Bot panel: adding a bot to the team",
    reference: null,
    note: "Issue 402, our own design: the bot's owner adds it to the team, keeping its secrets or leaving them behind.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#bot-panel [aria-label='Team'] button" },
      { kind: "scroll", selector: "#bot-panel [aria-label='Team']" },
      { kind: "press", selector: "#bot-panel [aria-label='Team'] button" },
      { kind: "wait", selector: ".team-add-dialog" },
    ],
    start: chatStart,
    until: ".team-add-dialog",
  },
  {
    id: "panel-team-bot",
    title: "Bot panel: a team bot's proposals and memory",
    reference: null,
    note: "Issue 402, our own design: the owner sees who added it, its routines, proposals to approve or reject, and team memory.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#bot-panel .team-proposals" },
      { kind: "scroll", selector: "#bot-panel [aria-label='Team bot']" },
    ],
    start: chatStart,
    until: "[aria-label='Team memory']",
  },
  {
    id: "panel-share-secrets",
    title: "Bot panel: sharing a bot that holds secrets",
    reference: null,
    note: "Issue 308, our own design: turning on Shared with the team says how many secrets the bot holds, and asks first.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#bot-panel [role=switch]" },
      { kind: "scroll", selector: "#bot-panel [role=switch]" },
      { kind: "press", selector: "#bot-panel [role=switch]" },
      { kind: "wait", selector: ".confirm-dialog" },
    ],
    start: chatStart,
    until: ".confirm-dialog",
  },
  {
    id: "panel-library",
    title: "Bot panel: Library",
    reference: "31-panel-library.png",
    note: "The Library tab of a bot that hasn't made anything yet.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#panel-tab-library" },
      { kind: "press", selector: "#panel-tab-library" },
      { kind: "wait", selector: ".library-empty" },
    ],
    start: chatStart,
    until: ".library-empty",
  },
  {
    id: "page-viewer",
    title: "Library page viewer",
    reference: null,
    note: "A page open full screen in a sandboxed frame, with Copy link (#263).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#panel-tab-library" },
      { kind: "press", selector: "#panel-tab-library" },
      { kind: "wait", selector: ".library-open" },
      { kind: "press", selector: ".library-open" },
      { kind: "wait", selector: ".page-viewer-frame" },
    ],
    start: chatStart,
    until: ".page-viewer-frame",
  },
  {
    id: "page-viewer-sharing",
    title: "Library page viewer: Sharing",
    reference: null,
    note: "The viewer's Sharing panel: the internet switch (on) and the public link (off), with the note that the gateway is on this computer only (#274).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#panel-tab-library" },
      { kind: "press", selector: "#panel-tab-library" },
      { kind: "wait", selector: ".library-open" },
      { kind: "press", selector: ".library-open" },
      { kind: "wait", selector: ".page-viewer-share" },
      { kind: "press", selector: ".page-viewer-share" },
      { kind: "wait", selector: ".page-viewer-sharing .page-viewer-option-note:last-child" },
    ],
    start: chatStart,
    until: ".page-viewer-sharing",
  },
  {
    id: "bot-menu",
    title: "Bot menu",
    reference: "39-sidebar-ctx.png",
    note: "The context menu on a bot that is not the main one.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "menu", selector: '.bot-tile[data-bot-id="nova"]' },
      { kind: "wait", selector: ".bot-menu" },
    ],
    start: chatStart,
    until: ".bot-menu",
  },
  {
    id: "settings-general",
    title: "Settings, General",
    reference: "23-settings-General.png",
    note: "General only. Account, language and microphone are not in this app.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "settings" }],
    start: chatStart,
    until: ".settings-dialog",
  },
  {
    id: "settings-updates",
    title: "Settings, Updates",
    reference: "23-settings-Updates.png",
    note: "An update has downloaded: the page offers Restart to Update, and the sidebar shows the update button.",
    onboarded: true,
    entries: thread,
    update: { state: "ready", version: "0.2.0" },
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Updates" }],
    start: chatStart,
    until: "button.primary.small",
  },
  {
    id: "update-downloading",
    title: "Update downloading",
    reference: null,
    note: "The small update pill above the composer (issue 136), and the progress ring on the sidebar's update icon.",
    onboarded: true,
    entries: thread,
    update: { state: "downloading", version: "0.2.0", percent: 42 },
    steps: [],
    start: chatStart,
    until: ".update-pill",
  },
  {
    id: "update-restart",
    title: "Update ready, a bot working",
    reference: null,
    note: "The pill's Restart while Nova is working: the app asks first, since a restart stops it.",
    onboarded: true,
    entries: thread,
    update: { state: "ready", version: "0.2.0" },
    activity: [{ botId: "nova", running: true }],
    steps: [{ kind: "click", text: "Restart" }],
    start: ".update-pill",
    until: ".confirm-dialog",
  },
  {
    id: "settings-models",
    title: "Settings, Models & keys",
    reference: null,
    note: "Our models page. The reference's Computer, Vault and Usage pages are later work.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Models & keys" },
    ],
    start: chatStart,
    // The dialog is already open on General. The Refresh button exists only on Models & keys.
    until: "button.secondary.small",
  },
  {
    id: "settings-model-roles",
    title: "Settings, model roles",
    reference: null,
    note: "Main model and fallbacks, the approval model, the computer-use model (issue 165).",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Models & keys" },
      { kind: "wait", selector: "#model-roles" },
      { kind: "scroll", selector: "#model-roles" },
    ],
    start: chatStart,
    until: "#roles-auto",
  },
  {
    id: "settings-sandboxes",
    title: "Settings, where computers run",
    reference: null,
    note: "Settings › Computer: the providers and the cloud vendors' keys (#170).",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Computer" },
      { kind: "wait", selector: "#sandbox-key-daytona" },
      { kind: "scroll", selector: "#sandbox-key-daytona" },
    ],
    start: chatStart,
    until: "#sandbox-key-daytona",
  },
  {
    id: "settings-voice",
    title: "Settings, voice",
    reference: null,
    note: "The speech provider, the local engines' addresses with Check, and the optional OpenAI key (#36).",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Voice" },
      { kind: "wait", selector: "#voice-whisper" },
    ],
    start: chatStart,
    until: "#voice-whisper",
  },
  {
    id: "settings-integrations",
    title: "Settings, more connected apps",
    reference: null,
    note: "APIs, the Composio and Pipedream catalogs, and which bots may use each connection (issues 171-173).",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Connected apps" },
      { kind: "wait", selector: "#integrations" },
      { kind: "scroll", selector: "#integrations" },
    ],
    start: chatStart,
    until: "#integrations",
  },
  {
    id: "settings-integrations-team",
    title: "Settings, connected apps shared with the team",
    reference: null,
    note: "Issue 309, our own design: on a team, its owner shares each connection with the team, or keeps it for their own chats.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Connected apps" },
      { kind: "wait", selector: ".integration-share" },
      { kind: "scroll", selector: "#integrations" },
    ],
    start: chatStart,
    until: ".integration-share",
  },
  {
    id: "settings-computer",
    title: "Settings, Computer",
    reference: "23-settings-Computer.png",
    note: "Your computer (connection, execution) and the bot's computer. Routing traffic, devices, update and reset aren't in this app.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Computer" }],
    start: chatStart,
    until: "#setting-execution",
  },
  {
    id: "settings-permissions",
    title: "Settings, Permissions",
    reference: "23-settings-Permissions.png",
    note: "Standing rules for this computer, each removable. Auto-review, rules added by hand and app permissions are later work.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Permissions" },
    ],
    start: chatStart,
    until: 'button[aria-label^="Remove"]',
  },
  {
    id: "routine-chat",
    title: "A routine's run in the chat",
    reference: null,
    note: "Issue 33: the bot made a routine (its card, approved), and later the routine's own message, marked late.",
    onboarded: true,
    entries: routineChat,
    steps: [],
    start: chatStart,
    until: ".routine-from",
  },
  {
    id: "routine-card",
    title: "A bot asks to create a routine",
    reference: null,
    note: "Issue 33: the routine tools' card reads as a question, with what the routine will do under it.",
    onboarded: true,
    entries: routineCard,
    steps: [],
    start: chatStart,
    until: ".card",
  },
  {
    id: "routine-editor",
    title: "Routine editor",
    reference: null,
    note: "Issue 33, our own design: Add in the panel's Routines section opens the editor.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: "#bot-panel" },
      { kind: "press", selector: 'button[aria-label="Add a routine"]' },
      { kind: "wait", selector: ".routine-dialog" },
    ],
    start: chatStart,
    until: ".routine-dialog",
  },
  {
    id: "routine-menu",
    title: "Routine menu",
    reference: null,
    note: "Issue 33: a routine's menu in the bot panel: Run now, Edit, Pause, Delete.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".name-pill" },
      { kind: "wait", selector: ".routine-more" },
      { kind: "press", selector: ".routine-more" },
      { kind: "wait", selector: ".bot-menu" },
    ],
    start: chatStart,
    until: ".bot-menu",
  },
  {
    id: "settings-routines",
    title: "Settings, Routines",
    reference: null,
    note: "Issue 33: every bot's routines, grouped by bot.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Routines" }],
    start: chatStart,
    until: ".routine-list",
  },
  {
    id: "settings-mailboxes",
    title: "Settings, Mailboxes",
    reference: null,
    note: "Issue 282, our own design: the mailboxes routines can watch, each with Check and Remove.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Mailboxes" }],
    start: chatStart,
    until: ".mailbox-row",
  },
  {
    id: "mailbox-add",
    title: "Add a mailbox",
    reference: null,
    note: "Issue 282: IMAP with an app password (TLS only), or a connected Gmail or Outlook account.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Mailboxes" },
      { kind: "wait", selector: ".mailbox-row" },
      { kind: "click", text: "Add mailbox" },
      { kind: "wait", selector: ".mailbox-dialog" },
    ],
    start: chatStart,
    until: ".mailbox-dialog",
  },
  {
    id: "routine-email",
    title: "A routine an email starts",
    reference: null,
    note: "Issue 282: When an email arrives, with mailbox, senders, subject and attachments, and recent runs.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Routines" },
      { kind: "wait", selector: ".routine-list" },
      { kind: "press", selector: "[aria-label='File invoices: more']" },
      { kind: "click", text: "Edit" },
      { kind: "wait", selector: ".routine-history" },
      { kind: "scroll", selector: ".routine-email" },
    ],
    start: chatStart,
    until: ".routine-history",
  },
  {
    id: "settings-bridges",
    title: "Settings, Bridges",
    reference: null,
    note: "Issue 326, our own design: each bridge with its status and ignored messages, Manage, Check and Remove.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Bridges" }],
    start: chatStart,
    until: ".bridge-row",
  },
  {
    id: "bridge-manage",
    title: "A bridge's allow list and chats",
    reference: null,
    note: "Issue 326: who may talk to the bridge, the chats linked to bots, and the form to link another.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "press", selector: "[aria-label='Manage Team Slack']" },
      { kind: "wait", selector: ".bridge-details" },
    ],
    start: chatStart,
    until: ".bridge-details",
  },
  {
    id: "bridge-recent-chats",
    title: "Link a recent chat",
    reference: null,
    note: "Issue 344: chats allowed people wrote in that aren't linked yet, to link in one click; typing an ID still works.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "press", selector: "[aria-label='Manage Team Slack']" },
      { kind: "wait", selector: ".bridge-recent" },
    ],
    start: chatStart,
    until: ".bridge-recent",
  },
  {
    id: "bridge-share-team",
    title: "A bridge shared with the team",
    reference: null,
    note: "Issue 339: on a team, the bridge's owner shares it with the team, or keeps it to themselves.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "press", selector: "[aria-label='Manage Team Slack']" },
      { kind: "wait", selector: ".integration-share" },
      { kind: "scroll", selector: ".integration-share" },
    ],
    start: chatStart,
    until: ".integration-share",
  },
  {
    id: "bridge-add",
    title: "Add a bridge",
    reference: null,
    note: "Issue 326: the app, a name, its tokens and the people allowed.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "click", text: "Add bridge" },
      { kind: "wait", selector: ".bridge-dialog" },
    ],
    start: chatStart,
    until: ".bridge-dialog",
  },
  {
    id: "bridge-add-teams",
    title: "Add a Teams bridge",
    reference: null,
    note: "Issue 326: Teams explains the Azure Bot and the public HTTPS address it needs.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "click", text: "Add bridge" },
      { kind: "wait", selector: ".bridge-dialog" },
      { kind: "press", selector: ".bridge-dialog input[value='teams']" },
      { kind: "wait", selector: ".bridge-note" },
    ],
    start: chatStart,
    until: ".bridge-note",
  },
  {
    id: "bridge-add-whatsapp",
    title: "Add a WhatsApp bridge",
    reference: null,
    note: "Issue 357: fields from the gateway, the 24-hour window in plain words, and a verify token to copy.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "click", text: "Add bridge" },
      { kind: "wait", selector: ".bridge-dialog input[value='whatsapp']" },
      { kind: "press", selector: ".bridge-dialog input[value='whatsapp']" },
      { kind: "wait", selector: ".bridge-note" },
    ],
    start: chatStart,
    until: ".bridge-note",
  },
  {
    id: "bridge-add-signal",
    title: "Link a Signal number",
    reference: null,
    note: "Issue 357: Signal's server and number, the no-official-API note, and the QR code to link the number.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "click", text: "Add bridge" },
      { kind: "wait", selector: ".bridge-dialog input[value='signal']" },
      { kind: "press", selector: ".bridge-dialog input[value='signal']" },
      { kind: "click", text: "Link a new number" },
      { kind: "wait", selector: ".bridge-qr img" },
      { kind: "scroll", selector: ".bridge-qr" },
    ],
    start: chatStart,
    until: ".bridge-qr",
  },
  {
    id: "bridge-whatsapp",
    title: "A WhatsApp bridge",
    reference: null,
    note: "Issue 357: the webhook URL to copy into Meta, and a chat whose 24-hour window closed shown on the row.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-notice" },
      { kind: "press", selector: "[aria-label='Manage Shop WhatsApp']" },
      { kind: "wait", selector: ".bridge-details" },
    ],
    start: chatStart,
    until: ".bridge-details",
  },
  {
    id: "bridge-matrix",
    title: "A Matrix bridge with an encrypted room",
    reference: null,
    note: "Issue 357: recent chats mark encrypted rooms as not supported, with nothing to link.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "press", selector: "[aria-label='Manage Home Matrix']" },
      { kind: "wait", selector: ".bridge-unsupported" },
      { kind: "scroll", selector: ".bridge-recent" },
    ],
    start: chatStart,
    until: ".bridge-recent",
  },
  {
    id: "bridge-add-email",
    title: "Add an email bridge",
    reference: null,
    note: "Issue 387: pick a connected mailbox, an optional alias, and the bot's address to copy.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "click", text: "Add bridge" },
      { kind: "wait", selector: ".bridge-dialog input[value='email']" },
      { kind: "press", selector: ".bridge-dialog input[value='email']" },
      { kind: "wait", selector: ".bridge-dialog select option[value='mb-personal']" },
      { kind: "fill", selector: ".bridge-dialog select", value: "mb-personal" },
      { kind: "fill", selector: ".bridge-dialog input[placeholder='Optional']", value: "research" },
      { kind: "wait", selector: "[id$='-address']" },
      { kind: "scroll", selector: "[id$='-address']" },
    ],
    start: chatStart,
    until: "[id$='-address']",
  },
  {
    id: "bridge-email",
    title: "An email bridge",
    reference: null,
    note: "Issue 387: the address to copy, linked to a bot with its email threads counted, and the ignored mail.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Bridges" },
      { kind: "wait", selector: ".bridge-row" },
      { kind: "press", selector: "[aria-label='Manage Research inbox']" },
      { kind: "wait", selector: ".bridge-details" },
      { kind: "scroll", selector: ".bridge-details" },
    ],
    start: chatStart,
    until: ".bridge-details",
  },
  {
    id: "mailbox-smtp",
    title: "Mailboxes that can't send yet",
    reference: null,
    note: "Issue 387: reconnect to allow sending, and an IMAP mailbox's SMTP server set from its row.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Mailboxes" },
      { kind: "wait", selector: ".mailbox-row" },
      { kind: "press", selector: "[aria-label='SMTP server for sam@example.com']" },
      { kind: "wait", selector: ".mailbox-smtp" },
    ],
    start: chatStart,
    until: ".mailbox-smtp",
  },
  {
    id: "chat-bridged",
    title: "A bot's chat that is bridged",
    reference: null,
    note: "Issue 326: the chat header says where else the bot answers.",
    onboarded: true,
    entries: [],
    steps: [],
    start: chatStart,
    until: ".chat-bridged",
  },
  {
    id: "settings-memory",
    title: "Settings, Memory",
    reference: null,
    note: "Issue 262, our own design: memory on or off per bot, and what the bots remember, to edit, share or delete.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Memory" }],
    start: chatStart,
    until: ".memory-list",
  },
  {
    id: "settings-team",
    title: "Settings, Team",
    reference: null,
    note: "Issues 286 and 402, our own design: the team's name, people with roles and last activity, invites and the team's settings.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Team" },
      { kind: "wait", selector: ".team-invites" },
    ],
    start: chatStart,
    until: ".team-invites",
  },
  {
    id: "settings-team-invite",
    title: "Invite teammates",
    reference: "24-invite.png",
    note: "Issue 402: the reference's invite dialog, with a link instead of email, the role and how long it works.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Team" },
      { kind: "wait", selector: ".team-invite" },
      { kind: "click", text: "Invite people" },
      { kind: "wait", selector: ".invite-dialog" },
      { kind: "fill", selector: ".invite-dialog textarea", value: "ana@example.com, lou@example.com" },
    ],
    start: chatStart,
    until: ".invite-dialog",
  },
  {
    id: "settings-usage-person",
    title: "Settings, Usage by person",
    reference: "23-settings-Usage.png",
    note: "Issue 402: on a team, usage by bot or by person, like the reference's By source / By Bot switch; You stands out.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Usage" },
      { kind: "wait", selector: ".usage-split" },
      { kind: "press", selector: ".usage-split label:last-child input" },
    ],
    start: chatStart,
    until: "[data-me]",
  },
  {
    id: "settings-skills",
    title: "Settings, Skills",
    reference: "27-skills.png",
    note: "Issue 262: the shared skills as a searchable list with actions, like the reference's Connect Apps list.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Skills" }],
    start: chatStart,
    until: ".skill-list",
  },
  {
    id: "settings-apps",
    title: "Settings, Connected apps",
    reference: null,
    note: "Issue 34, our own design: Linear open with its tools' permissions, Notion waiting for sign-in, and the catalog.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Connected apps" },
      { kind: "wait", selector: ".connector-open" },
      { kind: "press", selector: ".connector-open" },
      { kind: "wait", selector: ".connector-tools" },
    ],
    start: chatStart,
    until: ".connector-tools",
  },
  {
    id: "connector-custom",
    title: "Add a custom app",
    reference: null,
    note: "Issue 34: a URL or a command, with headers or environment variables kept in the keychain.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Connected apps" },
      { kind: "wait", selector: ".connector-open" },
      { kind: "click", text: "Add" },
      { kind: "wait", selector: ".connector-dialog" },
    ],
    start: chatStart,
    until: ".connector-dialog",
  },
  {
    id: "settings-vault",
    title: "Settings, Vault",
    reference: "23-settings-Vault.png",
    note: "Issue 35: tabs with counts, search and New item as in the reference, with a login, a card and contact info.",
    onboarded: true,
    entries: [],
    steps: [{ kind: "settings" }, { kind: "wait", selector: ".settings-dialog" }, { kind: "click", text: "Vault" }],
    start: chatStart,
    until: ".vault-open",
  },
  {
    id: "vault-item",
    title: "A saved payment card",
    reference: null,
    note: "Issue 35, our own design: saved secrets show as empty fields that replace the value when typed in.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "settings" },
      { kind: "wait", selector: ".settings-dialog" },
      { kind: "click", text: "Vault" },
      { kind: "wait", selector: ".vault-open" },
      { kind: "press", selector: ".connector-list li:nth-child(3) .vault-open" },
      { kind: "wait", selector: ".connector-dialog" },
    ],
    start: chatStart,
    until: ".connector-dialog",
  },
  {
    id: "vault-approval",
    title: "A bot asks to use a card",
    reference: null,
    note: "Issue 35: the card names the site and the card, the bot's reason, and what the AI will see.",
    onboarded: true,
    entries: vaultCard,
    steps: [],
    start: chatStart,
    until: ".card",
  },
  {
    id: "room-chat",
    title: "A group chat",
    reference: null,
    note: "Issue 37, our own design: each bot's replies under its name and face, and a hand-off notice.",
    onboarded: true,
    entries: roomChat,
    steps: [
      { kind: "press", selector: ".room-tile" },
      { kind: "wait", selector: ".room-speaker" },
    ],
    start: chatStart,
    until: ".room-speaker",
  },
  {
    id: "room-new",
    title: "New group chat",
    reference: null,
    note: "Issue 37: a name, 2 to 8 bots, and the lead who answers when nobody is mentioned.",
    onboarded: true,
    entries: [],
    steps: [
      { kind: "press", selector: "[aria-label='New group chat']" },
      { kind: "wait", selector: ".room-bots" },
    ],
    start: chatStart,
    until: ".room-bots",
  },
  {
    id: "local-approval",
    title: "Approval to act on your computer",
    reference: null,
    note: "Allow once, Always allow (the suggested rule), or Deny with a reason.",
    onboarded: true,
    entries: localApproval,
    steps: [],
    start: chatStart,
    until: ".card",
  },
  {
    id: "teach-menu",
    title: "Composer menu",
    reference: "09-composer-menu.png",
    note: "The composer's + menu, where the device and the gateway can teach a task (#264).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".composer-plus" },
      { kind: "wait", selector: ".bot-menu" },
    ],
    start: ".composer-plus",
    until: ".bot-menu",
  },
  {
    id: "teach-start",
    title: "Teach a task",
    reference: null,
    note: "Composer + › Teach a task: what happens and which model sees the screen (#264).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".composer-plus" },
      { kind: "click", text: "Teach a task" },
      { kind: "wait", selector: ".teach-dialog .teach-privacy" },
    ],
    start: ".composer-plus",
    until: ".teach-dialog .teach-privacy",
  },
  {
    id: "teach-review",
    title: "Teach a task: review",
    reference: null,
    note: "After Stop: the drafted skill to edit, save or discard (#264).",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".composer-plus" },
      { kind: "click", text: "Teach a task" },
      { kind: "click", text: "Start recording" },
      { kind: "wait", selector: ".teach-bar" },
      { kind: "click", text: "Stop" },
      { kind: "wait", selector: ".teach-steps" },
    ],
    start: ".composer-plus",
    until: ".teach-steps",
  },
  {
    id: "phone-chat",
    title: "Phone: chat",
    reference: "mobile/01-chat.png",
    note: "One column; the menu button opens the bots.",
    onboarded: true,
    entries: thread,
    steps: [],
    start: chatStart,
    until: "[role='log']",
    size: PHONE_SIZE,
  },
  {
    id: "phone-drawer",
    title: "Phone: drawer",
    reference: "mobile/02-drawer.png",
    note: "The rail as a drawer, from the menu button.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "press", selector: ".phone-menu-button" }],
    start: chatStart,
    until: ".shell[data-drawer] .sidebar",
    size: PHONE_SIZE,
  },
  {
    id: "phone-panel",
    title: "Phone: bot panel",
    reference: "mobile/03-bot-panel.png",
    note: "The bot panel takes the whole screen.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "press", selector: ".name-pill" }],
    start: chatStart,
    until: "#bot-panel",
    size: PHONE_SIZE,
  },
  {
    id: "phone-bot-menu",
    title: "Phone: bot menu",
    reference: "mobile/04-bot-menu.png",
    note: "The bot menu as a bottom sheet, over the drawer.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".phone-menu-button" },
      { kind: "menu", selector: '.bot-tile[data-bot-id="nova"]' },
    ],
    start: chatStart,
    until: ".bot-menu",
    size: PHONE_SIZE,
  },
  {
    id: "phone-new-bot",
    title: "Phone: new bot",
    reference: "mobile/05-new-bot.png",
    note: "The new-bot dialog as a bottom sheet.",
    onboarded: true,
    entries: thread,
    steps: [
      { kind: "press", selector: ".phone-menu-button" },
      { kind: "press", selector: "[aria-label='New bot']" },
    ],
    start: chatStart,
    until: ".create-bot-dialog",
    size: PHONE_SIZE,
  },
  {
    id: "phone-settings",
    title: "Phone: Settings",
    reference: "mobile/06-settings.png",
    note: "Settings full screen, its pages a row of tabs.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "settings" }],
    start: chatStart,
    until: ".settings-dialog",
    size: PHONE_SIZE,
  },
  {
    id: "phone-message-actions",
    title: "Phone: message actions",
    reference: "mobile/08-message-actions.png",
    note: "A long press on a message opens its actions.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "longpress", selector: ".chat-row[data-side='bot'] .row-content" }],
    start: chatStart,
    until: ".message-sheet",
    size: PHONE_SIZE,
  },
  {
    id: "phone-approval",
    title: "Phone: approval card",
    reference: "mobile/09-approval-card.png",
    note: "A card at phone width.",
    onboarded: true,
    entries: localApproval,
    steps: [],
    start: chatStart,
    until: ".card",
    size: PHONE_SIZE,
  },
  {
    id: "phone-error",
    title: "Phone: error",
    reference: "mobile/10-error.png",
    note: "A failed run at phone width.",
    onboarded: true,
    entries: [
      ...thread.slice(0, 1),
      entry("e6", { kind: "error", message: "The model didn't answer. Try again in a moment." }),
    ],
    steps: [],
    start: chatStart,
    until: "[role='log']",
    size: PHONE_SIZE,
  },
  {
    id: "phone-welcome",
    title: "Phone: welcome",
    reference: "mobile/11-welcome.png",
    note: "Onboarding's first screen at phone width.",
    onboarded: false,
    entries: [],
    steps: [],
    start: "h1.onboarding-wordmark",
    until: "h1.onboarding-wordmark",
    size: PHONE_SIZE,
  },
  {
    id: "tablet-chat",
    title: "Tablet: chat",
    reference: "narrow/01-tablet-chat.png",
    note: "The rail stays.",
    onboarded: true,
    entries: thread,
    steps: [],
    start: chatStart,
    until: "[role='log']",
    size: TABLET_SIZE,
  },
  {
    id: "tablet-panel",
    title: "Tablet: bot panel",
    reference: "narrow/02-tablet-bot-panel.png",
    note: "The bot panel slides over the chat.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "press", selector: ".name-pill" }],
    start: chatStart,
    until: "#bot-panel",
    size: TABLET_SIZE,
  },
  {
    id: "tablet-settings",
    title: "Tablet: Settings",
    reference: "narrow/06-tablet-settings.png",
    note: "Settings at tablet width.",
    onboarded: true,
    entries: thread,
    steps: [{ kind: "settings" }],
    start: chatStart,
    until: ".settings-dialog",
    size: TABLET_SIZE,
  },
];

/** Where bots' computers can run (#170), in its two scenes only. */
export const REVIEW_SANDBOXES = {
  default: "docker",
  providers: [
    { id: "docker", label: "Docker or Podman", needsKey: false, hasKey: false },
    { id: "local", label: "This computer's folder", needsKey: false, hasKey: false },
    { id: "e2b", label: "E2B", needsKey: true, hasKey: true },
    { id: "daytona", label: "Daytona", needsKey: true, hasKey: false },
    { id: "boat", label: "Boat", needsKey: true, hasKey: false },
  ],
};

/** The speech provider's voices and languages (#36), in the voice scenes only. Our own provider's voices, not the
 * reference's names. */
export const REVIEW_VOICES = {
  provider: "local",
  voices: [
    { id: "en_US-amy-medium", name: "Amy", language: "en_US", description: "English, United States" },
    { id: "en_GB-alan-medium", name: "Alan", language: "en_GB", description: "English, Great Britain" },
    { id: "en_US-lessac-medium", name: "Lessac", language: "en_US", description: "English, United States" },
    { id: "en_US-ryan-high", name: "Ryan", language: "en_US", description: "English, United States" },
    { id: "de_DE-thorsten-medium", name: "Thorsten", language: "de_DE", description: "German, Germany" },
    { id: "fr_FR-siwis-medium", name: "Siwis", language: "fr_FR", description: "French, France" },
  ],
};
export const REVIEW_LANGUAGES = [
  { code: "auto", name: "Auto-detect" },
  { code: "en", name: "English" },
  { code: "ar", name: "Arabic" },
  { code: "bn", name: "Bengali" },
  { code: "ca", name: "Catalan" },
  { code: "zh", name: "Chinese" },
  { code: "da", name: "Danish" },
  { code: "nl", name: "Dutch" },
  { code: "fi", name: "Finnish" },
  { code: "fr", name: "French" },
];

/** The account's voice settings (#36), for Settings › Voice. */
export const REVIEW_VOICE_SETTINGS = {
  provider: "local",
  whisperUrl: "http://127.0.0.1:8080",
  piperUrl: "http://127.0.0.1:5000",
  openai: { configured: false },
};
