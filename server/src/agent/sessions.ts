// Conversation history for an agent loop, one JSON file per session under <dataDir>/<folder>/ (default sessions/).
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage } from "./model.ts";

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** M is the loop's message shape: our own loop's ChatMessage, or Pi's messages for the Pi provider. */
export class SessionStore<M = ChatMessage> {
  private readonly dir: string;

  constructor(dataDir: string, folder = "sessions") {
    this.dir = join(dataDir, folder);
    mkdirSync(this.dir, { recursive: true });
  }

  newId(): string {
    return randomUUID();
  }

  /** Whether the session has been saved. */
  has(id: string): boolean {
    return existsSync(this.file(id));
  }

  /** The session's messages, or an empty history for a session that doesn't exist yet. */
  load(id: string): M[] {
    const file = this.file(id);
    if (!existsSync(file)) return [];
    return JSON.parse(readFileSync(file, "utf8")) as M[];
  }

  save(id: string, messages: M[]): void {
    const file = this.file(id);
    // Write then rename, so a crash mid-write never leaves a truncated history.
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(messages));
    renameSync(tmp, file);
  }

  private file(id: string): string {
    if (!SESSION_ID.test(id)) throw new Error(`Invalid session id ${id}`);
    return join(this.dir, `${id}.json`);
  }
}
