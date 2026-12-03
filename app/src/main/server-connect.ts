// Connecting this desktop to a gateway on a server (issue 161): the address check, signing in or redeeming a
// pairing code for a device token, and keeping that token encrypted. No Electron imports, so it's testable.
import { readFileSync, rmSync, writeFileSync } from "node:fs";

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

const PRIVATE_V4 = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** Plain http is fine on this computer and the local network; anywhere else the token would cross in the clear. */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || h.endsWith(".local") || PRIVATE_V4.test(h);
}

export function checkServerUrl(text: string): UrlCheck {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return { ok: false, reason: "That isn't a web address. It looks like https://bots.example.com" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return { ok: false, reason: "Use an https:// address." };
  }
  if (u.protocol === "http:" && !isLocalHost(u.hostname)) {
    return { ok: false, reason: "Use https:// for a server outside your network, so your sign-in stays private." };
  }
  if (u.username || u.password) return { ok: false, reason: "Leave the name and password out of the address." };
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

/** A pairing link from another device's QR code: smartyprompts://pair?gateway=<url>&code=<code>. */
export function parsePairLink(text: string): { url: string; code: string } | undefined {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== "smartyprompts:") return undefined;
  const gateway = u.searchParams.get("gateway");
  const code = u.searchParams.get("code");
  return gateway && code ? { url: gateway, code } : undefined;
}

export type Issued = { deviceId: string; token: string };

async function post(fetchFn: typeof fetch, url: string, path: string, body: unknown, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetchFn(`${url}/api/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    throw new Error(`Couldn't reach ${url}. Check the address and that the server is running. (${String(err)})`);
  }
  const data: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const said = typeof data === "object" && data !== null && "error" in data ? String(data.error) : "";
    throw new Error(said || `The server said ${res.status}.`);
  }
  if (
    typeof data !== "object" ||
    data === null ||
    !("token" in data) ||
    !("deviceId" in data) ||
    typeof data.token !== "string" ||
    typeof data.deviceId !== "string"
  ) {
    throw new Error("The server's answer wasn't what a SmartyPrompts gateway sends.");
  }
  return { deviceId: data.deviceId, token: data.token };
}

/** Signs in with the account's name and password, as this computer. */
export function signIn(
  url: string,
  name: string,
  password: string,
  label: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Issued> {
  return post(fetchFn, url, "/auth/sign-in", { name, password, device: { label, platform: "desktop" } }, signal);
}

/** Joins a team from an invite link (#286): a new account, signed in as this computer. */
export function joinTeam(
  url: string,
  token: string,
  name: string,
  password: string,
  label: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Issued> {
  return post(fetchFn, url, "/auth/join", { token, name, password, device: { label, platform: "desktop" } }, signal);
}

/** Redeems a pairing code shown on another device. */
export function redeemCode(
  url: string,
  code: string,
  label: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Issued> {
  return post(fetchFn, url, "/pairing/redeem", { code, label, platform: "desktop" }, signal);
}

/** Electron's safeStorage, or a fake in tests. */
export interface Encryption {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

/** The device token, encrypted with the OS's key, never in the clear. */
export class DeviceTokenStore {
  private readonly file: string;
  private readonly crypto: Encryption;

  constructor(file: string, crypto: Encryption) {
    this.file = file;
    this.crypto = crypto;
  }

  /** False when the OS gives no way to encrypt it: the app then asks again on every start. */
  canKeep(): boolean {
    return this.crypto.isEncryptionAvailable();
  }

  save(token: string): void {
    if (!this.canKeep()) throw new Error("This computer can't keep the sign-in safely.");
    writeFileSync(this.file, this.crypto.encryptString(token), { mode: 0o600 });
  }

  load(): string | undefined {
    if (!this.canKeep()) return undefined;
    let data: Buffer;
    try {
      data = readFileSync(this.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Couldn't read the device token", err);
      return undefined;
    }
    try {
      return this.crypto.decryptString(data);
    } catch (err) {
      console.warn("Couldn't decrypt the device token; sign in again", err);
      return undefined;
    }
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
