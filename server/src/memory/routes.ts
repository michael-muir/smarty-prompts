// The /memory routes (#256): what Settings › Memory lists, edits, shares, deletes and turns off.
import { type DataOwner, owns } from "../teams/owner.ts";
import type { MemoryStore } from "./store.ts";
import { MemoryError } from "./store.ts";

export interface RouteAnswer {
  status: number;
  body: unknown;
}

/**
 * Answers a /memory request. `rest` is what follows /memory; `body` is the parsed JSON body ({} without one).
 * `secrets(botId)` gives a bot's secret values, so an edit can't put one into memory.
 */
export function memoryRoute(
  store: MemoryStore,
  method: string,
  rest: readonly string[],
  body: Record<string, unknown>,
  isBot: (id: string) => boolean,
  secrets: (botId: string) => Readonly<Record<string, string>>,
  owner?: DataOwner,
): RouteAnswer {
  if (rest.length === 0 && method === "GET")
    return { status: 200, body: { memories: store.all(owner), off: store.offBots() } };
  if (rest.length === 2 && rest[0] === "bots" && method === "PUT") {
    const botId = rest[1] ?? "";
    if (!isBot(botId)) return { status: 404, body: { error: "Unknown bot" } };
    if (typeof body.enabled !== "boolean") return { status: 400, body: { error: "enabled must be true or false" } };
    store.setEnabled(botId, body.enabled);
    return { status: 200, body: { off: store.offBots() } };
  }
  const id = rest.length === 1 ? rest[0] : undefined;
  // Someone else's memory reads as no memory (#285).
  const found = id ? store.get(id) : undefined;
  const memory = found && owns(owner, found.personId) ? found : undefined;
  if (!id || (method !== "PATCH" && method !== "DELETE")) return { status: 404, body: { error: "Not found" } };
  if (!memory) return { status: 404, body: { error: "That memory doesn't exist." } };
  if (method === "DELETE") {
    store.remove(id);
    return { status: 200, body: { ok: true } };
  }
  if (body.text !== undefined && typeof body.text !== "string") {
    return { status: 400, body: { error: "text must be text" } };
  }
  if (body.shared !== undefined && body.shared !== true) {
    return { status: 400, body: { error: "shared can only be true" } };
  }
  try {
    const updated = store.update(
      id,
      {
        ...(typeof body.text === "string" ? { text: body.text } : {}),
        ...(body.shared === true ? { shared: true as const } : {}),
      },
      secrets(memory.botId),
    );
    return { status: 200, body: updated };
  } catch (err) {
    if (err instanceof MemoryError) return { status: 400, body: { error: err.message } };
    throw err;
  }
}
