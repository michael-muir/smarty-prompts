// The vault (#35): items listed in <dataDir>/vault.json; their passwords, card numbers, codes and private details in
// the secret store as one value per item, never in the file. An edit writes the new value under a new key and drops
// the old one only once the list is saved, so a keychain that fails halfway leaves the item as it was.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ChunkedSecrets } from "../connectors/store.ts";
import type { SecretStore } from "../secrets.ts";
import type { VaultAddress, VaultDetails, VaultInput, VaultItem, VaultKind } from "../types.ts";

export const MAX_TITLE = 60;
const MAX_SITES = 20;
const MAX_NOTES = 5000;
const BOT_ID = /^[a-z0-9-]+$/;

/** A change the vault refuses, with a message for the user. It never holds a value. */
export class VaultError extends Error {}

/** Everything about an item that's kept in the secret store. */
export interface VaultSecrets extends VaultDetails {
  password?: string;
  number?: string;
  cvc?: string;
}

const account = (id: string, rev: string) => `vault:${id}:${rev}`;
const newRev = () => randomUUID().slice(0, 8);

export class VaultStore {
  private readonly file: string;
  private readonly secrets: ChunkedSecrets;
  private readonly items = new Map<string, VaultItem>();
  /** Each item's current secret key. */
  private readonly revs = new Map<string, string>();
  /** For tests: "now", to check card expiry. */
  now: () => Date = () => new Date();

  constructor(dataDir: string, store: SecretStore) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "vault.json");
    this.secrets = new ChunkedSecrets(store);
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as {
        items?: VaultItem[];
        revs?: Record<string, string>;
      };
      for (const item of saved.items ?? []) this.items.set(item.id, item);
      for (const [id, rev] of Object.entries(saved.revs ?? {})) this.revs.set(id, rev);
    }
  }

  list(): VaultItem[] {
    return [...this.items.values()].sort((a, b) => a.title.localeCompare(b.title));
  }

  get(id: string): VaultItem | undefined {
    return this.items.get(id);
  }

  /** An item by id, else by its title (any case). */
  find(ref: string): VaultItem | undefined {
    const want = ref.trim().toLowerCase();
    return this.items.get(ref.trim()) ?? this.list().find((i) => i.title.toLowerCase() === want);
  }

  /** The private details the app shows when editing. */
  details(id: string): VaultDetails {
    const { notes, billing, email, phone, address } = this.secretsOf(id);
    return {
      ...(notes ? { notes } : {}),
      ...(billing ? { billing } : {}),
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ...(address ? { address } : {}),
    };
  }

  /** Everything secret about an item, read when a bot uses it. Never logged, never in an API answer. */
  secretsOf(id: string): VaultSecrets {
    const rev = this.revs.get(id);
    const raw = rev === undefined ? undefined : this.secrets.get(account(id, rev));
    if (raw === undefined) return {};
    try {
      return JSON.parse(raw) as VaultSecrets;
    } catch {
      console.warn(`The vault item ${id}'s saved details couldn't be read.`);
      return {};
    }
  }

  /** A new item; on a team it is `personId`'s alone (#285). */
  create(input: VaultInput, personId?: string): VaultItem {
    const now = Date.now();
    const { item, secrets } = this.plan(input, undefined);
    const full: VaultItem = {
      ...item,
      id: randomUUID(),
      ...(personId ? { personId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.commit(full, secrets);
    return full;
  }

  update(id: string, input: VaultInput): VaultItem {
    const old = this.items.get(id);
    if (!old) throw new VaultError("That item isn't in the vault any more.");
    if (input.kind !== old.kind) throw new VaultError("An item can't change its kind.");
    const { item, secrets } = this.plan(input, { item: old, secrets: this.secretsOf(id) });
    const full: VaultItem = {
      ...item,
      id,
      ...(old.personId ? { personId: old.personId } : {}),
      createdAt: old.createdAt,
      updatedAt: Date.now(),
    };
    this.commit(full, secrets);
    return full;
  }

  remove(id: string): void {
    if (!this.items.has(id)) throw new VaultError("That item isn't in the vault any more.");
    const rev = this.revs.get(id);
    if (rev !== undefined) this.secrets.delete(account(id, rev));
    this.items.delete(id);
    this.revs.delete(id);
    this.save();
  }

  /**
   * Saves an item: its secrets under a new key first, then the list; the old key goes last. Anything that fails
   * before the list is saved leaves the item as it was.
   */
  private commit(item: VaultItem, secrets: VaultSecrets): void {
    const oldItem = this.items.get(item.id);
    const oldRev = this.revs.get(item.id);
    const rev = newRev();
    this.secrets.set(account(item.id, rev), JSON.stringify(secrets));
    this.items.set(item.id, item);
    this.revs.set(item.id, rev);
    try {
      this.save();
    } catch (err) {
      if (oldItem) this.items.set(item.id, oldItem);
      else this.items.delete(item.id);
      if (oldRev !== undefined) this.revs.set(item.id, oldRev);
      else this.revs.delete(item.id);
      this.dropSecrets(item.id, rev);
      throw err;
    }
    if (oldRev !== undefined) this.dropSecrets(item.id, oldRev);
  }

  /** Deletes a key no item uses; one that can't be deleted is logged by item, never by value. */
  private dropSecrets(id: string, rev: string): void {
    try {
      this.secrets.delete(account(id, rev));
    } catch (err) {
      console.warn(`Couldn't remove old saved details of vault item ${id}:`, err instanceof Error ? err.message : err);
    }
  }

  /** A deleted bot loses every standing grant. */
  removeBot(botId: string): void {
    const before = [...this.items.values()].filter((i) => i.grants.includes(botId));
    if (before.length === 0) return;
    for (const item of before) this.items.set(item.id, { ...item, grants: item.grants.filter((b) => b !== botId) });
    try {
      this.save();
    } catch (err) {
      for (const item of before) this.items.set(item.id, item);
      throw err;
    }
  }

  /** Checks a whole input and works out what to keep, before anything is written. */
  private plan(
    input: VaultInput,
    old: { item: VaultItem; secrets: VaultSecrets } | undefined,
  ): { item: Omit<VaultItem, "id" | "createdAt" | "updatedAt">; secrets: VaultSecrets } {
    const kind: VaultKind = input.kind;
    const grants = checkGrants(kind, input.grants ?? []);
    switch (kind) {
      case "login": {
        const title = checkTitle(input.title);
        const password = keepOrNew(input.password, old?.secrets.password, "password", 1000);
        if (!password) throw new VaultError("Give the login a password.");
        const username = optionalText(input.username, "username", 200);
        const sites = checkSites(input.sites ?? []);
        const notes = optionalText(input.notes, "notes", MAX_NOTES);
        return {
          item: { kind, title, grants, ...(username ? { username } : {}), sites },
          secrets: { password, ...(notes ? { notes } : {}) },
        };
      }
      case "card": {
        const number =
          input.number !== undefined && input.number !== "" ? checkNumber(input.number) : old?.secrets.number;
        if (!number) throw new VaultError("Give the card's number.");
        const cvc = input.cvc !== undefined && input.cvc !== "" ? input.cvc.trim() : old?.secrets.cvc;
        const brand = brandOf(number);
        if (!cvc || !/^\d{3,4}$/.test(cvc)) throw new VaultError("The security code is 3 or 4 digits.");
        const holder = optionalText(input.holder, "name on the card", 100);
        if (!holder) throw new VaultError("Give the name on the card.");
        // A saved card that has since expired can still be renamed: only a new or changed expiry must be ahead.
        const { expMonth, expYear } = checkExpiry(input.expMonth, input.expYear, this.now(), old?.item);
        const billing = input.billing ? checkAddress(input.billing, "billing address") : undefined;
        const last4 = number.slice(-4);
        const title = input.title.trim() === "" ? `${brand} ending ${last4}` : checkTitle(input.title);
        return {
          item: { kind, title, grants, brand, last4, expMonth, expYear, holder },
          secrets: { number, cvc, ...(billing ? { billing } : {}) },
        };
      }
      case "contact": {
        const name = optionalText(input.name, "name", 100);
        const email = optionalText(input.email, "email", 200);
        if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new VaultError("That email address doesn't look right.");
        const phone = optionalText(input.phone, "phone", 40);
        const address = input.address ? checkAddress(input.address, "address") : undefined;
        if (!name && !email && !phone && !address)
          throw new VaultError("Give at least a name, email, phone or address.");
        // Without a title, the name is one, cut to fit.
        const title = input.title.trim() === "" && name ? name.slice(0, MAX_TITLE).trim() : checkTitle(input.title);
        return {
          item: { kind, title, grants, ...(name ? { name } : {}) },
          secrets: { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(address ? { address } : {}) },
        };
      }
      default:
        throw new VaultError("An item is a login, a card or contact info.");
    }
  }

  private save(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(
      temp,
      JSON.stringify({ items: [...this.items.values()], revs: Object.fromEntries(this.revs) }, null, 2),
    );
    renameSync(temp, this.file);
  }
}

function checkTitle(title: unknown): string {
  const t = typeof title === "string" ? title.trim() : "";
  if (t === "") throw new VaultError("Give the item a name.");
  if (t.length > MAX_TITLE) throw new VaultError(`A name is ${MAX_TITLE} characters at most.`);
  return t;
}

function optionalText(value: unknown, what: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new VaultError(`The ${what} must be text.`);
  const t = value.trim();
  if (t.length > max) throw new VaultError(`The ${what} is ${max} characters at most.`);
  return t === "" ? undefined : t;
}

/** A new secret value, else the saved one. */
function keepOrNew(value: unknown, saved: string | undefined, what: string, max: number): string | undefined {
  if (value === undefined || value === "") return saved;
  if (typeof value !== "string") throw new VaultError(`The ${what} must be text.`);
  if (value.length > max) throw new VaultError(`The ${what} is ${max} characters at most.`);
  return value;
}

function checkGrants(kind: VaultKind, grants: unknown): string[] {
  if (!Array.isArray(grants) || grants.some((g) => typeof g !== "string" || !BOT_ID.test(g))) {
    throw new VaultError("Bots are given by their ids.");
  }
  if (kind === "card" && grants.length > 0) throw new VaultError("Bots ask every time they use a card.");
  return [...new Set(grants as string[])];
}

/** A site as its host name, lower case; a URL is cut to its host. Undefined when it isn't one. */
export function siteHost(site: string): string | undefined {
  const t = site.trim().toLowerCase();
  if (t === "") return undefined;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(t) ? t : `https://${t}`).hostname;
  } catch {
    return undefined;
  }
  return /^[a-z0-9.-]+$/.test(host) && host.includes(".") ? host.replace(/^www\./, "") : undefined;
}

function checkSites(sites: unknown): string[] {
  if (!Array.isArray(sites)) throw new VaultError("Sites are a list.");
  const out: string[] = [];
  for (const s of sites) {
    if (typeof s !== "string") throw new VaultError("Sites are a list of web addresses.");
    if (s.trim() === "") continue;
    const host = siteHost(s);
    if (!host) throw new VaultError(`"${s.trim().slice(0, 60)}" isn't a web address.`);
    if (!out.includes(host)) out.push(host);
  }
  if (out.length > MAX_SITES) throw new VaultError(`A login has ${MAX_SITES} sites at most.`);
  return out;
}

/** A card number's digits, checked; spaces and dashes are allowed between them. */
function checkNumber(raw: string): string {
  if (typeof raw !== "string" || !/^[\d -]+$/.test(raw)) throw new VaultError("A card number is digits only.");
  const digits = raw.replace(/[ -]/g, "");
  if (digits.length < 12 || digits.length > 19 || !luhn(digits)) {
    throw new VaultError("That card number doesn't look right. Check the digits.");
  }
  return digits;
}

export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function brandOf(number: string): string {
  if (/^4/.test(number)) return "Visa";
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(number)) return "Mastercard";
  if (/^3[47]/.test(number)) return "American Express";
  if (/^(6011|65|64[4-9])/.test(number)) return "Discover";
  return "Card";
}

function checkExpiry(
  month: unknown,
  year: unknown,
  now: Date,
  saved?: VaultItem,
): { expMonth: number; expYear: number } {
  const m = Number(month);
  let y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y)) {
    throw new VaultError("Give the expiry as a month and year, like 08/29.");
  }
  if (y < 100) y += 2000;
  if (saved?.expMonth === m && saved.expYear === y) return { expMonth: m, expYear: y };
  if (y < now.getFullYear() || (y === now.getFullYear() && m < now.getMonth() + 1)) {
    throw new VaultError("That card has expired.");
  }
  if (y > now.getFullYear() + 30) throw new VaultError("That expiry year doesn't look right.");
  return { expMonth: m, expYear: y };
}

function checkAddress(a: VaultAddress, what: string): VaultAddress {
  if (typeof a !== "object" || a === null) throw new VaultError(`The ${what} must be an address.`);
  const need = (v: unknown, field: string) => {
    const t = optionalText(v, `${what}'s ${field}`, 100);
    if (!t) throw new VaultError(`Give the ${what}'s ${field}.`);
    return t;
  };
  const line2 = optionalText(a.line2, `${what}'s second line`, 100);
  const region = optionalText(a.region, `${what}'s state or region`, 100);
  return {
    line1: need(a.line1, "street"),
    ...(line2 ? { line2 } : {}),
    city: need(a.city, "city"),
    ...(region ? { region } : {}),
    postalCode: need(a.postalCode, "postal code"),
    country: need(a.country, "country"),
  };
}

/** An address on one line, for the model and for lists. */
export const addressLine = (a: VaultAddress): string =>
  [a.line1, a.line2, a.city, a.region, a.postalCode, a.country].filter(Boolean).join(", ");
