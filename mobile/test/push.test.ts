// Push on the phone (issue 177): which kind, what Settings says, registering each target once, and chats opened from
// notifications before the app is ready.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenChats } from "../src/open-chats.ts";
import { chooseKind, PushRegistration, pushStatus } from "../src/push.ts";

const none = { apns: { configured: false }, fcm: { configured: false } };
const both = { apns: { configured: true }, fcm: { configured: true } };

test("push kind: a distributor on Android first; APNs and FCM only when the gateway has them", () => {
  assert.equal(chooseKind("android", true, none), "ntfy");
  assert.equal(chooseKind("android", true, both), "ntfy");
  assert.equal(chooseKind("android", false, both), "fcm");
  assert.equal(chooseKind("android", false, none), undefined);
  assert.equal(chooseKind("ios", false, both), "apns");
  assert.equal(chooseKind("ios", false, none), undefined);
  assert.equal(chooseKind("ios", false, undefined), undefined);
});

test("push status: Settings tells an Android phone without a distributor to install one", () => {
  assert.equal(pushStatus("android", "ntfy"), "on");
  assert.equal(pushStatus("android", undefined), "no-distributor");
  assert.equal(pushStatus("ios", undefined), "off");
});

test("push registration: each target is sent once; a new one is sent again; a failure is tried next time", async () => {
  const sent: string[] = [];
  let fail = true;
  const reg = new PushRegistration(async (kind, target) => {
    if (fail) {
      fail = false;
      throw new Error("offline");
    }
    sent.push(`${kind}:${target}`);
  });
  await assert.rejects(reg.set("ntfy", "http://127.0.0.1:2586/upA"), /offline/);
  await reg.set("ntfy", "http://127.0.0.1:2586/upA");
  await reg.set("ntfy", "http://127.0.0.1:2586/upA");
  await reg.set("ntfy", null);
  await reg.set("ntfy", "http://127.0.0.1:2586/upB");
  assert.deepEqual(sent, ["ntfy:http://127.0.0.1:2586/upA", "ntfy:http://127.0.0.1:2586/upB"]);
});

test("open chats: a chat asked for before the UI listens waits for it; later ones go straight through", () => {
  const chats = new OpenChats();
  chats.open("nova", "e12");
  const seen: unknown[] = [];
  const stop = chats.listen((botId, entryId) => seen.push([botId, entryId]));
  chats.open("atlas");
  stop();
  chats.open("pip");
  assert.deepEqual(seen, [
    ["nova", "e12"],
    ["atlas", undefined],
  ]);
});
