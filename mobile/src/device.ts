// This phone's pairing (issue 176): the gateway it's paired with and its device token, kept only in the OS's secure
// storage (Keychain, Keystore); redeeming a pairing code for them; forgetting them when the gateway says no.

export interface SecureStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface Paired {
  gateway: string;
  deviceId: string;
  token: string;
}

const KEY = "smartyprompts.device";

export async function loadPaired(store: SecureStore): Promise<Paired | undefined> {
  let raw: string | null;
  try {
    raw = await store.get(KEY);
  } catch (err) {
    console.warn("Couldn't read this phone's pairing; pair again", err);
    return undefined;
  }
  if (!raw) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    if (
      typeof v === "object" &&
      v !== null &&
      "gateway" in v &&
      "deviceId" in v &&
      "token" in v &&
      typeof v.gateway === "string" &&
      typeof v.deviceId === "string" &&
      typeof v.token === "string"
    ) {
      return { gateway: v.gateway, deviceId: v.deviceId, token: v.token };
    }
  } catch {
    // damaged: pair again
  }
  return undefined;
}

export const savePaired = (store: SecureStore, p: Paired) => store.set(KEY, JSON.stringify(p));
export const forgetPaired = (store: SecureStore) => store.remove(KEY);

/** Redeems a pairing code shown on another device. Errors carry the gateway's words. */
export function redeem(
  gateway: string,
  code: string,
  label: string,
  platform: "ios" | "android" | "other",
  fetchFn: typeof fetch = fetch,
): Promise<Paired> {
  return issue(gateway, "/pairing/redeem", { code, label, platform }, fetchFn);
}

/** Joins the team an invite link is for (#286): a new account, and this phone signed in to it. */
export function join(
  gateway: string,
  token: string,
  name: string,
  password: string,
  label: string,
  platform: "ios" | "android" | "other",
  fetchFn: typeof fetch = fetch,
): Promise<Paired> {
  return issue(gateway, "/auth/join", { token, name, password, device: { label, platform } }, fetchFn);
}

async function issue(gateway: string, path: string, payload: unknown, fetchFn: typeof fetch): Promise<Paired> {
  let res: Response;
  try {
    res = await fetchFn(`${gateway}/api/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new Error(`Couldn't reach ${gateway}. Check the address and your connection. (${String(err)})`);
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const said = typeof body === "object" && body !== null && "error" in body ? String(body.error) : "";
    throw new Error(said || `The server said ${res.status}.`);
  }
  if (
    typeof body !== "object" ||
    body === null ||
    !("token" in body) ||
    !("deviceId" in body) ||
    typeof body.token !== "string" ||
    typeof body.deviceId !== "string"
  ) {
    throw new Error("That server's answer isn't what a SmartyPrompts gateway sends.");
  }
  return { gateway, deviceId: body.deviceId, token: body.token };
}
