// Model emulator: the Anthropic Messages wire format (request parsing, SSE stream, error body).
import {
  asArray,
  asString,
  type EmulatedMessage,
  type EmulatorRequest,
  emptyMessage,
  halves,
  type Ids,
  isRecord,
  type Turn,
  words,
} from "./script.ts";

function blocksInto(content: unknown, m: EmulatedMessage, out: EmulatedMessage[]): void {
  if (typeof content === "string") {
    m.text += content;
    return;
  }
  for (const block of asArray(content)) {
    if (!isRecord(block)) continue;
    if (block.type === "text") m.text += asString(block.text);
    else if (block.type === "image") m.images += 1;
    else if (block.type === "tool_use") {
      m.toolCalls.push({
        id: asString(block.id),
        name: asString(block.name),
        args: isRecord(block.input) ? block.input : {},
      });
    } else if (block.type === "tool_result") {
      // One neutral message per result, like the other protocols.
      const r = emptyMessage("tool");
      r.toolResultFor = asString(block.tool_use_id);
      blocksInto(block.content, r, out);
      out.push(r);
    }
  }
}

export function parseAnthropic(body: Record<string, unknown>): EmulatorRequest {
  const sys = emptyMessage("user");
  blocksInto(body.system, sys, []);
  const messages: EmulatedMessage[] = [];
  for (const raw of asArray(body.messages)) {
    if (!isRecord(raw)) continue;
    const m = emptyMessage(raw.role === "assistant" ? "assistant" : "user");
    const results: EmulatedMessage[] = [];
    blocksInto(raw.content, m, results);
    messages.push(...results);
    if (m.text || m.images || m.toolCalls.length || !results.length) messages.push(m);
  }
  const tools = asArray(body.tools).flatMap((t) => (isRecord(t) ? [asString(t.name)] : []));
  return { protocol: "anthropic", model: asString(body.model), system: sys.text, messages, tools, body };
}

const sse = (event: string, data: Record<string, unknown>) =>
  `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;

export function streamAnthropic(turn: Turn, req: EmulatorRequest, ids: Ids): string[] {
  const u = turn.usage ?? { input: 10, output: 5 };
  const out = [
    sse("message_start", {
      message: {
        id: ids.next("msg_emu_"),
        type: "message",
        role: "assistant",
        model: req.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: u.input, output_tokens: 1 },
      },
    }),
  ];
  let index = 0;
  const block = (start: Record<string, unknown>, deltas: Record<string, unknown>[]) => {
    out.push(sse("content_block_start", { index, content_block: start }));
    // The API sends one ping after the first block opens.
    if (index === 0) out.push(sse("ping", {}));
    for (const delta of deltas) out.push(sse("content_block_delta", { index, delta }));
    out.push(sse("content_block_stop", { index }));
    index += 1;
  };
  if (turn.thinking) {
    block({ type: "thinking", thinking: "", signature: "" }, [
      ...words(turn.thinking).map((thinking) => ({ type: "thinking_delta", thinking })),
      { type: "signature_delta", signature: "emulator-signature" },
    ]);
  }
  if (turn.text) {
    block(
      { type: "text", text: "" },
      words(turn.text).map((text) => ({ type: "text_delta", text })),
    );
  }
  const calls = turn.toolCalls ?? [];
  for (const call of calls) {
    block(
      { type: "tool_use", id: call.id ?? ids.next("toolu_emu_"), name: call.name, input: {} },
      halves(JSON.stringify(call.args)).map((partial_json) => ({ type: "input_json_delta", partial_json })),
    );
  }
  out.push(
    sse("message_delta", {
      delta: { stop_reason: calls.length ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: u.output },
    }),
  );
  out.push(sse("message_stop", {}));
  return out;
}

export function anthropicError(error: { status: number; message: string }): unknown {
  const type =
    error.status === 429
      ? "rate_limit_error"
      : error.status === 529
        ? "overloaded_error"
        : error.status >= 500
          ? "api_error"
          : error.status === 401
            ? "authentication_error"
            : "invalid_request_error";
  return { type: "error", error: { type, message: error.message } };
}

export const anthropicModels = (models: string[]) => ({
  data: models.map((id) => ({ type: "model", id, display_name: id, created_at: "1970-01-01T00:00:00Z" })),
  has_more: false,
  first_id: models[0] ?? null,
  last_id: models.at(-1) ?? null,
});
