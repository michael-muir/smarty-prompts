import {
  CardRequestError,
  describeAnswer,
  parseCardRequest,
  REQUEST_SECRET_DESCRIPTION,
  REQUEST_SECRET_SCHEMA,
} from "../cards.ts";
import type { CardRequest } from "../types.ts";
import { short, type Tool, ToolInputError } from "./types.ts";

/** Asks the user for a secret on a card (#20). The model gets its name, never its value. */
export const requestSecretTool: Tool = {
  spec: { name: "request_secret", description: REQUEST_SECRET_DESCRIPTION, inputSchema: REQUEST_SECRET_SCHEMA },
  approval: "none",
  promptNote: "To use a password or key, ask for it with request_secret, never in the chat.",
  available: (run) => run.cardKinds?.includes("secret") ?? false,
  summarize: (input) => `Asking for ${short(input.label ?? input.name)}`,
  async run(input, ctx) {
    let card: CardRequest;
    try {
      card = parseCardRequest({ ...input, kind: "secret" }, ctx.cardKinds ?? []);
    } catch (err) {
      if (err instanceof CardRequestError) throw new ToolInputError(err.message);
      throw err;
    }
    if (!ctx.card) return { ok: false, output: "Secrets can't be asked for here." };
    const answer = await ctx.card(card);
    if (answer === undefined) return { ok: false, output: "The run was stopped before the user answered." };
    return { ok: true, output: describeAnswer(card, answer, "the shell tool") };
  },
};
