// Standing grants for local actions (#31): the rules file on the user's computer, and the decision for one action.
// The app's main process writes the file; the helper reads it for every request, so a change applies to the next.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  LOCAL_KINDS,
  type LocalAction,
  type LocalCheck,
  type LocalExecution,
  type LocalGrants,
  type LocalKind,
  type LocalRule,
} from "../types.ts";
import { commandAllowed, commandCaught, kindOf, pathOf } from "./rules.ts";

export const GRANTS_FILE = "local-grants.json";
export const NO_GRANTS: LocalGrants = { execution: "ask", rules: [] };

/** Where the user's computer is, for resolving paths: its home folder and OS. */
export interface Place {
  home: string;
  platform: NodeJS.Platform | string;
}

/**
 * What the rules say about an action. Off refuses everything; a matching "never" beats a matching "allow"; with
 * neither, ask: nothing runs until the user says yes.
 */
export function decide(grants: LocalGrants, botId: string, action: LocalAction, place: Place): LocalCheck {
  if (grants.execution === "off") return { decision: "refused", why: "off" };
  const kind = kindOf(action);
  const fits = grants.rules.filter(
    (r) => (r.botId === "*" || r.botId === botId) && r.kind === kind && ruleFits(r, action, place),
  );
  if (fits.some((r) => r.decision === "refused")) return { decision: "refused", why: "rule" };
  const allow = fits.find((r) => r.decision === "allow");
  return allow ? { decision: "allow", rule: allow.id } : { decision: "ask" };
}

function ruleFits(rule: LocalRule, action: LocalAction, place: Place): boolean {
  if (rule.match === undefined) return true;
  if (action.kind === "exec") {
    return rule.decision === "refused"
      ? commandCaught(rule.match, action.command)
      : commandAllowed(rule.match, action.command);
  }
  const path = pathOf(action);
  if (path === undefined || /^https?:\/\//i.test(path)) return false;
  return inside(resolveOn(place, rule.match), resolveOn(place, path), place.platform);
}

function resolveOn(place: Place, path: string): string {
  const p = path === "~" ? place.home : /^~[\\/]/.test(path) ? join(place.home, path.slice(2)) : path;
  return resolve(place.home, p);
}

/** Whether `path` is `folder` or inside it; without regard to case where the OS ignores it. */
function inside(folder: string, path: string, platform: string): boolean {
  const fold = (s: string) => (platform === "win32" || platform === "darwin" ? s.toLowerCase() : s);
  const rel = relative(fold(folder), fold(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** A rules file's contents, checked; anything damaged is dropped (the rest is kept). */
export function parseGrants(value: unknown): LocalGrants {
  if (!value || typeof value !== "object") return NO_GRANTS;
  const v = value as { execution?: unknown; rules?: unknown };
  const execution: LocalExecution = v.execution === "off" ? "off" : "ask";
  const rules = Array.isArray(v.rules) ? v.rules.filter(isRule) : [];
  return { execution, rules };
}

export function isRule(v: unknown): v is LocalRule {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    r.id !== "" &&
    typeof r.botId === "string" &&
    r.botId !== "" &&
    LOCAL_KINDS.includes(r.kind as LocalKind) &&
    (r.match === undefined || (typeof r.match === "string" && r.match.trim() !== "")) &&
    (r.decision === "allow" || r.decision === "refused") &&
    typeof r.createdAt === "string"
  );
}

/** The rules file in the helper's data folder. */
export class GrantStore {
  readonly file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, GRANTS_FILE);
  }

  /** The rules now. A missing file is no rules; a damaged one is reported and read as no rules, never as more. */
  read(): LocalGrants {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Couldn't read ${this.file}:`, err);
      return NO_GRANTS;
    }
    try {
      return parseGrants(JSON.parse(text));
    } catch (err) {
      console.error(`${this.file} isn't valid JSON; no standing grants apply`, err);
      return NO_GRANTS;
    }
  }

  add(rule: Omit<LocalRule, "id" | "createdAt">): LocalRule {
    const full: LocalRule = { ...rule, id: randomUUID(), createdAt: new Date().toISOString() };
    if (!isRule(full)) throw new Error("That rule isn't valid.");
    const grants = this.read();
    // The same rule twice is one rule.
    const same = grants.rules.find(
      (r) => r.botId === full.botId && r.kind === full.kind && r.match === full.match && r.decision === full.decision,
    );
    if (same) return same;
    this.write({ ...grants, rules: [...grants.rules, full] });
    return full;
  }

  remove(id: string): boolean {
    const grants = this.read();
    const rules = grants.rules.filter((r) => r.id !== id);
    if (rules.length === grants.rules.length) return false;
    this.write({ ...grants, rules });
    return true;
  }

  setExecution(execution: LocalExecution): LocalGrants {
    const grants = { ...this.read(), execution };
    this.write(grants);
    return grants;
  }

  private write(grants: LocalGrants): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(grants, null, 2)}\n`);
    renameSync(tmp, this.file);
  }
}
