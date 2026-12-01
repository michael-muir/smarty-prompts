import {
  CardRequestError,
  describeAnswer,
  parseCardRequest,
  showCardDescription,
  showCardKinds,
  showCardSchema,
} from "../cards.ts";
import { CARD_KINDS, type CardRequest } from "../types.ts";
import { short, str, type Tool, ToolInputError } from "./types.ts";

/** Asks the user to pick from a few choices. Read-only: asking needs no approval, and nothing is changed. */
export const askUserTool: Tool = {
  spec: {
    name: "ask_user",
    description:
      "Ask the user a question with 2 to 6 short choices, shown as a card they can tap. Use it when a quick pick " +
      "helps more than an open question. Returns the user's answer.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, one short sentence." },
        options: {
          type: "array",
          items: { type: "string" },
          minItems: 2,
          maxItems: 6,
          description: "The choices, a few words each.",
        },
        allow_other: { type: "boolean", description: "Let the user type their own answer too." },
      },
      required: ["question", "options"],
    },
  },
  approval: "none",
  promptNote: "To offer the user a few choices, use ask_user instead of listing them in text.",
  summarize: (input) => `Asking: ${short(input.question)}`,
  async run(input, ctx) {
    const question = str(input, "question");
    const raw = input.options;
    if (
      !Array.isArray(raw) ||
      raw.length < 2 ||
      raw.length > 6 ||
      !raw.every((o) => typeof o === "string" && o.trim())
    ) {
      throw new ToolInputError('"options" must be 2 to 6 non-empty strings.');
    }
    const labels = [...new Set(raw.map((o: string) => o.trim().slice(0, 100)))];
    if (labels.length < 2) throw new ToolInputError('"options" must hold at least 2 different choices.');
    if (!ctx.ask)
      return { ok: false, output: "Questions with choices can't be shown here. Ask in plain text instead." };
    const answer = await ctx.ask({
      prompt: question.slice(0, 300),
      options: labels.map((label) => ({ label, value: label })),
      allowCustom: input.allow_other === true,
    });
    if (answer === undefined) return { ok: false, output: "The run was stopped before the user answered." };
    return { ok: true, output: `The user answered: ${answer}` };
  },
};

/** Shows a widget or form card (#19). Offered only when the user's app can show cards. Read-only: nothing changes. */
export const showCardTool: Tool = {
  spec: {
    name: "show_card",
    description: showCardDescription(showCardKinds(CARD_KINDS)),
    inputSchema: showCardSchema(showCardKinds(CARD_KINDS)),
  },
  // Only the kinds this user's app can show, so the model isn't offered a form it can't use.
  specFor: (run) => ({
    name: "show_card",
    description: showCardDescription(showCardKinds(run.cardKinds ?? [])),
    inputSchema: showCardSchema(showCardKinds(run.cardKinds ?? [])),
  }),
  approval: "none",
  promptNote: "To have the user pick one option or fill in a short form, use show_card.",
  available: (run) => showCardKinds(run.cardKinds ?? []).length > 0,
  summarize: (input) => `Asking: ${short(input.prompt ?? input.title)}`,
  async run(input, ctx) {
    if (input.kind === "secret") throw new ToolInputError("Ask for secrets with request_secret.");
    let card: CardRequest;
    try {
      card = parseCardRequest(input, showCardKinds(ctx.cardKinds ?? []));
    } catch (err) {
      if (err instanceof CardRequestError) throw new ToolInputError(err.message);
      throw err;
    }
    if (!ctx.card) return { ok: false, output: "Cards can't be shown here. Ask in plain text instead." };
    const answer = await ctx.card(card);
    if (answer === undefined) return { ok: false, output: "The run was stopped before the user answered." };
    return { ok: true, output: describeAnswer(card, answer) };
  },
};
