// Model emulator: the OpenAI Chat Completions wire format (request parsing, SSE stream, error body).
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

function contentOf(content: unknown, into: EmulatedMessage): void {
  if (typeof content === "string") {
    into.text += content;
    return;
  }
  for (const part of asArray(content)) {
    if (!isRecord(part)) continue;
    if (part.type === "text") into.text += asString(part.text);
    if (part.type === "image_url") into.images += 1;
  }
}

export function parseOpenAI(body: Record<string, unknown>): EmulatorRequest {
  let system = "";
  const messages: EmulatedMessage[] = [];
  for (const raw of asArray(body.messages)) {
    if (!isRecord(raw)) continue;
    const role = asString(raw.role);
    if (role === "system" || role === "developer") {
      const m = emptyMessage("user");
      contentOf(raw.content, m);
      system += m.text;
      continue;
    }
    const m = emptyMessage(role === "assistant" ? "assistant" : role === "tool" ? "tool" : "user");
    contentOf(raw.content, m);
    if (role === "tool") m.toolResultFor = asString(raw.tool_call_id);
    for (const call of asArray(raw.tool_calls)) {
      if (!isRecord(call) || !isRecord(call.function)) continue;
      let args: unknown = {};
      try {
        args = JSON.parse(asString(call.function.arguments) || "{}");
      } catch {
        // Kept as empty: the emulator only reports what it can read.
      }
      m.toolCalls.push({ id: asString(call.id), name: asString(call.function.name), args: isRecord(args) ? args : {} });
    }
    messages.push(m);
  }
  const tools = asArray(body.tools).flatMap((t) =>
    isRecord(t) && isRecord(t.function) ? [asString(t.function.name)] : [],
  );
  return { protocol: "openai", model: asString(body.model), system, messages, tools, body };
}

const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;

export function streamOpenAI(turn: Turn, req: EmulatorRequest, ids: Ids): string[] {
  const id = ids.next("chatcmpl-emu-");
  const base = { id, object: "chat.completion.chunk", created: 0, model: req.model };
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    sse({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] });
  const out = [chunk({ role: "assistant", content: "" })];
  for (const piece of words(turn.thinking ?? "")) out.push(chunk({ reasoning_content: piece }));
  for (const piece of words(turn.text ?? "")) out.push(chunk({ content: piece }));
  const calls = turn.toolCalls ?? [];
  for (const [index, call] of calls.entries()) {
    const callId = call.id ?? ids.next("call_emu_");
    out.push(
      chunk({ tool_calls: [{ index, id: callId, type: "function", function: { name: call.name, arguments: "" } }] }),
    );
    for (const piece of halves(JSON.stringify(call.args))) {
      out.push(chunk({ tool_calls: [{ index, function: { arguments: piece } }] }));
    }
  }
  out.push(chunk({}, calls.length ? "tool_calls" : "stop"));
  const options = req.body.stream_options;
  if (isRecord(options) && options.include_usage === true) {
    const u = turn.usage ?? { input: 10, output: 5 };
    out.push(
      sse({
        ...base,
        choices: [],
        usage: { prompt_tokens: u.input, completion_tokens: u.output, total_tokens: u.input + u.output },
      }),
    );
  }
  out.push("data: [DONE]\n\n");
  return out;
}

export function openAIError(error: { status: number; message: string }): unknown {
  const type =
    error.status === 429 ? "rate_limit_exceeded" : error.status >= 500 ? "server_error" : "invalid_request_error";
  return { error: { message: error.message, type, param: null, code: type } };
}

export const openAIModels = (models: string[]) => ({
  object: "list",
  data: models.map((id) => ({ id, object: "model", created: 0, owned_by: "emulator" })),
});
