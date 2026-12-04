// Microsoft through the person's own app registration (#290): Outlook mail, Calendar and OneDrive over Microsoft
// Graph. A public client (no secret), PKCE only. Send and create ask; drafts stay in the mailbox, so they don't.
import { count, list, type OwnAppServiceDef, type OwnAppTool, str } from "./provider.ts";

export const MICROSOFT_URLS = microsoftUrlsAt(
  "https://login.microsoftonline.com/common",
  "https://graph.microsoft.com",
);

/** The sign-in authority (with its tenant, like …/common) and the Graph origin: real ones, or an emulator's. */
export function microsoftUrlsAt(authority: string, graph: string) {
  const a = authority.replace(/\/+$/, "");
  return {
    oauth: { authorize: `${a}/oauth2/v2.0/authorize`, token: `${a}/oauth2/v2.0/token` },
    api: `${graph.replace(/\/+$/, "")}/v1.0/`,
    // Device code (#306): the fallback when the browser can't come back to the gateway.
    device: `${a}/oauth2/v2.0/devicecode`,
  };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const address = (v: unknown) => s(obj(obj(v).emailAddress).address);

/** HTML mail as plain text. */
export const plainText = (html: string): string =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .trim();

const recipients = (xs: string[]) => xs.map((a) => ({ emailAddress: { address: a } }));

const mailArgs = {
  to: { type: "string", description: "Addresses, separated by commas." },
  cc: { type: "string", description: "Addresses to copy, separated by commas." },
  subject: { type: "string" },
  body: { type: "string", description: "The message, plain text." },
};

function message(args: Json): Json {
  const to = list(args, "to");
  if (!to.length) throw new Error("Give to: at least one address.");
  const cc = list(args, "cc");
  return {
    subject: str(args, "subject", false) ?? "",
    body: { contentType: "Text", content: str(args, "body", false) ?? "" },
    toRecipients: recipients(to),
    ...(cc.length ? { ccRecipients: recipients(cc) } : {}),
  };
}

const summary = (m: Json) => ({
  id: s(m.id),
  from: address(m.from),
  subject: s(m.subject),
  received: s(m.receivedDateTime),
  preview: s(m.bodyPreview),
});

const TOOLS: OwnAppTool[] = [
  {
    name: "outlook_search",
    group: "mail",
    description: "Search Outlook mail by words (subject, sender, text); the newest first without words.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, max: { type: "integer", description: "At most 25." } },
    },
    readOnly: true,
    async run(api, args, signal) {
      const q = new URLSearchParams({
        $top: String(count(args, "max", 10, 25)),
        $select: "id,subject,from,receivedDateTime,bodyPreview",
      });
      const query = str(args, "query", false);
      // Graph's $search takes a quoted phrase; quotes inside it would end it.
      if (query) q.set("$search", `"${query.replace(/"/g, " ")}"`);
      else q.set("$orderby", "receivedDateTime desc");
      const r = obj(await api.json("GET", `me/messages?${q}`, undefined, signal));
      return { messages: arr(r.value).map((m) => summary(obj(m))) };
    },
  },
  {
    name: "outlook_read",
    group: "mail",
    description: "Read one Outlook message by its id: who, when, subject and the text.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    readOnly: true,
    async run(api, args, signal) {
      const id = encodeURIComponent(str(args, "id") ?? "");
      const m = obj(
        await api.json(
          "GET",
          `me/messages/${id}?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,body`,
          undefined,
          signal,
        ),
      );
      const body = obj(m.body);
      const text = s(body.contentType).toLowerCase() === "html" ? plainText(s(body.content)) : s(body.content);
      return {
        ...summary(m),
        to: arr(m.toRecipients).map(address),
        cc: arr(m.ccRecipients).map(address),
        text,
      };
    },
  },
  {
    // A draft stays in the person's mailbox until they send it, so it doesn't ask.
    name: "outlook_draft",
    group: "mail",
    description: "Save a draft in Outlook for the person to look over and send.",
    inputSchema: { type: "object", properties: mailArgs, required: ["to"] },
    readOnly: true,
    async run(api, args, signal) {
      const d = obj(await api.json("POST", "me/messages", message(args), signal));
      return { draftId: s(d.id), saved: true };
    },
  },
  {
    name: "outlook_send",
    group: "mail",
    description: "Send an email from the person's Outlook. Asks them first.",
    inputSchema: { type: "object", properties: mailArgs, required: ["to"] },
    readOnly: false,
    describe: (args) =>
      `Send “${String(args.subject ?? "").slice(0, 120)}” to ${list(args, "to").join(", ").slice(0, 200)}`,
    async run(api, args, signal) {
      await api.json("POST", "me/sendMail", { message: message(args), saveToSentItems: true }, signal);
      return { sent: true };
    },
  },
  {
    name: "calendar_list",
    group: "calendar",
    description: "List Outlook Calendar events between two times (ISO 8601; the next 30 days by default).",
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
      const from = str(args, "from", false) ?? new Date().toISOString();
      const to = str(args, "to", false) ?? new Date(Date.parse(from) + 30 * 86_400_000).toISOString();
      if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)))
        throw new Error("from and to must be ISO 8601 times.");
      const q = new URLSearchParams({
        startDateTime: from,
        endDateTime: to,
        $top: String(count(args, "max", 20, 50)),
        $orderby: "start/dateTime",
        $select: "id,subject,start,end,location,attendees,webLink",
      });
      const r = obj(await api.json("GET", `me/calendarView?${q}`, undefined, signal));
      return {
        events: arr(r.value).map((e) => {
          const ev = obj(e);
          return {
            id: s(ev.id),
            subject: s(ev.subject),
            start: s(obj(ev.start).dateTime),
            end: s(obj(ev.end).dateTime),
            timeZone: s(obj(ev.start).timeZone),
            location: s(obj(ev.location).displayName),
            attendees: arr(ev.attendees).map(address),
          };
        }),
      };
    },
  },
  {
    name: "calendar_create",
    group: "calendar",
    description: "Add an event to the Outlook Calendar. Asks the person first. Times are ISO 8601.",
    inputSchema: {
      type: "object",
      properties: {
        subject: { type: "string" },
        start: { type: "string" },
        end: { type: "string" },
        description: { type: "string" },
        location: { type: "string" },
        attendees: { type: "string", description: "Addresses to invite, separated by commas." },
      },
      required: ["subject", "start", "end"],
    },
    readOnly: false,
    describe: (args) =>
      `Add “${String(args.subject ?? "").slice(0, 120)}” from ${String(args.start ?? "")} to ${String(args.end ?? "")}` +
      (list(args, "attendees").length ? `, inviting ${list(args, "attendees").join(", ").slice(0, 200)}` : ""),
    async run(api, args, signal) {
      const start = str(args, "start") ?? "";
      const end = str(args, "end") ?? "";
      if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end)))
        throw new Error("start and end must be ISO 8601 times.");
      // Graph wants a local time and a zone: UTC from the given instant.
      const utc = (t: string) => ({ dateTime: new Date(t).toISOString().replace(/Z$/, ""), timeZone: "UTC" });
      const body: Json = { subject: str(args, "subject"), start: utc(start), end: utc(end) };
      const description = str(args, "description", false);
      const location = str(args, "location", false);
      if (description) body.body = { contentType: "Text", content: description };
      if (location) body.location = { displayName: location };
      const attendees = list(args, "attendees");
      if (attendees.length) body.attendees = attendees.map((a) => ({ emailAddress: { address: a }, type: "required" }));
      const e = obj(await api.json("POST", "me/events", body, signal));
      return { id: s(e.id), link: s(e.webLink), created: true };
    },
  },
  {
    name: "onedrive_search",
    group: "files",
    description: "Find files in OneDrive by words in their name or text.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, max: { type: "integer", description: "At most 50." } },
      required: ["query"],
    },
    readOnly: true,
    async run(api, args, signal) {
      const words = (str(args, "query") ?? "").replace(/'/g, "''");
      const q = new URLSearchParams({
        $top: String(count(args, "max", 20, 50)),
        $select: "id,name,file,folder,webUrl,lastModifiedDateTime,size",
      });
      const r = obj(
        await api.json("GET", `me/drive/root/search(q='${encodeURIComponent(words)}')?${q}`, undefined, signal),
      );
      return {
        files: arr(r.value).map((f) => {
          const x = obj(f);
          return {
            id: s(x.id),
            name: s(x.name),
            type: s(obj(x.file).mimeType) || (x.folder ? "folder" : ""),
            modified: s(x.lastModifiedDateTime),
            link: s(x.webUrl),
          };
        }),
      };
    },
  },
  {
    name: "onedrive_read",
    group: "files",
    description: "Read a OneDrive text file (text, Markdown, CSV, JSON) by its id.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    readOnly: true,
    async run(api, args, signal) {
      const id = encodeURIComponent(str(args, "id") ?? "");
      const meta = obj(await api.json("GET", `me/drive/items/${id}?$select=id,name,file,size`, undefined, signal));
      const type = s(obj(meta.file).mimeType);
      const name = s(meta.name);
      const texty = type.startsWith("text/") || type === "application/json" || /\.(md|txt|csv|json)$/i.test(name);
      if (!texty) return { name, mimeType: type, text: "", note: "This kind of file has no text to read." };
      return { name, mimeType: type, text: await api.text(`me/drive/items/${id}/content`, signal) };
    },
  },
];

export const MICROSOFT: OwnAppServiceDef = {
  id: "microsoft",
  name: "Microsoft",
  catalog: {
    name: "Microsoft: Outlook, Calendar, OneDrive",
    description: "Mail, calendar and files with your own Microsoft app registration. Sending and new events ask first.",
  },
  // offline_access gives the refresh token; User.Read says who signed in.
  baseScopes: ["openid", "email", "offline_access", "User.Read"],
  scopes: {
    mail: ["Mail.ReadWrite", "Mail.Send"],
    calendar: ["Calendars.ReadWrite"],
    files: ["Files.Read"],
  },
  extraAuthorizeParams: { response_mode: "query", prompt: "select_account" },
  secretAllowed: false,
  tools: TOOLS,
  async whoAmI(api, signal) {
    const me = obj(await api.json("GET", "me?$select=mail,userPrincipalName", undefined, signal));
    return s(me.mail) || s(me.userPrincipalName) || undefined;
  },
};
