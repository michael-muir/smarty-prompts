// The skills library (#257): SKILL.md folders in DATA_DIR/skills, shared by every bot.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { holdsSecret } from "../memory/store.ts";
import type { Skill, SkillAccess, SkillInput, SkillSummary } from "../types.ts";

export class SkillError extends Error {}

export const MAX_SKILL_NAME = 80;
export const MAX_SKILL_DESCRIPTION = 300;
export const MAX_SKILL_BODY = 50_000;
/** How much of a run's context the skill list may take. */
export const SKILLS_BUDGET = 3_000;

/** The folder name for a skill: lower case, other characters as "-", at most 64. Empty when nothing is left. */
export function slugFor(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const isSlug = (s: string): boolean => SLUG.test(s);

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Parses SKILL.md: `---` front matter with `name:` and `description:` lines, then the body. */
export function parseSkillFile(text: string): { name: string; description: string; instructions: string } | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return undefined;
  const fields: Record<string, string> = {};
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv?.[1]) fields[kv[1].toLowerCase()] = unquote(kv[2] ?? "");
  }
  const name = fields.name ? oneLine(fields.name) : "";
  if (!name) return undefined;
  return { name, description: oneLine(fields.description ?? ""), instructions: (m[2] ?? "").trim() };
}

const unquote = (v: string): string => {
  const t = v.trim();
  return /^(".*"|'.*')$/.test(t) ? t.slice(1, -1) : t;
};

export function formatSkillFile(draft: SkillInput): string {
  return `---\nname: ${oneLine(draft.name)}\ndescription: ${oneLine(draft.description)}\n---\n\n${draft.instructions.trim()}\n`;
}

/** Why a draft can't be saved, or undefined. `secrets` are the saving bot's secret values, when a bot saves it. */
export function skillProblem(draft: SkillInput, secrets: Readonly<Record<string, string>> = {}): string | undefined {
  const name = oneLine(draft.name);
  if (!name) return "A skill needs a name.";
  if (name.length > MAX_SKILL_NAME) return `A skill's name can be at most ${MAX_SKILL_NAME} characters.`;
  if (!slugFor(name)) return "A skill's name needs some letters or numbers.";
  if (!oneLine(draft.description)) return "A skill needs a short description.";
  if (oneLine(draft.description).length > MAX_SKILL_DESCRIPTION) {
    return `A skill's description can be at most ${MAX_SKILL_DESCRIPTION} characters.`;
  }
  if (!draft.instructions.trim()) return "A skill needs instructions.";
  if (draft.instructions.length > MAX_SKILL_BODY) return "Those instructions are too long for a skill.";
  // The same rules as memory: no secret values, nothing shaped like a key.
  if ([name, draft.description, draft.instructions].some((part) => holdsSecret(part, secrets))) {
    return "That skill looks like it holds a password or key. Skills are shared, so they can't keep secrets.";
  }
  return undefined;
}

/** The block added to a run's instructions: every skill's name and description, within `budget` characters. */
export function skillsBlock(skills: readonly SkillSummary[], budget = SKILLS_BUDGET): string {
  const lines: string[] = [];
  let used = 0;
  let left = 0;
  for (const s of skills) {
    const line = `- ${s.name}: ${s.description}`;
    if (used + line.length + 1 > budget) {
      left++;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return "";
  return [
    "Skills you can use (read one with read_skill before following it; save_skill keeps a new one):",
    ...lines,
    ...(left ? [`…and ${left} more (list_skills).`] : []),
  ].join("\n");
}

export class SkillStore {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "skills");
    mkdirSync(this.dir, { recursive: true });
  }

  list(): SkillSummary[] {
    const out: SkillSummary[] = [];
    for (const slug of readdirSync(this.dir)) {
      if (!isSlug(slug)) continue;
      const skill = this.get(slug);
      if (skill) out.push({ slug, name: skill.name, description: skill.description, updatedAt: skill.updatedAt });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  get(slug: string): Skill | undefined {
    if (!isSlug(slug)) return undefined;
    const file = join(this.dir, slug, "SKILL.md");
    if (!existsSync(file)) return undefined;
    try {
      const parsed = parseSkillFile(readFileSync(file, "utf8"));
      if (!parsed) {
        console.warn(`Skipped skill ${slug}: its SKILL.md has no name in its front matter`);
        return undefined;
      }
      return { slug, ...parsed, updatedAt: statSync(file).mtimeMs };
    } catch (err) {
      console.warn(`Couldn't read skill ${slug}:`, err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  /** Finds a skill by slug, or by name ignoring case. */
  find(nameOrSlug: string): Skill | undefined {
    const direct = this.get(nameOrSlug) ?? this.get(slugFor(nameOrSlug));
    if (direct) return direct;
    const wanted = oneLine(nameOrSlug).toLowerCase();
    const hit = this.list().find((s) => s.name.toLowerCase() === wanted);
    return hit ? this.get(hit.slug) : undefined;
  }

  /**
   * Saves a skill: a new one at the name's slug, or over the one at `slug` (an edit, which keeps its folder even when
   * the name changes). Throws SkillError when the draft can't be saved.
   */
  save(draft: SkillInput, options: { slug?: string; secrets?: Readonly<Record<string, string>> } = {}): Skill {
    const problem = skillProblem(draft, options.secrets);
    if (problem) throw new SkillError(problem);
    const slug = options.slug ?? slugFor(draft.name);
    if (!isSlug(slug)) throw new SkillError("That isn't a skill's name.");
    const folder = join(this.dir, slug);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "SKILL.md");
    const temp = `${file}.tmp`;
    writeFileSync(temp, formatSkillFile(draft));
    renameSync(temp, file);
    const saved = this.get(slug);
    if (!saved) throw new SkillError("The skill couldn't be read back after saving.");
    return saved;
  }

  remove(slug: string): boolean {
    if (!isSlug(slug) || !existsSync(join(this.dir, slug))) return false;
    rmSync(join(this.dir, slug), { recursive: true, force: true });
    return true;
  }

  /** A run's access: every skill, and saving with the bot's secrets kept out. */
  access(secrets: () => Readonly<Record<string, string>>): SkillAccess {
    return {
      list: () => this.list(),
      read: (nameOrSlug) => this.find(nameOrSlug),
      save: (draft) => this.save(draft, { secrets: secrets() }),
    };
  }
}
