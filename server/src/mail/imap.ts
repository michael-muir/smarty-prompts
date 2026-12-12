// An IMAP mailbox (#280) through imapflow: TLS only, the inbox opened read-only, IDLE when the server offers it.
import type { ConnectionOptions } from "node:tls";
import { ImapFlow } from "imapflow";
import type { MailMessage, MailSummary } from "../types.ts";
import {
  abortError,
  LIST_LIMIT,
  MAX_MESSAGE_BYTES,
  MailError,
  type MailSource,
  parseHeaders,
  parseMessage,
  TOO_BIG,
  toSecond,
} from "./source.ts";

export const IMAP_PORT = 993;
/** IMAP SINCE is by day: at most this many of that day's newest messages are read to find the new ones. */
const SEARCH_CAP = 200;
const HEADERS = ["message-id", "from", "subject", "date", "to", "cc", "delivered-to"];
const TIMEOUT_MS = 20_000;

export interface ImapOptions {
  host: string;
  port?: number;
  user: string;
  pass: string;
  /** For tests: the certificate authority the emulator uses. TLS itself can't be turned off. */
  tls?: Pick<ConnectionOptions, "ca">;
  /** Names the mailbox in logs (never the user name or password). */
  label: string;
}

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPROTO",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "NoConnection",
  "ConnectionTimeout",
  "GreetingTimeout",
]);

/** An imapflow error as a MailError, logged by mailbox and class only: its text can echo what was sent. */
function mailErrorOf(err: unknown, label: string): MailError {
  if (err instanceof MailError) return err;
  const e = (typeof err === "object" && err !== null ? err : {}) as {
    authenticationFailed?: unknown;
    code?: unknown;
    name?: unknown;
  };
  const reason = e.authenticationFailed
    ? "signin"
    : typeof e.code === "string" && NETWORK_CODES.has(e.code)
      ? "unreachable"
      : "other";
  console.warn(`Mailbox ${label}: IMAP ${reason} (${typeof e.name === "string" ? e.name : "error"}).`);
  return new MailError(reason);
}

export class ImapSource implements MailSource {
  private readonly opts: ImapOptions;
  private client: ImapFlow | undefined;
  private opening: Promise<ImapFlow> | undefined;

  constructor(opts: ImapOptions) {
    this.opts = opts;
  }

  async check(signal: AbortSignal): Promise<{ address: string }> {
    await this.run(signal, async () => undefined);
    return { address: this.opts.user };
  }

  list(sinceMs: number, signal: AbortSignal): Promise<MailSummary[]> {
    // INTERNALDATE has whole seconds: mail from the same second as `since` counts.
    const since = toSecond(sinceMs);
    return this.run(signal, async (client) => {
      // SINCE is a day in the server's view: a day early covers any time zone, the exact cut comes after.
      const found = await client.search({ since: new Date(since - 24 * 60 * 60_000) }, { uid: true });
      const uids = (found || []).sort((a, b) => a - b).slice(-SEARCH_CAP);
      if (uids.length === 0) return [];
      const out: MailSummary[] = [];
      for (const msg of await client.fetchAll(
        uids.join(","),
        { uid: true, internalDate: true, headers: HEADERS },
        { uid: true },
      )) {
        const arrived = dateOf(msg.internalDate);
        if (arrived < since || !msg.headers) continue;
        out.push(await parseHeaders(String(msg.uid), msg.headers, arrived));
      }
      return out.sort((a, b) => a.date - b.date || Number(a.id) - Number(b.id)).slice(0, LIST_LIMIT);
    });
  }

  fetch(id: string, signal: AbortSignal): Promise<MailMessage> {
    return this.run(signal, async (client) => {
      if (!/^\d+$/.test(id)) throw new MailError("other", "That email isn't in the mailbox any more.");
      // The size first, so a huge email isn't read into memory.
      const sized = await client.fetchOne(id, { uid: true, size: true }, { uid: true });
      if (sized === false) throw new MailError("other", "That email isn't in the mailbox any more.");
      if ((sized.size ?? 0) > MAX_MESSAGE_BYTES) throw new MailError("other", TOO_BIG);
      const msg = await client.fetchOne(id, { uid: true, internalDate: true, source: true }, { uid: true });
      if (msg === false || !msg.source) throw new MailError("other", "That email isn't in the mailbox any more.");
      return parseMessage(id, msg.source, dateOf(msg.internalDate));
    });
  }

  /** IDLE until the server says mail came, `ms` passes or the signal fires; "unsupported" without IDLE. */
  wait(signal: AbortSignal, ms: number): Promise<"new" | "timeout" | "unsupported"> {
    return this.run(signal, (client) => {
      if (!client.capabilities.has("IDLE")) return Promise.resolve("unsupported" as const);
      return new Promise<"new" | "timeout">((resolve, reject) => {
        const timer = setTimeout(() => finish("timeout"), ms);
        const onExists = () => finish("new");
        const onClose = () => fail(new MailError("unreachable"));
        function finish(how: "new" | "timeout") {
          cleanup();
          resolve(how);
        }
        function fail(err: unknown) {
          cleanup();
          reject(err);
        }
        function cleanup() {
          clearTimeout(timer);
          client.off("exists", onExists);
          client.off("close", onClose);
        }
        client.on("exists", onExists);
        client.on("close", onClose);
        // Ends when the next command is sent (imapflow breaks IDLE for it) or the connection closes.
        client.idle().catch((err: unknown) => fail(err));
      });
    });
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.opening = undefined;
    if (!client) return;
    try {
      await client.logout();
    } catch {
      // A connection already gone has nothing to log out of.
      client.close();
    }
  }

  /** Runs `fn` on an open connection; an abort closes the connection at once. */
  private async run<T>(signal: AbortSignal, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    if (signal.aborted) throw abortError(signal);
    const onAbort = () => {
      const client = this.client;
      this.client = undefined;
      this.opening = undefined;
      client?.close();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const client = await this.open();
      const out = await fn(client);
      if (signal.aborted) throw abortError(signal);
      return out;
    } catch (err) {
      if (signal.aborted) throw abortError(signal);
      // A broken connection is opened again next time.
      if (!(err instanceof MailError) || err.reason !== "other") await this.close().catch(() => undefined);
      throw mailErrorOf(err, this.opts.label);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private open(): Promise<ImapFlow> {
    if (this.client?.usable) return Promise.resolve(this.client);
    if (this.opening) return this.opening;
    const client = new ImapFlow({
      host: this.opts.host,
      port: this.opts.port ?? IMAP_PORT,
      secure: true,
      ...(this.opts.tls ? { tls: this.opts.tls } : {}),
      auth: { user: this.opts.user, pass: this.opts.pass },
      logger: false,
      disableAutoIdle: true,
      disableCompression: true,
      clientInfo: { name: "SmartyPrompts" },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: 30 * 60_000,
    });
    // Without a listener an error on an idle connection would end the process; the next call reports it.
    client.on("error", () => undefined);
    const opening = (async () => {
      await client.connect();
      await client.mailboxOpen("INBOX", { readOnly: true });
      this.client = client;
      return client;
    })();
    this.opening = opening;
    opening.then(
      () => {
        if (this.opening === opening) this.opening = undefined;
      },
      () => {
        if (this.opening === opening) this.opening = undefined;
        client.close();
      },
    );
    return opening;
  }
}

function dateOf(d: Date | string | undefined): number {
  const t = d instanceof Date ? d.getTime() : typeof d === "string" ? Date.parse(d) : Number.NaN;
  return Number.isFinite(t) ? t : Date.now();
}
