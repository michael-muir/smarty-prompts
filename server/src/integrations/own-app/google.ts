// Google through the person's own OAuth app (#289): Gmail search/read/draft/send, Calendar list/create, Drive
// search/read, as tools over Google's REST APIs. Send and create ask; drafts don't leave the mailbox, so they don't.
import { count, list, type OwnAppApi, type OwnAppServiceDef, type OwnAppTool, str } from "./provider.ts";

export const GOOGLE_URLS = {
  oauth: { authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" },
  api: "https://www.googleapis.com",
};

/** The same paths on another origin: an emulator in tests, or a proxy. */
export function googleUrlsAt(base: string) {
  const b = base.replace(/\/+$/, "");
  return { oauth: { authorize: `${b}/o/oauth2/v2/auth`, token: `${b}/oauth2/token` }, api: `${b}/` };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** One header line's value: no line breaks (they'd add headers), non-ASCII as RFC 2047. */
export function headerValue(v: string): string {
  const flat = v.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(flat) ? flat : `=?UTF-8?B?${Buffer.from(flat, "utf8").toString("base64")}?=`;
}

/** A plain-text email as base64url MIME, for Gmail's `raw`. */
export function mimeMessage(m: { to: string[]; cc?: string[]; subject: string; body: string }): string {
  const lines = [
    `To: ${headerValue(m.to.join(", "))}`,
    ...(m.cc?.length ? [`Cc: ${headerValue(m.cc.join(", "))}`] : []),
    `Subject: ${headerValue(m.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(m.body, "utf8").toString("base64"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

const header = (payload: Json, name: string): string =>
  s(
    arr(payload.headers)
      .map(obj)
      .find((h) => s(h.name).toLowerCase() === name.toLowerCase())?.value,
  );

/** The text of a Gmail message payload: text/plain parts, else text/html with the tags taken out. */
export function messageText(payload: Json): string {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (p: Json) => {
    const data = s(obj(p.body).data);
    const type = s(p.mimeType);
    if (data && type === "text/plain") plain.push(Buffer.from(data, "base64url").toString("utf8"));
    else if (data && type === "text/html") html.push(Buffer.from(data, "base64url").toString("utf8"));
    for (const part of arr(p.parts)) walk(obj(part));
  };
  walk(payload);
  if (plain.length) return plain.join("\n");
  return html
    .join("\n")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

const mailArgs = {
  to: { type: "string", description: "Addresses, separated by commas." },
  cc: { type: "string", description: "Addresses to copy, separated by commas." },
  subject: { type: "string" },
  body: { type: "string", description: "The message, plain text." },
};

function letter(args: Json) {
  const to = list(args, "to");
  if (!to.length) throw new Error("Give to: at least one address.");
  return { to, cc: list(args, "cc"), subject: str(args, "subject", false) ?? "", body: str(args, "body", false) ?? "" };
}

const letterLine = (verb: string, args: Json) =>
  `${verb} “${String(args.subject ?? "").slice(0, 120)}” to ${list(args, "to").join(", ").slice(0, 200)}`;

async function messageSummary(api: OwnAppApi, id: string, signal: AbortSignal) {
  const m = obj(
    await api.json(
      "GET",
      `gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
      undefined,
      signal,
    ),
  );
  const payload = obj(m.payload);
  return {
    id,
    threadId: s(m.threadId),
    from: header(payload, "From"),
    subject: header(payload, "Subject"),
    date: header(payload, "Date"),
    snippet: s(m.snippet),
  };
}

const TOOLS: OwnAppTool[] = [
  {
    name: "gmail_search",
    group: "mail",
    description: "Search Gmail with Gmail's search words (from:, subject:, newer_than:2d, is:unread…).",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, max: { type: "integer", description: "At most 25." } },
    },
    readOnly: true,
    async run(api, args, signal) {
      const q = new URLSearchParams({ maxResults: String(count(args, "max", 10, 25)) });
      const query = str(args, "query", false);
      if (query) q.set("q", query);
      const found = obj(await api.json("GET", `gmail/v1/users/me/messages?${q}`, undefined, signal));
      const ids = arr(found.messages)
        .map((m) => s(obj(m).id))
        .filter(Boolean);
      return { messages: await Promise.all(ids.map((id) => messageSummary(api, id, signal))) };
    },
  },
  {
    name: "gmail_read",
    group: "mail",
    description: "Read one Gmail message by its id: who, when, subject and the text.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    readOnly: true,
    async run(api, args, signal) {
      const id = str(args, "id") ?? "";
      const m = obj(
        await api.json("GET", `gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`, undefined, signal),
      );
      const payload = obj(m.payload);
      return {
        id,
        threadId: s(m.threadId),
        from: header(payload, "From"),
        to: header(payload, "To"),
        subject: header(payload, "Subject"),
        date: header(payload, "Date"),
        text: messageText(payload),
      };
    },
  },
  {
    // A draft stays in the person's mailbox until they send it, so it doesn't ask.
    name: "gmail_draft",
    group: "mail",
    description: "Save a draft in Gmail for the person to look over and send.",
    inputSchema: { type: "object", properties: mailArgs, required: ["to"] },
    readOnly: true,
    async run(api, args, signal) {
      const raw = mimeMessage(letter(args));
      const d = obj(await api.json("POST", "gmail/v1/users/me/drafts", { message: { raw } }, signal));
      return { draftId: s(d.id), saved: true };
    },
  },
  {
    name: "gmail_send",
    group: "mail",
    description: "Send an email from the person's Gmail. Asks them first.",
    inputSchema: { type: "object", properties: mailArgs, required: ["to"] },
    readOnly: false,
    describe: (args) => letterLine("Send", args),
    async run(api, args, signal) {
      const raw = mimeMessage(letter(args));
      const m = obj(await api.json("POST", "gmail/v1/users/me/messages/send", { raw }, signal));
      return { id: s(m.id), sent: true };
    },
  },
  {
    name: "calendar_list",
    group: "calendar",
    description: "List events on the primary Google Calendar between two times (ISO 8601; from now by default).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        max: { type: "integer", description: "At most 50." },
      },
    },
    readOnly: true,
    async run(api, args, signal) {
      const q = new URLSearchParams({
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: String(count(args, "max", 20, 50)),
        timeMin: str(args, "from", false) ?? new Date().toISOString(),
      });
      const to = str(args, "to", false);
      if (to) q.set("timeMax", to);
      const r = obj(await api.json("GET", `calendar/v3/calendars/primary/events?${q}`, undefined, signal));
      return {
        events: arr(r.items).map((e) => {
          const ev = obj(e);
          return {
            id: s(ev.id),
            summary: s(ev.summary),
            start: s(obj(ev.start).dateTime) || s(obj(ev.start).date),
            end: s(obj(ev.end).dateTime) || s(obj(ev.end).date),
            location: s(ev.location),
            attendees: arr(ev.attendees).map((a) => s(obj(a).email)),
          };
        }),
      };
    },
  },
  {
    name: "calendar_create",
    group: "calendar",
    description: "Add an event to the primary Google Calendar. Asks the person first. Times are ISO 8601.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        start: { type: "string" },
        end: { type: "string" },
        description: { type: "string" },
        location: { type: "string" },
        attendees: { type: "string", description: "Addresses to invite, separated by commas." },
      },
      required: ["summary", "start", "end"],
    },
    readOnly: false,
    describe: (args) =>
      `Add “${String(args.summary ?? "").slice(0, 120)}” from ${String(args.start ?? "")} to ${String(args.end ?? "")}` +
      (list(args, "attendees").length ? `, inviting ${list(args, "attendees").join(", ").slice(0, 200)}` : ""),
    async run(api, args, signal) {
      const start = str(args, "start") ?? "";
      const end = str(args, "end") ?? "";
      if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end)))
        throw new Error("start and end must be ISO 8601 times.");
      const body: Json = {
        summary: str(args, "summary"),
        start: { dateTime: start },
        end: { dateTime: end },
      };
      const description = str(args, "description", false);
      const location = str(args, "location", false);
      if (description) body.description = description;
      if (location) body.location = location;
      const attendees = list(args, "attendees");
      if (attendees.length) body.attendees = attendees.map((email) => ({ email }));
      const e = obj(await api.json("POST", "calendar/v3/calendars/primary/events", body, signal));
      return { id: s(e.id), link: s(e.htmlLink), created: true };
    },
  },
  {
    name: "drive_search",
    group: "files",
    description: "Find files in Google Drive whose name or text has these words.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, max: { type: "integer", description: "At most 50." } },
      required: ["query"],
    },
    readOnly: true,
    async run(api, args, signal) {
      const words = (str(args, "query") ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      const q = new URLSearchParams({
        q: `(name contains '${words}' or fullText contains '${words}') and trashed = false`,
        pageSize: String(count(args, "max", 20, 50)),
        fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
      });
      const r = obj(await api.json("GET", `drive/v3/files?${q}`, undefined, signal));
      return { files: arr(r.files).map(obj) };
    },
  },
  {
    name: "drive_read",
    group: "files",
    description: "Read a Google Drive file's text by its id (Google Docs, Sheets as CSV, and text files).",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    readOnly: true,
    async run(api, args, signal) {
      const id = encodeURIComponent(str(args, "id") ?? "");
      const meta = obj(await api.json("GET", `drive/v3/files/${id}?fields=id,name,mimeType`, undefined, signal));
      const type = s(meta.mimeType);
      const exportAs: Record<string, string> = {
        "application/vnd.google-apps.document": "text/plain",
        "application/vnd.google-apps.spreadsheet": "text/csv",
        "application/vnd.google-apps.presentation": "text/plain",
      };
      const as = exportAs[type];
      let text: string;
      if (as) text = await api.text(`drive/v3/files/${id}/export?mimeType=${encodeURIComponent(as)}`, signal);
      else if (type.startsWith("text/") || type === "application/json")
        text = await api.text(`drive/v3/files/${id}?alt=media`, signal);
      else return { name: s(meta.name), mimeType: type, text: "", note: "This kind of file has no text to read." };
      return { name: s(meta.name), mimeType: type, text };
    },
  },
];

export const GOOGLE: OwnAppServiceDef = {
  id: "google",
  name: "Google",
  catalog: {
    name: "Google: Gmail, Calendar, Drive",
    description: "Mail, calendar and files with your own Google OAuth app. Sending and new events ask first.",
  },
  baseScopes: ["openid", "email"],
  scopes: {
    // gmail.send lets an email bridge reply (#385); connections made before it was asked for must reconnect.
    mail: [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/gmail.send",
    ],
    calendar: ["https://www.googleapis.com/auth/calendar.events"],
    files: ["https://www.googleapis.com/auth/drive.readonly"],
  },
  // A refresh token every time, so the connection outlives the first hour.
  extraAuthorizeParams: { access_type: "offline", prompt: "consent" },
  secretAllowed: true,
  tools: TOOLS,
  async whoAmI(api, signal) {
    const me = obj(await api.json("GET", "oauth2/v2/userinfo", undefined, signal));
    return s(me.email) || undefined;
  },
};
