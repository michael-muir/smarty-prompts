// The microphone permission (#36): only media, audio only, only the app's own page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowPermission } from "../src/main/media-permission.ts";

const own = (url: string) => url.startsWith("file:///app/");

test("media permission: only media, only audio, only the own page", () => {
  assert.equal(allowPermission("media", { requestingUrl: "file:///app/index.html", mediaTypes: ["audio"] }, own), true);
  assert.equal(
    allowPermission("media", { requestingUrl: "file:///app/index.html", mediaTypes: ["video"] }, own),
    false,
  );
  assert.equal(
    allowPermission("media", { requestingUrl: "file:///app/index.html", mediaTypes: ["audio", "video"] }, own),
    false,
  );
  assert.equal(allowPermission("media", { requestingUrl: "https://example.com/", mediaTypes: ["audio"] }, own), false);
  assert.equal(allowPermission("media", { mediaTypes: ["audio"] }, own), false);
  assert.equal(allowPermission("geolocation", { requestingUrl: "file:///app/index.html" }, own), false);
});
