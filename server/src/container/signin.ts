// The user's Codex and Cursor sign-in, shared with a bot's container (#102) without risking the user's own login.
//
// Both CLIs refresh their sign-in, and a refresh can rotate the token. Cursor saves by renaming a temp file over
// auth.json, which fails on a single mounted file after the server has already rotated it. So each bot gets its own
// copy in its sign-in folder (mounted as /run/signin): copied in when the user's changed, and a refresh written back to
// the user's file, in place. Which side changed is told by content (a hash of what was last copied in), not by file
// times, which differ between the host and the container's VM. A copy is written back only when it's a valid sign-in
// for the same account, so nothing a bot writes there can replace the user's login.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type SigninProvider = "codex" | "cursor";
export const SIGNIN_PROVIDERS: readonly SigninProvider[] = ["codex", "cursor"];

/** Where the sign-in folder is mounted in every bot's container. */
export const SIGNIN_MOUNT = "/run/signin";

/** The user's own sign-in file for a CLI on this computer. */
export function hostSigninFile(
  provider: SigninProvider,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (provider === "codex") return join(env.CODEX_HOME || join(home, ".codex"), "auth.json");
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "Cursor", "auth.json");
  if (platform === "darwin") return join(home, ".cursor", "auth.json");
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "cursor", "auth.json");
}

/** The bot's copy, under its sign-in folder (host side), where its CLI in the container looks. */
export function botSigninFile(signinDir: string, provider: SigninProvider): string {
  return provider === "codex" ? join(signinDir, "codex", "auth.json") : join(signinDir, "xdg", "cursor", "auth.json");
}

/** The hash of the content last copied in (or written back), so a change on either side shows. */
const syncedFile = (signinDir: string, provider: SigninProvider) => join(signinDir, `.${provider}-synced`);
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const read = (file: string) => (existsSync(file) ? readFileSync(file) : undefined);

/** A JWT's claims, unchecked (only to tell which account a sign-in is for). */
function claims(token: unknown): Record<string, unknown> | undefined {
  if (typeof token !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Which account a sign-in file is for, or undefined when it isn't a sign-in this CLI would write. */
export function accountOf(provider: SigninProvider, content: Buffer | string | undefined): string | undefined {
  if (content === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(content.toString());
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) return undefined;
  const o = json as Record<string, unknown>;
  if (provider === "codex") {
    const tokens = o.tokens as Record<string, unknown> | undefined;
    const account = typeof tokens?.account_id === "string" ? tokens.account_id : undefined;
    const sub = claims(tokens?.id_token)?.sub;
    return account && typeof sub === "string" ? `${account}/${sub}` : undefined;
  }
  const sub = claims(o.accessToken)?.sub;
  return typeof sub === "string" && typeof o.refreshToken === "string" ? sub : undefined;
}

/**
 * Before a run: the user's sign-in into the bot's folder, unless the bot's copy holds a refresh not yet written back.
 * Returns false when there's no sign-in file on this computer to copy.
 */
export function signinIn(signinDir: string, provider: SigninProvider, hostFile = hostSigninFile(provider)): boolean {
  const host = read(hostFile);
  if (!host) return false;
  const copyFile = botSigninFile(signinDir, provider);
  const copy = read(copyFile);
  const synced = read(syncedFile(signinDir, provider))?.toString();
  // The bot's copy changed since we last synced it (a refresh): it goes back after the run, never overwritten.
  const botRefreshed = copy !== undefined && synced !== undefined && hash(copy) !== synced;
  if (!botRefreshed && (copy === undefined || !copy.equals(host))) {
    mkdirSync(dirname(copyFile), { recursive: true });
    writeFileSync(copyFile, host);
    writeFileSync(syncedFile(signinDir, provider), hash(host));
  }
  return true;
}

/**
 * After a run (its CLI exited): a refresh the bot's CLI made goes back to the user's file, written in place, so the
 * user's own login holds the newest tokens. Only a valid sign-in for the same account is written: anything else a bot
 * left there is refused, and the user's file stays as it is. Returns whether it wrote.
 */
export function signinOut(signinDir: string, provider: SigninProvider, hostFile = hostSigninFile(provider)): boolean {
  const copy = read(botSigninFile(signinDir, provider));
  const host = read(hostFile);
  if (!copy || !host || copy.equals(host)) return false;
  const synced = read(syncedFile(signinDir, provider))?.toString();
  if (synced === hash(copy)) return false; // unchanged by the bot: the user's own file moved on, not ours
  const account = accountOf(provider, host);
  if (!account || accountOf(provider, copy) !== account) {
    console.warn(`A bot's ${provider} sign-in isn't a sign-in for the user's account; it wasn't written back.`);
    return false;
  }
  writeFileSync(hostFile, copy);
  writeFileSync(syncedFile(signinDir, provider), hash(copy));
  return true;
}

/** A bot running anything else keeps no copy of these sign-ins. */
export function clearSignins(signinDir: string, keep?: string): void {
  for (const provider of SIGNIN_PROVIDERS) {
    if (provider === keep) continue;
    rmSync(botSigninFile(signinDir, provider), { force: true });
    rmSync(syncedFile(signinDir, provider), { force: true });
  }
}

/** After a run in the container: a refreshed sign-in back to the user's own file; a failure is only logged. */
export function syncSigninOut(signinDir: string, provider: SigninProvider, hostFile = hostSigninFile(provider)): void {
  try {
    signinOut(signinDir, provider, hostFile);
  } catch (err) {
    console.warn(`Couldn't save a refreshed ${provider} sign-in back:`, err);
  }
}

/**
 * Removes everything from a CLI's folder in the bot's sign-in folder but what it must keep (its sign-in, sessions and
 * state). The bot can write there, so a config, hook, MCP server, plugin or rule it planted is gone before the CLI
 * starts and reads it.
 */
export function keepOnly(dir: string, keep: (name: string) => boolean): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!keep(name)) rmSync(join(dir, name), { recursive: true, force: true });
  }
}

/** What Codex keeps in its home between runs: the sign-in, sessions, logs and its state databases. */
export const CODEX_KEEPS = (name: string) =>
  ["auth.json", "sessions", "archived_sessions", "log", "version.json"].includes(name) ||
  /\.sqlite(-wal|-shm)?$/.test(name);

/** What Cursor keeps in its config folder: sessions, the chosen model (we write it) and its own caches. */
export const CURSOR_KEEPS = (name: string) =>
  ["acp-sessions", "acp-config.json", "chats", "projects", "statsig-cache.json", "agent-cli-state.json"].includes(name);

const queues = new Map<SigninProvider, Promise<unknown>>();

/**
 * Runs one CLI's container runs one at a time: two bots refreshing the same rotating token at once would leave one of
 * them (and maybe the user) with a dead login. A run stopped while it waits never starts.
 */
export function oneAtATime<T>(
  provider: SigninProvider,
  signal: AbortSignal,
  work: () => Promise<T>,
  stopped: () => T,
): Promise<T> {
  const before = queues.get(provider) ?? Promise.resolve();
  const turn = before.catch(() => {}).then(() => (signal.aborted ? stopped() : work()));
  queues.set(
    provider,
    turn.catch(() => {}),
  );
  if (signal.aborted) return Promise.resolve(stopped());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => resolve(stopped());
    signal.addEventListener("abort", onAbort, { once: true });
    turn.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}
