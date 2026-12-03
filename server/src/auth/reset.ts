// `node src/main.ts reset-password <name>` (#160) and `create-account <name>` (#288): a password from stdin, run on
// the gateway's own computer.
import { hashPassword, passwordProblem } from "./passwords.ts";
import type { AuthStore } from "./store.ts";

/** Sets the password and ends the account's sessions. Returns what to print; throws with a message to show. */
export async function resetPassword(store: AuthStore, name: string, password: string): Promise<string> {
  const account = store.accountByName(name);
  if (!account) throw new Error(`No account named "${name}".`);
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const ended = store.setPassword(account.id, await hashPassword(password));
  return `New password set for ${account.name}; ${ended.length} sign-in(s) ended. Paired devices stay.`;
}

/**
 * `node src/main.ts create-account <name>` (#288): the first account, made on the gateway's own computer. A server
 * in a container can't use the web setup screen, which only answers loopback. Throws with a message to show.
 */
export async function createFirstAccount(store: AuthStore, name: string, password: string): Promise<string> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const account = store.createAccount(name, await hashPassword(password));
  return `Account ${account.name} made. Sign in with it from the web app, the desktop app or the phone.`;
}

/** The first line of stdin, without its line break. */
export async function readLine(stdin: NodeJS.ReadableStream): Promise<string> {
  let text = "";
  for await (const chunk of stdin) {
    text += String(chunk);
    const nl = text.indexOf("\n");
    if (nl >= 0) return text.slice(0, nl).replace(/\r$/, "");
  }
  return text.replace(/\r?\n?$/, "");
}
