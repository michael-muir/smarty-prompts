// A local IMAP server for tests (#280): TLS with a test-only certificate for 127.0.0.1, one user, one INBOX. It
// speaks the subset imapflow uses to watch a mailbox: CAPABILITY, LOGIN, LIST, EXAMINE/SELECT, UID SEARCH SINCE,
// UID FETCH (UID, INTERNALDATE, BODY.PEEK[] and BODY.PEEK[HEADER.FIELDS (…)]), IDLE, NOOP and LOGOUT.
import { readFileSync } from "node:fs";
import { createServer as createNetServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:tls";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
/** The certificate authority a client trusts to reach the emulator (the certificate is its own). */
export const TEST_CA = fixture("test-cert.pem");

export interface EmulatedMessage {
  uid: number;
  raw: string;
  /** When the server got it. */
  internalDate: Date;
}

export interface ImapEmulatorOptions {
  user: string;
  pass: string;
  /** Offer IDLE (default true). */
  idle?: boolean;
  /** Speak plain IMAP without TLS: a server a client must refuse. */
  plain?: boolean;
}

export interface ImapEmulator {
  port: number;
  messages: EmulatedMessage[];
  /** Every command line a client sent, LOGIN with its password replaced. */
  commands: string[];
  /** Adds a message; clients in IDLE hear of it at once. */
  add(raw: string, internalDate?: Date): EmulatedMessage;
  /** Connections open now. */
  connections(): number;
  close(): Promise<void>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const imapDate = (d: Date) =>
  `${pad(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}:${pad(d.getUTCSeconds())} +0000`;

/** Splits IMAP arguments: atoms, "quoted strings" and literals already inlined as {n}\r\n<bytes>. */
function astrings(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === " ") {
      i++;
    } else if (s[i] === '"') {
      let v = "";
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\") i++;
        v += s[i] ?? "";
        i++;
      }
      out.push(v);
      i++;
    } else if (s[i] === "{") {
      const m = /^\{(\d+)\+?\}\r\n/.exec(s.slice(i));
      if (!m?.[1]) break;
      const n = Number(m[1]);
      const start = i + m[0].length;
      out.push(s.slice(start, start + n));
      i = start + n;
    } else {
      const end = s.indexOf(" ", i);
      out.push(end < 0 ? s.slice(i) : s.slice(i, end));
      i = end < 0 ? s.length : end;
    }
  }
  return out;
}

/** UIDs in a sequence set like "1,3:5,7:*". */
function uidsIn(set: string, all: number[]): number[] {
  const max = Math.max(0, ...all);
  const want = new Set<number>();
  for (const part of set.split(",")) {
    const [a, b] = part.split(":");
    const lo = a === "*" ? max : Number(a);
    const hi = b === undefined ? lo : b === "*" ? max : Number(b);
    for (const u of all) if (u >= Math.min(lo, hi) && u <= Math.max(lo, hi)) want.add(u);
  }
  return all.filter((u) => want.has(u));
}

function headerFields(raw: string, names: string[]): string {
  const head = raw.split(/\r?\n\r?\n/)[0] ?? "";
  const lines = head.split(/\r?\n(?![ \t])/);
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const kept = lines.filter((l) => wanted.has(l.slice(0, l.indexOf(":")).trim().toLowerCase()));
  return `${kept.join("\r\n")}\r\n\r\n`;
}

export async function startImapEmulator(opts: ImapEmulatorOptions): Promise<ImapEmulator> {
  const messages: EmulatedMessage[] = [];
  const commands: string[] = [];
  const sockets = new Set<Socket>();
  const idlers = new Set<Socket>();
  let nextUid = 1;
  const caps = `IMAP4rev1${opts.idle === false ? "" : " IDLE"}`;

  const handle = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      idlers.delete(socket);
    });
    socket.on("error", () => undefined);
    const write = (s: string) => {
      if (!socket.destroyed) socket.write(s);
    };
    let buffer = Buffer.alloc(0);
    let authed = false;
    let idleTag: string | undefined;
    write(`* OK [CAPABILITY ${caps}] SmartyPrompts IMAP emulator ready\r\n`);

    const command = (line: string) => {
      if (idleTag !== undefined) {
        if (line.trim().toUpperCase() === "DONE") {
          write(`${idleTag} OK IDLE terminated\r\n`);
          idleTag = undefined;
          idlers.delete(socket);
        }
        return;
      }
      const sp = line.indexOf(" ");
      const tag = line.slice(0, sp);
      let rest = line.slice(sp + 1);
      let uid = false;
      if (/^UID /i.test(rest)) {
        uid = true;
        rest = rest.slice(4);
      }
      const csp = rest.indexOf(" ");
      const name = (csp < 0 ? rest : rest.slice(0, csp)).toUpperCase();
      const args = csp < 0 ? "" : rest.slice(csp + 1);
      commands.push(name === "LOGIN" ? `${tag} LOGIN ***` : line.slice(0, 200));
      const ok = (text = `${name} completed`) => write(`${tag} OK ${text}\r\n`);
      if (name === "CAPABILITY") {
        write(`* CAPABILITY ${caps}\r\n`);
        return ok();
      }
      if (name === "NOOP" || name === "CHECK") return ok();
      if (name === "LOGOUT") {
        write("* BYE See you\r\n");
        ok();
        socket.end();
        return;
      }
      if (name === "LOGIN") {
        const [user, pass] = astrings(args);
        if (user === opts.user && pass === opts.pass) {
          authed = true;
          return ok(`[CAPABILITY ${caps}] Logged in`);
        }
        return write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      }
      if (!authed) return write(`${tag} BAD Log in first\r\n`);
      if (name === "LIST") {
        const [, pattern] = astrings(args);
        if (pattern === "") write('* LIST (\\Noselect) "/" ""\r\n');
        else write('* LIST (\\HasNoChildren) "/" INBOX\r\n');
        return ok();
      }
      if (name === "EXAMINE" || name === "SELECT") {
        write(`* ${messages.length} EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen)\r\n`);
        write(`* OK [UIDVALIDITY 1] UIDs valid\r\n* OK [UIDNEXT ${nextUid}] Predicted next UID\r\n`);
        return ok(`[${name === "EXAMINE" ? "READ-ONLY" : "READ-WRITE"}] ${name} completed`);
      }
      if (name === "SEARCH") {
        const since = /SINCE "?(\d{1,2})-([A-Za-z]{3})-(\d{4})"?/i.exec(args);
        const from = since
          ? Date.UTC(
              Number(since[3]),
              MONTHS.indexOf(`${since[2]?.[0]?.toUpperCase()}${since[2]?.slice(1).toLowerCase()}`),
              Number(since[1]),
            )
          : 0;
        const found = messages.filter((m) => m.internalDate.getTime() >= from);
        write(`* SEARCH${found.map((m) => ` ${uid ? m.uid : messages.indexOf(m) + 1}`).join("")}\r\n`);
        return ok();
      }
      if (name === "FETCH") {
        const set = args.slice(0, args.indexOf(" "));
        const items = args.slice(args.indexOf(" ") + 1);
        const all = messages.map((m) => (uid ? m.uid : messages.indexOf(m) + 1));
        for (const id of uidsIn(set, all)) {
          const m = uid ? messages.find((x) => x.uid === id) : messages[id - 1];
          if (!m) continue;
          const parts = [`UID ${m.uid}`];
          if (/INTERNALDATE/i.test(items)) parts.push(`INTERNALDATE "${imapDate(m.internalDate)}"`);
          if (/RFC822\.SIZE/i.test(items)) parts.push(`RFC822.SIZE ${Buffer.byteLength(m.raw)}`);
          for (const body of items.matchAll(/BODY(?:\.PEEK)?\[([^\]]*)\]/gi)) {
            const section = body[1] ?? "";
            const fields = /^HEADER\.FIELDS \(([^)]*)\)$/i.exec(section);
            const content = fields ? headerFields(m.raw, (fields[1] ?? "").split(" ")) : m.raw;
            parts.push(`BODY[${section}] {${Buffer.byteLength(content)}}\r\n${content}`);
          }
          write(`* ${messages.indexOf(m) + 1} FETCH (${parts.join(" ")})\r\n`);
        }
        return ok();
      }
      if (name === "IDLE" && opts.idle !== false) {
        idleTag = tag;
        idlers.add(socket);
        return write("+ idling\r\n");
      }
      write(`${tag} BAD Unknown command\r\n`);
    };

    // Lines, with literals ({n} at a line's end, then n bytes) folded into them.
    let askedAt = -1;
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        // One whole command, or wait for more bytes; nothing is taken from the buffer until it's whole.
        let pos = 0;
        let cmd = "";
        let whole = false;
        for (;;) {
          const nl = buffer.indexOf("\r\n", pos);
          if (nl < 0) break;
          const line = buffer.subarray(pos, nl).toString("utf8");
          const lit = /\{(\d+)(\+?)\}$/.exec(line);
          if (!lit) {
            cmd += line;
            pos = nl + 2;
            whole = true;
            break;
          }
          const n = Number(lit[1]);
          if (buffer.length < nl + 2 + n) {
            if (lit[2] !== "+" && askedAt !== nl) {
              askedAt = nl;
              write("+ go ahead\r\n");
            }
            break;
          }
          cmd += `${line}\r\n${buffer.subarray(nl + 2, nl + 2 + n).toString("utf8")}`;
          pos = nl + 2 + n;
        }
        if (!whole) break;
        buffer = buffer.subarray(pos);
        askedAt = -1;
        command(cmd);
      }
    });
  };

  const server: Server = opts.plain
    ? createNetServer(handle)
    : createTlsServer({ key: fixture("test-key.pem"), cert: fixture("test-cert.pem") }, handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    port,
    messages,
    commands,
    add(raw, internalDate = new Date()) {
      const m = { uid: nextUid++, raw: raw.replace(/\r?\n/g, "\r\n"), internalDate };
      messages.push(m);
      for (const s of idlers) s.write(`* ${messages.length} EXISTS\r\n`);
      return m;
    },
    connections: () => sockets.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
