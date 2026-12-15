// Email thread links idle for 30 days are pruned on start and daily (#392); the bridge-wide link and other apps' links
// stay, and a thread in use is kept. Offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ANY_CHAT } from "../src/bridges/links.ts";
import { BridgeManager } from "../src/bridges/manager.ts";
import { BridgeStore, THREAD_LINK_IDLE_MS } from "../src/bridges/store.ts";
import { MemorySecretStore } from "../src/secrets.ts";

const DAY = 24 * 60 * 60 * 1000;

test("email thread links idle for 30 days are pruned on start; the * link, busy threads and other apps stay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-prune-"));
  let now = Date.now();
  const store = new BridgeStore(dir, new MemorySecretStore());
  const manager = new BridgeManager({
    store,
    factories: [],
    sink: { visibleBots: () => [], message: async () => {}, input: async () => {} },
    now: () => now,
  });
  try {
    const email = store.create({ kind: "email", name: "Mail", secrets: {}, allow: ["a@example.com"] }, null);
    const tg = store.create({ kind: "telegram", name: "TG", secrets: {}, allow: ["1"] }, null);
    store.link(email.id, { chatId: ANY_CHAT, botId: "nova" });
    store.link(email.id, { chatId: "<old@x>", botId: "nova", threadId: "e1" });
    store.link(email.id, { chatId: "<busy@x>", botId: "nova", threadId: "e2" });
    store.link(email.id, { chatId: "<new@x>", botId: "nova", threadId: "e3" });
    store.link(tg.id, { chatId: "42", botId: "nova", threadId: "e4" });

    // Thirty-one days on, one thread had mail yesterday; another was linked recently.
    const links = (id: string) => store.get(id)?.links ?? [];
    const age = (chatId: string, days: number) =>
      links(email.id).find((l) => l.chatId === chatId && Object.assign(l, { linkedAt: now - days * DAY }));
    age("<old@x>", 31);
    age("<busy@x>", 31);
    age("<new@x>", 2);
    for (const l of links(tg.id)) l.linkedAt = now - 90 * DAY;
    store.touch(email.id, "<busy@x>", now - DAY);
    store.touch(email.id, ANY_CHAT, now);

    manager.startAll();
    assert.deepEqual(
      links(email.id).map((l) => l.chatId),
      [ANY_CHAT, "<busy@x>", "<new@x>"],
    );
    assert.deepEqual(
      links(tg.id).map((l) => l.chatId),
      ["42"],
      "only email bridges are pruned",
    );
    // Saved, so a restart doesn't bring them back.
    assert.equal(new BridgeStore(dir, new MemorySecretStore()).get(email.id)?.links.length, 3);

    // The daily check: once the busy thread has been quiet for 30 days, it goes too.
    now += THREAD_LINK_IDLE_MS;
    assert.equal(manager.prune(), 2);
    assert.deepEqual(
      links(email.id).map((l) => l.chatId),
      [ANY_CHAT],
    );
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a thread link is touched at most hourly", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-touch-"));
  try {
    const store = new BridgeStore(dir, new MemorySecretStore());
    const b = store.create({ kind: "email", name: "Mail", secrets: {}, allow: [] }, null);
    store.link(b.id, { chatId: "<t@x>", botId: "nova", threadId: "e1" });
    const linkedAt = store.get(b.id)?.links[0]?.linkedAt ?? 0;
    store.touch(b.id, "<t@x>", linkedAt + 60_000);
    assert.equal(store.get(b.id)?.links[0]?.lastActive, undefined);
    store.touch(b.id, "<t@x>", linkedAt + 2 * 60 * 60_000);
    assert.equal(store.get(b.id)?.links[0]?.lastActive, linkedAt + 2 * 60 * 60_000);
    store.touch(b.id, "<unknown@x>", linkedAt + 9 * 60 * 60_000);
    assert.equal(store.get(b.id)?.links.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
