// The user's Codex and Cursor sign-in, shared with a bot's container (#102) without risking the user's own login.
//
// Both CLIs refresh their sign-in, and a refresh can rotate the token. Cursor saves by renaming a temp file over
// auth.json, which fails on a single mounted file after the server has already rotated it, leaving the user's login
// with a dead token. So each bot gets its own copy in its sign-in folder (mounted as /run/signin): copied in when the
// user's is newer, and written back to the user's file, in place, when the bot's refreshed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const mtime = (file: string) => (existsSync(file) ? statSync(file).mtimeMs : -1);

/**
 * Before a run: the user's sign-in into the bot's folder, when the bot has none or an older one. Returns false when
 * the user isn't signed in on this computer (nothing to copy).
 */
export function signinIn(signinDir: string, provider: SigninProvider, hostFile = hostSigninFile(provider)): boolean {
  if (!existsSync(hostFile)) return false;
  const copy = botSigninFile(signinDir, provider);
  if (mtime(copy) < mtime(hostFile)) {
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(hostFile, copy);
  }
  return true;
}

/**
 * After a run: a refresh the bot's CLI made goes back to the user's file, written in place (never replaced), so the
 * user's own login holds the newest tokens too. Returns whether it wrote.
 */
export function signinOut(signinDir: string, provider: SigninProvider, hostFile = hostSigninFile(provider)): boolean {
  const copy = botSigninFile(signinDir, provider);
  if (!existsSync(copy) || !existsSync(hostFile) || mtime(copy) <= mtime(hostFile)) return false;
  const fresh = readFileSync(copy);
  if (fresh.equals(readFileSync(hostFile))) return false;
  writeFileSync(hostFile, fresh);
  return true;
}

/** A bot running anything else keeps no copy of these sign-ins. */
export function clearSignins(signinDir: string, keep?: string): void {
  for (const provider of SIGNIN_PROVIDERS) {
    if (provider === keep) continue;
    rmSync(botSigninFile(signinDir, provider), { force: true });
  }
}

/** After a run in the container: a refreshed sign-in back to the user's own file; a failure is only logged. */
export function syncSigninOut(signinDir: string, provider: SigninProvider): void {
  try {
    signinOut(signinDir, provider);
  } catch (err) {
    console.warn(`Couldn't save a refreshed ${provider} sign-in back:`, err);
  }
}
