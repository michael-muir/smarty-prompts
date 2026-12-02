// The /skills routes (#257): what Settings › Skills lists, shows, edits and deletes.
import type { RouteAnswer } from "../memory/routes.ts";
import { SkillError, type SkillStore } from "./store.ts";

/** Answers a /skills request. `rest` is what follows /skills; `body` is the parsed JSON body ({} without one). */
export function skillsRoute(
  store: SkillStore,
  method: string,
  rest: readonly string[],
  body: Record<string, unknown>,
): RouteAnswer {
  if (rest.length === 0 && method === "GET") return { status: 200, body: store.list() };
  const slug = rest.length === 1 ? (rest[0] ?? "") : "";
  if (!slug) return { status: 404, body: { error: "Not found" } };
  const skill = store.get(slug);
  if (method === "GET") return skill ? { status: 200, body: skill } : { status: 404, body: { error: "No such skill" } };
  if (method === "DELETE") {
    return store.remove(slug) ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "No such skill" } };
  }
  if (method === "PUT") {
    if (!skill) return { status: 404, body: { error: "No such skill" } };
    const { name, description, instructions } = body;
    if (typeof name !== "string" || typeof description !== "string" || typeof instructions !== "string") {
      return { status: 400, body: { error: "name, description and instructions must be text" } };
    }
    try {
      return { status: 200, body: store.save({ name, description, instructions }, { slug }) };
    } catch (err) {
      if (err instanceof SkillError) return { status: 400, body: { error: err.message } };
      throw err;
    }
  }
  return { status: 404, body: { error: "Not found" } };
}
