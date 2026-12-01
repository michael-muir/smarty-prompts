// Account passwords (#160): scrypt from node:crypto, with its parameters kept beside each hash so they can rise later.
import { randomBytes, type ScryptOptions, scrypt, timingSafeEqual } from "node:crypto";

export const MIN_PASSWORD_LENGTH = 10;
/** Long enough for any passphrase; a cap keeps one request from burning CPU on a megabyte "password". */
export const MAX_PASSWORD_LENGTH = 1024;

const LOG_N = 15;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, logN: number, r: number, p: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const N = 2 ** logN;
  // scrypt needs 128 * N * r bytes; the default cap (32 MiB) is exactly that at N=2^15, r=8, so allow headroom.
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
  return new Promise<Buffer>((done, fail) => {
    scrypt(password.normalize("NFKC"), salt, KEY_LENGTH, options, (err, key) => {
      if (err) fail(err);
      else if (signal?.aborted) fail(signal.reason);
      else done(key);
    });
  });
}

/** Why a new password won't do, or undefined. */
export function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > MAX_PASSWORD_LENGTH) return "That password is too long.";
  return undefined;
}

/** `scrypt$15$8$1$<salt>$<key>`, both base64url. */
export async function hashPassword(password: string, signal?: AbortSignal): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, LOG_N, R, P, signal);
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string, signal?: AbortSignal): Promise<boolean> {
  if (password.length > MAX_PASSWORD_LENGTH) return false;
  const [scheme, logN, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !logN || !r || !p || !salt || !key) return false;
  const want = Buffer.from(key, "base64url");
  const got = await derive(password, Buffer.from(salt, "base64url"), Number(logN), Number(r), Number(p), signal);
  return got.length === want.length && timingSafeEqual(got, want);
}
