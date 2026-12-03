// Each bot's Library (#258): an index of what it made, with a copy of each item's content to serve.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIBRARY_KINDS, type LibraryAccess, type LibraryItem, type NewLibraryItem } from "../types.ts";

export const MAX_LIBRARY_TITLE = 120;
export const MAX_LIBRARY_BYTES = 2 * 1024 * 1024;

/** A save the store refuses, with a message for the bot or the user. */
export class LibraryError extends Error {}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export class LibraryStore {
  private readonly root: string;
  private readonly now: () => number;

  constructor(dataDir: string, now: () => number = Date.now) {
    this.root = join(dataDir, "library");
    this.now = now;
  }

  /** The bot's items: pinned first, then the newest. */
  list(botId: string): LibraryItem[] {
    return this.read(botId).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }

  get(botId: string, id: string): LibraryItem | undefined {
    return this.read(botId).find((i) => i.id === id);
  }

  /** The item's content as last saved, or undefined when there is no such item. */
  content(botId: string, id: string): string | undefined {
    if (!this.get(botId, id)) return undefined;
    const file = join(this.dir(botId), "files", id);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  }

  /** Saves an item; the same workspace path updates the item there, keeping its id and pin. */
  save(botId: string, input: NewLibraryItem): LibraryItem {
    const { kind, title, path } = checkItem(input);
    const items = this.read(botId);
    const old = items.find((i) => i.path === path);
    // The person allowed one version (#274): new content turns both switches off until they allow it again.
    // An identical re-save keeps them.
    const changed = old !== undefined && this.content(botId, old.id) !== input.content;
    const granted = old?.network !== undefined || old?.publicLink !== undefined;
    const keep = old !== undefined && !changed;
    if (changed && old.publicLink) this.writeLinks(this.dropLinks((l) => l.botId === botId && l.itemId === old.id));
    const item: LibraryItem = {
      id: old?.id ?? randomUUID(),
      kind,
      title,
      path,
      pinned: old?.pinned ?? false,
      updatedAt: this.now(),
      ...(keep && old.network ? { network: old.network } : {}),
      ...(keep && old.publicLink ? { publicLink: old.publicLink } : {}),
      ...(changed && granted
        ? { sharingReset: { reason: "changed" as const, at: this.now() } }
        : keep && old.sharingReset
          ? { sharingReset: old.sharingReset }
          : {}),
    };
    atomicWrite(join(this.dir(botId), "files", item.id), input.content);
    this.write(botId, [...items.filter((i) => i.id !== item.id), item]);
    return item;
  }

  setPinned(botId: string, id: string, pinned: boolean): LibraryItem | undefined {
    const items = this.read(botId);
    const item = items.find((i) => i.id === id);
    if (!item) return undefined;
    item.pinned = pinned;
    this.write(botId, items);
    return item;
  }

  /** Lets the item use the internet, or stops it (#274). Only the person's routes call this, never a bot tool. */
  setNetwork(botId: string, id: string, on: boolean, by: string): LibraryItem | undefined {
    const items = this.read(botId);
    const item = items.find((i) => i.id === id);
    if (!item) return undefined;
    if (on) {
      item.network = { by, at: this.now() };
      delete item.sharingReset;
    } else delete item.network;
    this.write(botId, items);
    return item;
  }

  /**
   * A new public link for the item (#274): 256 random bits, returned once. Only their SHA-256 is kept, so the link
   * can't be read back from disk; a new one replaces the old.
   */
  makePublic(botId: string, id: string, by: string): { token: string; item: LibraryItem } | undefined {
    const items = this.read(botId);
    const item = items.find((i) => i.id === id);
    if (!item) return undefined;
    const token = randomBytes(32).toString("base64url");
    const links = this.dropLinks((l) => l.botId === botId && l.itemId === id);
    links[hashToken(token)] = { botId, itemId: id };
    this.writeLinks(links);
    item.publicLink = { by, at: this.now() };
    delete item.sharingReset;
    this.write(botId, items);
    return { token, item };
  }

  /** Ends the item's public link at once. */
  revokePublic(botId: string, id: string): LibraryItem | undefined {
    const items = this.read(botId);
    const item = items.find((i) => i.id === id);
    if (!item) return undefined;
    this.writeLinks(this.dropLinks((l) => l.botId === botId && l.itemId === id));
    delete item.publicLink;
    this.write(botId, items);
    return item;
  }

  /** The item a public link's token opens, if it is still live. */
  publicItem(token: string): { botId: string; itemId: string } | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const link = this.readLinks()[hashToken(token)];
    if (!link || !this.get(link.botId, link.itemId)?.publicLink) return undefined;
    return link;
  }

  /** Takes the item out of the Library; the file in the workspace stays. */
  remove(botId: string, id: string): boolean {
    const items = this.read(botId);
    if (!items.some((i) => i.id === id)) return false;
    this.writeLinks(this.dropLinks((l) => l.botId === botId && l.itemId === id));
    this.write(
      botId,
      items.filter((i) => i.id !== id),
    );
    rmSync(join(this.dir(botId), "files", id), { force: true });
    return true;
  }

  removeBot(botId: string): void {
    this.dir(botId);
    this.writeLinks(this.dropLinks((l) => l.botId === botId));
    rmSync(this.dir(botId), { recursive: true, force: true });
  }

  /** A run's view of one bot's Library. */
  access(botId: string): LibraryAccess {
    return {
      check: (input) => checkItem(input),
      save: (input) => this.save(botId, input),
      list: () => this.list(botId),
    };
  }

  private dir(botId: string): string {
    if (!SAFE_ID.test(botId)) throw new LibraryError("That isn't a bot id.");
    return join(this.root, botId);
  }

  private read(botId: string): LibraryItem[] {
    const file = join(this.dir(botId), "index.json");
    if (!existsSync(file)) return [];
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(saved) ? (saved as LibraryItem[]) : [];
  }

  private write(botId: string, items: LibraryItem[]): void {
    atomicWrite(join(this.dir(botId), "index.json"), JSON.stringify(items, null, 2));
  }

  private readLinks(): Record<string, PublicLink> {
    const file = join(this.root, "public.json");
    if (!existsSync(file)) return {};
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    return saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as Record<string, PublicLink>) : {};
  }

  /** The links, less those `gone` matches. */
  private dropLinks(gone: (link: PublicLink) => boolean): Record<string, PublicLink> {
    const links = this.readLinks();
    for (const [hash, link] of Object.entries(links)) if (gone(link)) delete links[hash];
    return links;
  }

  private writeLinks(links: Record<string, PublicLink>): void {
    atomicWrite(join(this.root, "public.json"), JSON.stringify(links, null, 2));
  }
}

interface PublicLink {
  botId: string;
  itemId: string;
}

/** What is stored for a public link's token: its SHA-256, hex. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The item's kind, title and path, checked and cleaned; LibraryError says what's wrong. */
export function checkItem(input: NewLibraryItem): Pick<NewLibraryItem, "kind" | "title" | "path"> {
  const kind = LIBRARY_KINDS.find((k) => k === input.kind);
  if (!kind) throw new LibraryError(`kind must be one of ${LIBRARY_KINDS.join(", ")}.`);
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new LibraryError("A title is needed.");
  if (title.length > MAX_LIBRARY_TITLE) throw new LibraryError(`Keep the title to ${MAX_LIBRARY_TITLE} characters.`);
  const path = cleanPath(input.path);
  if (typeof input.content !== "string") throw new LibraryError("content must be text.");
  if (Buffer.byteLength(input.content) > MAX_LIBRARY_BYTES) {
    throw new LibraryError(`Library items can be at most ${MAX_LIBRARY_BYTES / 1024 / 1024} MB.`);
  }
  return { kind, title, path };
}

/** A workspace-relative path with forward slashes; absolute paths and `..` are refused. */
export function cleanPath(path: unknown): string {
  if (typeof path !== "string" || !path.trim()) throw new LibraryError("A path in the workspace is needed.");
  const parts = path.trim().replaceAll("\\", "/").split("/");
  if (path.trim().startsWith("/") || /^[A-Za-z]:/.test(path.trim()) || parts.some((p) => p === "..")) {
    throw new LibraryError("The path must be inside the workspace.");
  }
  return parts.filter((p) => p && p !== ".").join("/");
}

function atomicWrite(file: string, text: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
