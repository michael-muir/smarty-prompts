// The E2B desktop template (#170): container/box's Dockerfile adapted for E2B, checked against the real file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { e2bDockerfile } from "../../container/e2b/dockerfile.ts";

const box = join(import.meta.dirname, "..", "..", "container", "box");
const files = {
  "desktop.sh": readFileSync(join(box, "desktop.sh"), "utf8"),
  "cdp.py": readFileSync(join(box, "cdp.py"), "utf8"),
};

test("e2b template: COPY inlined, no start command, the E2B user's home", () => {
  const out = e2bDockerfile(readFileSync(join(box, "Dockerfile"), "utf8"), files);
  assert.doesNotMatch(out, /^COPY\s/m);
  assert.doesNotMatch(out, /^(CMD|EXPOSE)\s/m);
  assert.doesNotMatch(out, /\/home\/box/);
  assert.match(out, /^WORKDIR \/home\/user$/m);
  assert.match(out, /^ENV HOME=\/home\/user /m);
  const inlined =
    /^RUN mkdir -p "\$\(dirname \/usr\/local\/bin\/box-desktop\)" && echo (\S+) \| base64 -d > \/usr\/local\/bin\/box-desktop$/m.exec(
      out,
    );
  assert.equal(Buffer.from(inlined?.[1] ?? "", "base64").toString("utf8"), files["desktop.sh"]);
  assert.match(out, /> \/opt\/smarty\/cdp\.py$/m);
  assert.match(out, /^FROM /m);
});

test("e2b template: a COPY it can't inline is refused", () => {
  assert.throws(() => e2bDockerfile("FROM x\nCOPY missing.sh /x\n", {}), /give the file's contents/);
  assert.throws(() => e2bDockerfile("FROM x\nCOPY --chown=1 a /x\n", { a: "" }), /Can't inline/);
  assert.throws(() => e2bDockerfile("FROM x\nCOPY a $(evil)\n", { a: "" }), /plain path/);
});
