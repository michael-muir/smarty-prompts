// The phone app's links and addresses (issue 176): smartyprompts:// deep links, and which gateway addresses are safe.
// Pure, so it's tested without a phone.

export type DeepLink =
  | { kind: "pair"; gateway: string; code: string }
  | { kind: "bot"; botId: string; entryId?: string };

/** smartyprompts://pair?gateway=…&code=… or smartyprompts://bot/<id>?entry=<id>; anything else is ignored. */
export function parseDeepLink(text: string): DeepLink | undefined {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== "smartyprompts:") return undefined;
  // smartyprompts://pair?… puts "pair" in the host; smartyprompts:pair?… in the path.
  const [head, ...rest] = `${u.host}${u.pathname}`.split("/").filter(Boolean);
  if (head === "pair") {
    const gateway = u.searchParams.get("gateway");
    const code = u.searchParams.get("code");
    return gateway && code ? { kind: "pair", gateway, code } : undefined;
  }
  if (head === "bot" && rest[0] && /^[\w.-]{1,200}$/.test(rest[0])) {
    const entry = u.searchParams.get("entry");
    return { kind: "bot", botId: rest[0], ...(entry ? { entryId: entry } : {}) };
  }
  return undefined;
}

const PRIVATE_V4 = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** https anywhere; plain http only on the local network, where the token doesn't cross the internet. */
export function checkGateway(text: string): { ok: true; url: string } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return { ok: false, reason: "That isn't an address. It looks like https://bots.example.com" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "Use an https:// address." };
  const host = u.hostname.toLowerCase();
  const local = host === "localhost" || host.endsWith(".local") || PRIVATE_V4.test(host);
  if (u.protocol === "http:" && !local) {
    return { ok: false, reason: "Use https:// for a server outside your network." };
  }
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}
