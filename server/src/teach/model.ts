// Teach a task (#261): which model sees a recording's frames, from the bot's model roles or its own model.
import { knowsModel } from "../agent/connections.ts";
import type { ReadyModel } from "../agent/roles.ts";
import { readyModel } from "../providers/pi.ts";
import type { PresetDirectory } from "../providers/pi-presets.ts";
import type { Bot, ModelRef, ModelRoles } from "../types.ts";

const NO_MODEL = "Choose a computer-use model that can see images in Settings › Models to teach a task.";

/**
 * The computer-use role first, then the first main model, then the bot's own model. It has to be a model on Pi (an
 * API model) not known to be text-only; otherwise the answer says what to choose.
 */
export async function teachModel(
  bot: Bot,
  roles: Partial<ModelRoles>,
  directory: PresetDirectory,
  signal: AbortSignal,
): Promise<ReadyModel | string> {
  const role: ModelRef | undefined = roles.computerUse?.[0] ?? roles.main?.[0];
  const ref = role ?? { provider: bot.provider, model: bot.model ?? "" };
  const resolve = directory.get(ref.provider);
  if (!resolve) return NO_MODEL;
  // The bot's own server applies only to its own model.
  const target = await resolve(ref.model, { signal, ...(!role && bot.baseUrl ? { baseUrl: bot.baseUrl } : {}) });
  if (typeof target === "string") return target;
  const ready = readyModel(target);
  if (typeof ready === "string") return ready;
  if (ready.model.input.includes("image")) return ready;
  if (knowsModel(target.connection, target.model)) return `${ready.label} can't see images. ${NO_MODEL}`;
  // A model nobody has described (a local or newer one) is given the frames; if it can't read them, it says so.
  return { ...ready, model: { ...ready.model, input: ["text", "image"] } };
}
