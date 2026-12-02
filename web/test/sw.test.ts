// The service worker's choices (issue 175): only the app's own files come from the cache, never the gateway's answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { shellPath, staleCaches } from "../src/sw.ts";

const shell = ["/", "/assets/index-abc.js", "/manifest.webmanifest"];
const origin = "https://bots.example";

test("sw: shell files are served from the cache; the API and other sites never are", () => {
  assert.equal(shellPath(`${origin}/`, origin, "GET", shell), "/");
  assert.equal(shellPath(`${origin}/assets/index-abc.js`, origin, "GET", shell), "/assets/index-abc.js");
  assert.equal(shellPath(`${origin}/bots`, origin, "GET", shell), undefined);
  assert.equal(shellPath(`${origin}/api/v1/bots`, origin, "GET", shell), undefined);
  assert.equal(shellPath(`${origin}/assets/index-abc.js`, origin, "POST", shell), undefined);
  assert.equal(shellPath("https://elsewhere.example/", origin, "GET", shell), undefined);
  assert.equal(shellPath("not a url", origin, "GET", shell), undefined);
});

test("sw: an activated build drops the older shells and nothing else", () => {
  assert.deepEqual(staleCaches(["shell-a", "shell-b", "other"], "shell-b"), ["shell-a"]);
});
