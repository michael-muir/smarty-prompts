// The shared desktop image (container/box) as an E2B template's Dockerfile (#170): one file, no build context, no
// start command, and the E2B user's home as the workspace.

/** The E2B user's home, where the workspace is (server/src/sandbox/e2b.ts). */
export const E2B_HOME = "/home/user";

/**
 * Adapts container/box/Dockerfile for E2B:
 * - `COPY <file> <dest>` lines become `RUN` lines that write the file from base64, since the template is built without
 *   a build context.
 * - `CMD` and `EXPOSE` go: a start command would run while the template is built and be snapshotted, and the desktop
 *   needs a new password for each sandbox, so the gateway starts it.
 * - `/home/box` (HOME and WORKDIR) becomes the E2B user's home.
 * `files` maps each copied file's name to its contents. A COPY of a file not given, or with options, is refused.
 */
export function e2bDockerfile(dockerfile: string, files: Readonly<Record<string, string>>): string {
  const out: string[] = [];
  for (const line of dockerfile.replace(/\r\n/g, "\n").split("\n")) {
    const copy = /^COPY\s+(\S+)\s+(\S+)\s*$/.exec(line);
    if (/^COPY\s/.test(line)) {
      const [, from = "", to = ""] = copy ?? [];
      const content = files[from];
      if (!copy || content === undefined) throw new Error(`Can't inline "${line}": give the file's contents.`);
      if (!/^\/[\w./-]+$/.test(to)) throw new Error(`Can't inline "${line}": the destination isn't a plain path.`);
      const b64 = Buffer.from(content, "utf8").toString("base64");
      out.push(`RUN mkdir -p "$(dirname ${to})" && echo ${b64} | base64 -d > ${to}`);
      continue;
    }
    if (/^(CMD|EXPOSE)\s/.test(line)) continue;
    out.push(line.replaceAll("/home/box", E2B_HOME));
  }
  return out.join("\n");
}
