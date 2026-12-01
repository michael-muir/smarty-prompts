// Model roles (#165): fallbacks between models, the approval model's judgement, and merging role settings.
import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  completeSimple,
  createAssistantMessageEventStream,
  isContextOverflow,
  type Model,
  streamSimple,
} from "@mariozechner/pi-ai";
import { redact } from "../secrets.ts";
import type { ApprovalJudge } from "../tools/policy.ts";
import type { ModelRoles } from "../types.ts";

/** A model ready to call: Pi's model and the key to call it with. */
export interface ReadyModel {
  model: Model<Api>;
  apiKey: string;
  /** How the user knows it, for notices. */
  label: string;
}

/** Errors worth trying the next model for: rate limits, server errors, timeouts and an overflowing context. */
export function isRetryable(message: AssistantMessage, contextWindow?: number): boolean {
  if (message.stopReason !== "error") return false;
  const text = message.errorMessage ?? "";
  return (
    /\b(429|5\d\d)\b/.test(text) ||
    /rate.?limit|overloaded|unavailable|timed? ?out|timeout|ECONNRESET|ECONNREFUSED|connection error|fetch failed|socket|terminated/i.test(
      text,
    ) ||
    isContextOverflow(message, contextWindow)
  );
}

/**
 * A stream function that falls back to the next model when one fails with a retryable error before it has said
 * anything. Once a model's answer has started, it is the answer: a failure after that ends the turn as usual.
 */
export function fallbackStream(models: ReadyModel[], onSwitch: (from: ReadyModel, to: ReadyModel) => void): StreamFn {
  return (_model, context, options) => {
    const out = createAssistantMessageEventStream();
    void (async () => {
      for (const [i, ready] of models.entries()) {
        const next = models[i + 1];
        const held: AssistantMessageEvent[] = [];
        let started = false;
        let switched = false;
        const source = streamSimple(ready.model, context, { ...options, apiKey: ready.apiKey });
        for await (const ev of source) {
          if (!started && ev.type === "start") {
            held.push(ev);
            continue;
          }
          if (!started && ev.type === "error" && next && !options?.signal?.aborted) {
            if (isRetryable(ev.error, ready.model.contextWindow)) {
              onSwitch(ready, next);
              switched = true;
              break;
            }
          }
          if (!started) {
            started = true;
            for (const h of held) out.push(h);
          }
          out.push(ev);
        }
        if (!switched) {
          out.end();
          return;
        }
      }
      out.end();
    })().catch((err: unknown) => {
      console.error("fallback stream failed", err);
      out.end();
    });
    return out;
  };
}

const JUDGE_PROMPT = [
  "You check actions an AI assistant wants to take on the user's behalf.",
  'Answer only with JSON: {"decision":"allow"|"ask","reason":"<short>"}.',
  'Answer "allow" only for actions that are clearly safe, reversible and within what the user asked for.',
  'Answer "ask" for anything that deletes, spends money, sends messages, changes settings, or that you are unsure about.',
].join("\n");

/** Reads the judge's answer: only an explicit "allow" allows; anything else asks the user. */
export function parseVerdict(text: string): "allow" | "ask" {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return "ask";
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null && "decision" in parsed && parsed.decision === "allow"
      ? "allow"
      : "ask";
  } catch {
    return "ask";
  }
}

/** The approval model as a judge for the approval policy. It sees the call with the bot's secrets cut out. */
export function modelJudge(ready: ReadyModel, secrets: () => Readonly<Record<string, string>>): ApprovalJudge {
  return async (call, signal) => {
    const described = redact(JSON.stringify({ tool: call.tool, summary: call.summary, input: call.input }), secrets());
    const answer = await completeSimple(
      ready.model,
      { systemPrompt: JUDGE_PROMPT, messages: [{ role: "user", content: described, timestamp: Date.now() }] },
      { apiKey: ready.apiKey, signal, maxTokens: 300 },
    );
    if (answer.stopReason === "error" || answer.stopReason === "aborted") {
      throw new Error(answer.errorMessage || "The approval model didn't answer.");
    }
    return parseVerdict(answer.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join(""));
  };
}

/** Role settings, later layers winning field by field (account, then bot, then routine). */
export function mergeRoles(...layers: (Partial<ModelRoles> | undefined)[]): Partial<ModelRoles> {
  const out: Partial<ModelRoles> = {};
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.main?.length) out.main = layer.main;
    if (layer.approval) out.approval = layer.approval;
    if (layer.computerUse?.length) out.computerUse = layer.computerUse;
  }
  return out;
}
