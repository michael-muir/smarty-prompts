# #262 8-7 UI: Settings › Memory and Settings › Skills

Issue: #262 · Milestone: Phase 8 · Requirements: P-MEM-2, P-SKL-1 · Design: TRD §7 · Builds on #256, #257

## Goal

The person can see what bots remember and the skills they share, and change them: edit, share or delete a memory,
turn memory off per bot, and view, edit or delete a skill.

## Scope

- In: two Settings pages, the gateway calls behind them (contracts, client, desktop IPC checks), review scenes.
- Out: creating a skill by hand (bots save skills; Teach a task drafts them, 8-6/8-9); the bot panel Library tab
  (8-8).

## Design

**Calls** (`packages/contracts/src/gateway-calls.ts`, client and IPC checks): `listMemories`, `updateMemory`,
`deleteMemory`, `setBotMemory`, `listSkills`, `getSkill`, `updateSkill`, `deleteSkill`, over the `/memory` and
`/skills` routes from #256 and #257.

**Settings › Memory** (`MemoryPage.tsx`): a short note; a "Remember things" card with one switch per bot; a search
field; the memories, newest first, each with its owner ("Shared with every bot" or the bot's name) and Edit, Share
(own memories only) and Delete. Edit opens an inline text box with Save and Cancel (Escape cancels); Delete asks in the app's confirm dialog. An error from the gateway (for example "That looks like a
password or key") shows above the list.

**Settings › Skills** (`SkillsPage.tsx`): like the reference's searchable list (`27-skills.png`): a search field and
rows with an icon, name, description, and Edit and Delete. Edit loads the skill and opens an inline form with name,
description and instructions.

**Showing the pages:** the nav shows Memory and Skills only when the gateway answers `listSkills` (an older gateway
answers 404), like Voice. That also keeps every earlier review capture unchanged: in review, only the two new scenes
answer these calls.

Styling reuses the Connected apps and Vault classes; the few new rules (`knowledge.css`) use tokens only. Every
control is a button, input or switch with the app's focus ring.

## Test plan

| Acceptance criterion | Shown by |
| --- | --- |
| Review, edit, delete and share memories | Review scene `settings-memory`; manual check below; routes tested in `memory.test.ts` |
| Turn memory off per bot | Review scene `settings-memory` (Nova off); `memory.test.ts` routes test |
| View, edit and delete skills | Review scene `settings-skills` against `27-skills.png`; manual check; `skills.test.ts` routes test |
| Searches | `packages/ui/test/knowledge.test.ts` |
| Calls pass the desktop IPC checks | `app/test` IPC check tests (every call has a check) |

Manual check: open each page, Tab through the switches, search, Edit, Share, Delete; Escape closes an editor and
then the dialog; light and dark; reduced motion (no new motion).

## Risks and open questions

- Many memories make a long page; a search is enough for now.
