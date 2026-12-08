// Message mapping for bridges (#320): pure functions from Markdown to each app's markup and back, splits at an
// app's length limit, and the files a reply points at. Adapters call `toMarkup` on `OutMessage.text` and
// `fromApp` on what they receive; the core splits before sending.
import type { BridgeKind } from "../types.ts";

type Segment =
  | { kind: "block"; lang: string; text: string }
  | { kind: "inline"; text: string }
  | { kind: "plain"; text: string };

const CODE = /```([\w+#.-]*)\n?([\s\S]*?)```|`([^`\n]+)`/g;

/** Markdown cut into code (left alone) and the rest (converted). */
function segments(md: string): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const m of md.matchAll(CODE)) {
    const start = m.index ?? 0;
    if (start > at) out.push({ kind: "plain", text: md.slice(at, start) });
    if (m[3] !== undefined) out.push({ kind: "inline", text: m[3] });
    else out.push({ kind: "block", lang: m[1] ?? "", text: m[2] ?? "" });
    at = start + m[0].length;
  }
  if (at < md.length) out.push({ kind: "plain", text: md.slice(at) });
  return out;
}

const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const HEADING = /^#{1,6}[ \t]+(.+?)[ \t]*#*$/gm;
// Markers that must not be read as italics once bold is converted (kept out of any real text).
const B = "\u0001";

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Telegram's HTML parse mode: only b, i, s, code, pre and a; everything else escaped. */
export function toTelegramHtml(md: string): string {
  return segments(md)
    .map((s) => {
      if (s.kind === "inline") return `<code>${html(s.text)}</code>`;
      if (s.kind === "block") return `<pre>${html(s.text.replace(/\n$/, ""))}</pre>`;
      return html(s.text)
        .replace(HEADING, "<b>$1</b>")
        .replace(LINK, (_m, t: string, u: string) => `<a href="${u.replace(/"/g, "&quot;")}">${t}</a>`)
        .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a?: string, b?: string) => `<b>${a ?? b}</b>`)
        .replace(/~~(.+?)~~/g, "<s>$1</s>")
        .replace(
          /(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\w)|(^|\W)_(?!\s)([^_\n]+?)_(?!\w)/g,
          (_m: string, p1?: string, a?: string, p2?: string, b?: string) =>
            a !== undefined ? `${p1 ?? ""}<i>${a}</i>` : `${p2 ?? ""}<i>${b ?? ""}</i>`,
        );
    })
    .join("");
}

/** Slack's mrkdwn: *bold*, _italic_, ~strike~, <url|text>; &, < and > escaped. */
export function toSlack(md: string): string {
  return segments(md)
    .map((s) => {
      if (s.kind === "inline") return `\`${s.text}\``;
      if (s.kind === "block") return `\`\`\`${s.text.replace(/\n$/, "")}\`\`\``;
      return html(s.text)
        .replace(HEADING, `${B}$1${B}`)
        .replace(LINK, "<$2|$1>")
        .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a?: string, b?: string) => `${B}${a ?? b}${B}`)
        .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1_$2_")
        .replace(/~~(.+?)~~/g, "~$1~")
        .replaceAll(B, "*");
    })
    .join("");
}

/** Discord reads Markdown itself; headings, links, bold and code all show. */
export const toDiscord = (md: string): string => md;

/** Teams renders Markdown in a message's text. */
export const toTeams = (md: string): string => md;

/** A reply's Markdown in the app's own markup. */
export function toMarkup(kind: BridgeKind, md: string): string {
  if (kind === "telegram") return toTelegramHtml(md);
  if (kind === "slack") return toSlack(md);
  if (kind === "discord") return toDiscord(md);
  return toTeams(md);
}

const unescapeHtml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** What a person wrote, from the app's own markup into the plain Markdown a bot reads. */
export function fromApp(kind: BridgeKind, text: string): string {
  if (kind === "slack") {
    return unescapeHtml(
      text
        .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, "[$2]($1)")
        .replace(/<((?:https?|mailto):[^>]+)>/g, "$1")
        .replace(/<[@#!][^|>]*\|([^>]+)>/g, "@$1"),
    );
  }
  if (kind === "teams") {
    return unescapeHtml(
      text
        .replace(/<at>(.*?)<\/at>/g, "@$1")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>\s*<p>/gi, "\n\n")
        .replace(/<[^>]+>/g, ""),
    ).trim();
  }
  return text;
}

/**
 * Cuts text into pieces no longer than `limit`, at a paragraph, line or word break where one is near. A code block
 * cut in two is closed and opened again, so each piece renders on its own.
 */
export function splitText(text: string, limit: number): string[] {
  const max = Math.max(16, limit);
  const out: string[] = [];
  let rest = text.trim();
  let reopen = "";
  while (rest) {
    rest = reopen + rest;
    reopen = "";
    if (rest.length <= max) {
      out.push(rest);
      break;
    }
    const room = max - 4; // for a closing fence
    let cut = breakAt(rest, room);
    let piece = rest.slice(0, cut).trimEnd();
    if (!piece) {
      cut = room;
      piece = rest.slice(0, cut);
    }
    if ((piece.match(/```/g)?.length ?? 0) % 2 === 1) {
      piece += "\n```";
      reopen = "```\n";
    }
    out.push(piece);
    rest = rest.slice(cut).trimStart();
  }
  return out;
}

function breakAt(text: string, room: number): number {
  for (const sep of ["\n\n", "\n", " "]) {
    const i = text.lastIndexOf(sep, room);
    if (i > room / 2) return i;
  }
  return room;
}

/** Workspace files a reply links to (`[report](out/report.pdf)`, `![chart](chart.png)`): relative paths only. */
export function linkedFiles(md: string): string[] {
  const found = new Set<string>();
  for (const s of segments(md)) {
    if (s.kind !== "plain") continue;
    for (const m of s.text.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      const target = decodeTarget(m[1] ?? "");
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/") || target.startsWith("#")) continue;
      const clean = target.replace(/^\.\//, "");
      if (clean.split("/").includes("..")) continue;
      found.add(clean);
    }
  }
  return [...found];
}

function decodeTarget(t: string): string {
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
}

/** A file name safe to save in the bot's inbox: no folders, no odd characters. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    .replace(/[^\w.\- ]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 100);
  return clean || "file";
}
