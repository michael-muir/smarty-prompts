// The new part of an email (#384): HTML turned into text, quoted history and signatures cut off. Heuristic and pure;
// the bot still gets the whole message in its inbox file when it needs more.

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTML as plain text: blocks and breaks become new lines, quoted blocks are dropped, entities decoded. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, "")
      // Quoted history in replies from most mail apps.
      .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, "")
      .replace(/<div\b[^>]*class=["'][^"']*gmail_quote[^"']*["'][\s\S]*$/i, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "- ")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/[ \t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) return fromCode(Number.parseInt(name.slice(2), 16), whole);
    if (name.startsWith("#")) return fromCode(Number.parseInt(name.slice(1), 10), whole);
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function fromCode(code: number, whole: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

/** A line that starts the quoted history: everything from it on is cut. */
const HISTORY: readonly RegExp[] = [
  /^-{2,}\s*(original message|forwarded message)\s*-{2,}\s*$/i,
  /^_{10,}\s*$/,
  /^begin forwarded message:?\s*$/i,
];

/**
 * The part of an email the sender just wrote: the text before `On … wrote:`, an Outlook `From:` / `Sent:` block or an
 * "Original Message" line, without `>` quoted lines, and before a `-- ` signature line.
 */
export function newPart(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const t = line.trim();
    if (HISTORY.some((r) => r.test(t))) break;
    // "On Mon, 1 Dec 2026 at 10:00, Ann <ann@x.dev> wrote:", which some apps wrap over two lines.
    if (/^on\s.+wrote:\s*$/i.test(t)) break;
    if (/^on\s/i.test(t) && /wrote:\s*$/i.test((lines[i + 1] ?? "").trim())) break;
    // Outlook's header block: From: … then Sent: or Date: within the next lines.
    if (/^\*?from:\*?\s/i.test(t) && lines.slice(i + 1, i + 5).some((l) => /^\*?(sent|date):\*?\s/i.test(l.trim()))) {
      break;
    }
    // The signature separator is "-- " (dash dash space); many apps drop the space.
    if (line === "-- " || t === "--") break;
    if (t.startsWith(">")) continue;
    out.push(line);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The new part of a parsed email: plain text preferred, HTML converted when there's none. */
export function messageText(m: { text: string; html?: string }): string {
  const plain = m.text.trim() ? m.text : m.html ? htmlToText(m.html) : "";
  return newPart(plain);
}
