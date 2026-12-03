// The HTTP side of the Gmail and Outlook mailboxes (#280): a bearer token from the connector, answers as JSON or bytes.
import { abortError, MailError } from "./source.ts";

/**
 * A connector's current access token. #289 and #290 own the sign-in; they can pass one that refreshes. Throws
 * MailError("signin") when there's none.
 */
export type MailTokens = (connectorId: string, signal: AbortSignal) => Promise<string>;

export interface RestOptions {
  connectorId: string;
  tokens: MailTokens;
  /** Names the mailbox in logs. */
  label: string;
  /** For tests: the API's base URL and fetch. */
  base?: string;
  fetch?: typeof fetch;
}

const TIMEOUT_MS = 20_000;

/** GETs `path` with the connector's token; JSON (or bytes with `raw`) back, or a MailError without the server's text. */
export async function restGet(opts: RestOptions, url: string, signal: AbortSignal, raw: true): Promise<Buffer>;
export async function restGet(opts: RestOptions, url: string, signal: AbortSignal, raw?: false): Promise<unknown>;
export async function restGet(opts: RestOptions, url: string, signal: AbortSignal, raw = false): Promise<unknown> {
  if (signal.aborted) throw abortError(signal);
  const token = await opts.tokens(opts.connectorId, signal);
  if (signal.aborted) throw abortError(signal);
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: raw ? "*/*" : "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (err) {
    if (signal.aborted) throw abortError(signal);
    console.warn(`Mailbox ${opts.label}: couldn't reach the mail API (${err instanceof Error ? err.name : "error"}).`);
    throw new MailError("unreachable");
  }
  if (!res.ok) {
    // The body is dropped unread: it can quote the request.
    await res.body?.cancel().catch(() => undefined);
    console.warn(`Mailbox ${opts.label}: the mail API answered ${res.status}.`);
    if (res.status === 401 || res.status === 403) {
      throw new MailError("signin", "The mailbox's sign-in has expired. Connect the account again.");
    }
    if (res.status === 404) throw new MailError("other", "That email isn't in the mailbox any more.");
    throw new MailError(res.status >= 500 || res.status === 429 ? "unreachable" : "other");
  }
  try {
    return raw ? Buffer.from(await res.arrayBuffer()) : await res.json();
  } catch {
    if (signal.aborted) throw abortError(signal);
    console.warn(`Mailbox ${opts.label}: the mail API's answer couldn't be read.`);
    throw new MailError("other");
  }
}

/** A connector's saved OAuth tokens: the access token, or MailError("signin"). */
export function tokenFrom(saved: unknown): string {
  const t =
    typeof saved === "object" && saved !== null ? (saved as { access_token?: unknown }).access_token : undefined;
  if (typeof t !== "string" || t === "") {
    throw new MailError("signin", "The account isn't signed in. Connect it again.");
  }
  return t;
}

export const asObject = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const asString = (v: unknown): string => (typeof v === "string" ? v : "");
