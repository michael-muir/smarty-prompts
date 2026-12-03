// The task routes (#259): list a bot's tasks, change or remove one, and stream every change to every client.
import type { ServerResponse } from "node:http";
import { TASK_STATES, type TaskChanged } from "../types.ts";
import { TaskError, type TaskStore } from "./store.ts";

/** `rest` is what follows /bots/:id/tasks. */
export async function botTasksRoute(
  store: TaskStore,
  botId: string,
  method: string,
  rest: string[],
  readJson: () => Promise<Record<string, unknown>>,
): Promise<{ status: number; body: unknown } | undefined> {
  if (rest.length === 0 && method === "GET") return { status: 200, body: store.list(botId) };
  const id = rest[0];
  if (rest.length !== 1 || !id) return undefined;
  if (!store.get(botId, id)) return { status: 404, body: { error: "There's no such task." } };
  if (method === "DELETE") {
    store.remove(botId, id);
    return { status: 204, body: undefined };
  }
  if (method !== "PATCH") return undefined;
  const body = await readJson();
  const state = TASK_STATES.find((s) => s === body.state);
  if (!state) return { status: 400, body: { error: `state must be one of ${TASK_STATES.join(", ")}` } };
  try {
    return { status: 200, body: store.update(botId, id, { state }) };
  } catch (err) {
    if (err instanceof TaskError) return { status: 400, body: { error: err.message } };
    throw err;
  }
}

/** `GET /tasks/events`: every task change, as `event: task-changed`, until the client goes. */
export function streamTaskChanges(
  res: ServerResponse,
  store: TaskStore,
  heartbeatMs: number,
  seesBot: (botId: string) => boolean = () => true,
): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write("retry: 2000\n: connected\n\n");
  // Only changes to the bots this person sees (#284).
  const unsubscribe = store.subscribe((change: TaskChanged) => {
    if (seesBot(change.botId)) res.write(`event: task-changed\ndata: ${JSON.stringify(change)}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(": ping\n\n"), heartbeatMs);
  res.on("close", () => {
    unsubscribe();
    clearInterval(heartbeat);
  });
}
