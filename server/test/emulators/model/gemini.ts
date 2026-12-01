// Model emulator: the Gemini generateContent wire format (request parsing, SSE stream, error body).
import {
  asArray,
  asString,
  type EmulatedMessage,
  type EmulatorRequest,
  emptyMessage,
  type Ids,
  isRecord,
  type Turn,
  words,
} from "./script.ts";

export function parseGemini(body: Record<string, unknown>, model: string): EmulatorRequest {
  const sys = isRecord(body.systemInstruction) ? body.systemInstruction : {};
  const system = asArray(sys.parts)
    .map((p) => (isRecord(p) ? asString(p.text) : ""))
    .join("");
  const messages: EmulatedMessage[] = [];
  for (const raw of asArray(body.contents)) {
    if (!isRecord(raw)) continue;
    const m = emptyMessage(raw.role === "model" ? "assistant" : "user");
    for (const part of asArray(raw.parts)) {
      if (!isRecord(part)) continue;
      if (typeof part.text === "string" && part.thought !== true) m.text += part.text;
      if (isRecord(part.inlineData)) m.images += 1;
      if (isRecord(part.functionCall)) {
        const call = part.functionCall;
        m.toolCalls.push({
          id: asString(call.id),
          name: asString(call.name),
          args: isRecord(call.args) ? call.args : {},
        });
      }
      if (isRecord(part.functionResponse)) {
        const r = part.functionResponse;
        const result = emptyMessage("tool");
        result.toolResultFor = asString(r.id) || asString(r.name);
        result.text = JSON.stringify(r.response ?? {});
        messages.push(result);
      }
    }
    if (m.text || m.images || m.toolCalls.length) messages.push(m);
  }
  const tools = asArray(body.tools).flatMap((t) =>
    isRecord(t) ? asArray(t.functionDeclarations).flatMap((d) => (isRecord(d) ? [asString(d.name)] : [])) : [],
  );
  return { protocol: "gemini", model, system, messages, tools, body };
}

const sse = (data: unknown) => `data: ${JSON.stringify(data)}\r\n\r\n`;

export function streamGemini(turn: Turn, req: EmulatorRequest, ids: Ids): string[] {
  const responseId = ids.next("resp-emu-");
  const u = turn.usage ?? { input: 10, output: 5 };
  const chunk = (parts: Record<string, unknown>[], last: boolean) =>
    sse({
      candidates: [{ content: { parts, role: "model" }, ...(last ? { finishReason: "STOP" } : {}), index: 0 }],
      usageMetadata: {
        promptTokenCount: u.input,
        ...(last ? { candidatesTokenCount: u.output } : {}),
        totalTokenCount: u.input + (last ? u.output : 0),
      },
      modelVersion: req.model,
      responseId,
    });
  const pieces: Record<string, unknown>[][] = [
    ...words(turn.thinking ?? "").map((text) => [{ text, thought: true }]),
    ...words(turn.text ?? "").map((text) => [{ text }]),
  ];
  // Gemini sends each function call whole, never in pieces.
  const calls = (turn.toolCalls ?? []).map((c) => ({
    functionCall: { ...(c.id ? { id: c.id } : {}), name: c.name, args: c.args },
  }));
  if (calls.length) pieces.push(calls);
  if (!pieces.length) pieces.push([{ text: "" }]);
  return pieces.map((parts, i) => chunk(parts, i === pieces.length - 1));
}

const STATUS: Record<number, string> = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  429: "RESOURCE_EXHAUSTED",
  500: "INTERNAL",
  503: "UNAVAILABLE",
};

export function geminiError(error: { status: number; message: string }): unknown {
  return { error: { code: error.status, message: error.message, status: STATUS[error.status] ?? "UNKNOWN" } };
}

export const geminiModels = (models: string[]) => ({
  models: models.map((id) => ({
    name: `models/${id}`,
    displayName: id,
    supportedGenerationMethods: ["generateContent", "streamGenerateContent"],
  })),
});
