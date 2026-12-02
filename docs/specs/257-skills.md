# #257 8-2 Skills library and tools

Issue: #257 · Milestone: Phase 8 · Requirements: P-SKL-1, FR-SKL-1 · Design: TRD §7

## Goal

Skills are reusable instructions every bot can use: a bot sees each skill's name and description at the start of
a run, reads one with `read_skill` when it's relevant, and saves a new one with `save_skill` after the person
approves. The person can list, edit and delete skills through the gateway (the Settings › Skills page is #262).

## Scope

- In: the store (`server/src/skills/`), `list_skills`, `read_skill`, `save_skill`, the skills block in the run's
  instructions (built-in loop and Pi provider), the `/skills` routes.
- Out: the Settings › Skills page (#262); drafting a skill from a recording (Teach a task, 8-6, which calls
  `save_skill`'s store function described below); a skills marketplace; running scripts that ship with a skill.

## Design

**Files:** `DATA_DIR/skills/<slug>/SKILL.md`, shared by every bot, with optional extra files beside it (kept, not
read by the tools yet). `SKILL.md` is front matter plus a Markdown body:

```markdown
---
name: Weekly report
description: Collects the week's merged pull requests into a short report.
---
1. …
```

The front matter holds `name` and `description` only, one line each (`key: value`, no YAML library: no new
dependency). The slug comes from the name: lower case, runs of other characters become `-`, at most 64
characters. A folder whose `SKILL.md` can't be read or has no name is skipped with a warning naming the folder.
Writes go to a temp file and rename.

**Context:** `RunRequest.skills` (a `SkillAccess`) is set by the gateway for every run when the store is there.
`runInstructions(req)` adds a block listing each skill as `- name: description`, at most 3,000 characters; the
loop and the Pi provider both use it.

**Tools:**

| Tool | Input | Approval | Does |
| --- | --- | --- | --- |
| `list_skills` | `{}` | none | names, slugs and descriptions |
| `read_skill` | `{name}` (name or slug) | none | the full `SKILL.md` body |
| `save_skill` | `{name, description, instructions}` | ask | creates the skill, or replaces the one with that slug |

`save_skill` asks because a skill changes what every bot does later. Bodies are refused when they hold one of the
bot's secret values or a key shape (the memory rules from #256).

**For Teach a task (8-6):** call `SkillStore.save({name, description, instructions})` on the server, or have the
model call the `save_skill` tool with the same three strings. It returns the saved `Skill` (with `slug`) or throws
`SkillError` with a reason to show.

## Interfaces

```ts
// server/src/types.ts
export interface SkillSummary { slug: string; name: string; description: string; updatedAt: number }
export interface Skill extends SkillSummary { instructions: string }
export interface SkillDraft { name: string; description: string; instructions: string }
export interface SkillAccess {
  list(): SkillSummary[];
  read(nameOrSlug: string): Skill | undefined;
  save(draft: SkillDraft): Skill;      // throws SkillError
}
```

Routes (also under `/api/v1`):

| Route | Body | Answer |
| --- | --- | --- |
| `GET /skills` | | `SkillSummary[]` |
| `GET /skills/:slug` | | `Skill`; 404 |
| `PUT /skills/:slug` | `{name, description, instructions}` | `Skill` (renaming keeps the slug); 400 with why |
| `DELETE /skills/:slug` | | `{ok: true}`; 404 |

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Skills as `DATA_DIR/skills/<slug>/SKILL.md` shared by every bot | `skills.test.ts`: "saves, reads and lists SKILL.md folders" |
| `list_skills`, `read_skill`, `save_skill` (asks) | "the skill tools list, read and save; save asks" |
| Names and descriptions offered to every run | "every run's system prompt lists the skills" |
| Routes to list, edit and delete | "the skill routes list, read, edit and delete" |

Other tests: bad front matter is skipped; a secret in the body is refused; slugs can't escape the folder.

## Risks and open questions

- Front matter is a small subset of YAML; skills written elsewhere with multi-line values keep their first line.
