// The visual-review checklist: every scene is distinct, and each named reference shot is in the repo.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SCENES } from "../src/main/review-fixtures.ts";

/** id → file in reference/screens, or null when that screen has no reference shot. */
const EXPECTED: Readonly<Record<string, string | null>> = {
  welcome: "03-onb1.png",
  "choose-server": null,
  "onboarding-model": "04-onb2.png",
  "onboarding-name": null,
  chat: "06-main-welcome.png",
  sidebar: "07-sidebar.png",
  thread: "12-main-full.png",
  peers: null,
  "chat-restart": null,
  "chat-orphaned-card": null,
  choice: null,
  "bot-sandbox": null,
  voice: "33-voice.png",
  language: "34-language.png",
  panel: "30-panel-activity.png",
  "panel-tasks": null,
  "panel-team-add": null,
  "panel-team-bot": null,
  "panel-share-secrets": null,
  "panel-library": "31-panel-library.png",
  "page-viewer": null,
  "page-viewer-sharing": null,
  "bot-menu": "39-sidebar-ctx.png",
  "settings-general": "23-settings-General.png",
  "settings-updates": "23-settings-Updates.png",
  "update-downloading": null,
  "update-restart": null,
  "settings-models": null,
  "settings-model-roles": null,
  "settings-sandboxes": null,
  "settings-voice": null,
  "settings-integrations": null,
  "settings-integrations-team": null,
  "settings-computer": "23-settings-Computer.png",
  "settings-permissions": "23-settings-Permissions.png",
  "routine-chat": null,
  "routine-card": null,
  "routine-editor": null,
  "routine-menu": null,
  "settings-routines": null,
  "settings-mailboxes": null,
  "mailbox-add": null,
  "routine-email": null,
  "settings-bridges": null,
  "bridge-manage": null,
  "bridge-recent-chats": null,
  "bridge-share-team": null,
  "bridge-add": null,
  "bridge-add-teams": null,
  "bridge-add-whatsapp": null,
  "bridge-add-signal": null,
  "bridge-whatsapp": null,
  "bridge-matrix": null,
  "bridge-add-email": null,
  "bridge-email": null,
  "mailbox-smtp": null,
  "chat-bridged": null,
  "settings-memory": null,
  "settings-team": null,
  "settings-team-invite": "24-invite.png",
  "settings-usage-person": "23-settings-Usage.png",
  "settings-skills": "27-skills.png",
  "settings-apps": null,
  "connector-custom": null,
  "settings-vault": "23-settings-Vault.png",
  "vault-item": null,
  "vault-approval": null,
  "room-chat": null,
  "room-new": null,
  "local-approval": null,
  "teach-menu": "09-composer-menu.png",
  "teach-start": null,
  "teach-review": null,
  "phone-chat": "mobile/01-chat.png",
  "phone-drawer": "mobile/02-drawer.png",
  "phone-panel": "mobile/03-bot-panel.png",
  "phone-bot-menu": "mobile/04-bot-menu.png",
  "phone-new-bot": "mobile/05-new-bot.png",
  "phone-settings": "mobile/06-settings.png",
  "phone-message-actions": "mobile/08-message-actions.png",
  "phone-approval": "mobile/09-approval-card.png",
  "phone-error": "mobile/10-error.png",
  "phone-welcome": "mobile/11-welcome.png",
  "tablet-chat": "narrow/01-tablet-chat.png",
  "tablet-panel": "narrow/02-tablet-bot-panel.png",
  "tablet-settings": "narrow/06-tablet-settings.png",
};

test("review scenes: every id is unique and every reference shot exists", () => {
  const ids = SCENES.map((scene) => scene.id);
  assert.deepEqual(ids, Object.keys(EXPECTED));
  assert.equal(new Set(ids).size, ids.length);
  const screens = join(process.cwd(), "..", "reference", "screens");
  for (const scene of SCENES) {
    assert.ok(scene.title.length > 0, scene.id);
    assert.ok(scene.start.length > 0, scene.id);
    assert.ok(scene.until.length > 0, scene.id);
    assert.equal(scene.reference, EXPECTED[scene.id], scene.id);
    if (scene.reference) assert.equal(existsSync(join(screens, scene.reference)), true, scene.reference);
  }
});
