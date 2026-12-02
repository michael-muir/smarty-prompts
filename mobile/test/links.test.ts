// The phone app's links and gateway addresses (issue 176).
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGateway, parseDeepLink } from "../src/links.ts";

test("deep links: pair and bot links; anything else is ignored", () => {
  assert.deepEqual(parseDeepLink("smartyprompts://pair?gateway=https%3A%2F%2Fbots.example.com&code=ABCD2345"), {
    kind: "pair",
    gateway: "https://bots.example.com",
    code: "ABCD2345",
  });
  assert.deepEqual(parseDeepLink("smartyprompts://bot/nova?entry=e12"), { kind: "bot", botId: "nova", entryId: "e12" });
  assert.deepEqual(parseDeepLink("smartyprompts://bot/nova"), { kind: "bot", botId: "nova" });
  assert.equal(parseDeepLink("smartyprompts://pair?code=X"), undefined);
  assert.equal(parseDeepLink("smartyprompts://settings"), undefined);
  assert.equal(parseDeepLink("https://bots.example.com/pair?code=X"), undefined);
  assert.equal(parseDeepLink("not a link"), undefined);
});

test("gateway address: https anywhere, plain http only on the local network", () => {
  assert.deepEqual(checkGateway(" https://bots.example.com/ "), { ok: true, url: "https://bots.example.com" });
  assert.equal(checkGateway("http://10.0.2.2:8788").ok, true);
  assert.equal(checkGateway("http://192.168.1.4:8787").ok, true);
  assert.equal(checkGateway("http://bots.example.com").ok, false);
  assert.equal(checkGateway("bots").ok, false);
});
