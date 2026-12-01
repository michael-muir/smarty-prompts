// Conversation history for an agent loop, one JSON file per session under <dataDir>/<folder>/ (default sessions/).
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

  /** A small JSON note kept beside a session (e.g. what a paused run pinned), or undefined. */
  loadNote(id: string, name: string): unknown {
    const file = this.noteFile(id, name);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  }

  saveNote(id: string, name: string, data: unknown): void {
    const file = this.noteFile(id, name);
    writeFileSync(`${file}.tmp`, JSON.stringify(data));
    renameSync(`${file}.tmp`, file);
  }

  deleteNote(id: string, name: string): void {
    rmSync(this.noteFile(id, name), { force: true });
  }

  private noteFile(id: string, name: string): string {
    if (!/^[a-z]{1,20}$/.test(name)) throw new Error(`Invalid note name ${name}`);
    return this.file(id).replace(/\.json$/, `.${name}.json`);
  }

  private file(id: string): string {
    if (!SESSION_ID.test(id)) throw new Error(`Invalid session id ${id}`);
    return join(this.dir, `${id}.json`);
  }
}
