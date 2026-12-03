// Invite links (#283, #286): <gateway>/#join=<token>. The token rides in the fragment, which browsers never send,
// so it stays out of every server's logs. Pure, so the web, desktop and phone apps share and test it.

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The gateway's address and the invite token in a pasted or opened link; undefined when it isn't one. */
export function parseInviteLink(text: string): { url: string; token: string } | undefined {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  const token = new URLSearchParams(u.hash.slice(1)).get("join") ?? "";
  if (!TOKEN.test(token)) return undefined;
  return { url: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, token };
}

/** The token in this page's own fragment (the web app opened from an invite link). */
export function inviteTokenIn(hash: string): string | undefined {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("join") ?? "";
  return TOKEN.test(token) ? token : undefined;
}
