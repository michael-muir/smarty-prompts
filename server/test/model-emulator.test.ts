// Tests for the model emulator: each wire format, scripted errors, fixture replay, determinism, and drift.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadFixture, loadRecording, sseEvents } from "./emulators/model/fixtures.ts";
import {
  asArray,
  asString,
  type EmulatedToolCall,
  isRecord,
  type Protocol,
  type Script,
  type Turn,
} from "./emulators/model/script.ts";
import { ModelEmulator } from "./emulators/model/server.ts";

const PROTOCOLS: Protocol[] = ["openai", "anthropic", "gemini"];
const PNG = "iVBORw0KGgo=";

const path = (p: Protocol, model = "emu-model") =>
  p === "openai"
    ? "/v1/chat/completions"
    : p === "anthropic"
      ? "/v1/messages"
      : `/v1beta/models/${model}:streamGenerateContent?alt=sse`;

/** A first request: a user message with an image, and one tool. */
function firstBody(p: Protocol): Record<string, unknown> {
  if (p === "openai") {
    return {
      model: "emu-model",
      stream: true,
      messages: [
        { role: "system", content: "Be brief." },
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
          ],
        },
      ],
      tools: [{ type: "function", function: { name: "get_weather", parameters: {} } }],
    };
  }
  if (p === "anthropic") {
    return {
      model: "emu-model",
      stream: true,
      max_tokens: 100,
      system: "Be brief.",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
          ],
        },
      ],
      tools: [{ name: "get_weather", input_schema: {} }],
    };
  }
  return {
    systemInstruction: { parts: [{ text: "Be brief." }] },
    contents: [
      { role: "user", parts: [{ text: "What is this?" }, { inlineData: { mimeType: "image/png", data: PNG } }] },
    ],
    tools: [{ functionDeclarations: [{ name: "get_weather" }] }],
  };
}

/** A follow-up request that answers tool call `id` with `result`. */
function toolResultBody(p: Protocol, id: string, result: string): Record<string, unknown> {
  if (p === "openai") {
    return {
      model: "emu-model",
      stream: true,
      messages: [
        { role: "user", content: "Weather?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id, type: "function", function: { name: "get_weather", arguments: '{"location":"Paris"}' } }],
        },
        { role: "tool", tool_call_id: id, content: result },
      ],
    };
  }
  if (p === "anthropic") {
    return {
      model: "emu-model",
      stream: true,
      max_tokens: 100,
      messages: [
        { role: "user", content: "Weather?" },
        { role: "assistant", content: [{ type: "tool_use", id, name: "get_weather", input: { location: "Paris" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
      ],
    };
  }
  return {
    contents: [
      { role: "user", parts: [{ text: "Weather?" }] },
      { role: "model", parts: [{ functionCall: { name: "get_weather", args: { location: "Paris" } } }] },
      { role: "user", parts: [{ functionResponse: { name: "get_weather", response: { result } } }] },
    ],
  };
}

async function post(base: string, p: Protocol, body: Record<string, unknown>, signal?: AbortSignal) {
  const res = await fetch(base + path(p), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  return { status: res.status, text: await res.text() };
}

interface Decoded {
  text: string;
  thinking: string;
  toolCalls: EmulatedToolCall[];
  finished: boolean;
}

/** Reads text, thinking and tool calls back out of a stream, the way a client would. */
function decode(p: Protocol, body: string): Decoded {
  const out: Decoded = { text: "", thinking: "", toolCalls: [], finished: false };
  const args: string[] = [];
  for (const { data } of sseEvents(body)) {
    if (!isRecord(data)) continue;
    if (p === "openai") {
      for (const choice of asArray(data.choices)) {
        if (!isRecord(choice)) continue;
        if (choice.finish_reason) out.finished = true;
        const delta = isRecord(choice.delta) ? choice.delta : {};
        out.text += asString(delta.content);
        out.thinking += asString(delta.reasoning_content);
        for (const call of asArray(delta.tool_calls)) {
          if (!isRecord(call) || typeof call.index !== "number") continue;
          const fn = isRecord(call.function) ? call.function : {};
          if (call.id) out.toolCalls[call.index] = { id: asString(call.id), name: asString(fn.name), args: {} };
          args[call.index] = (args[call.index] ?? "") + asString(fn.arguments);
        }
      }
    } else if (p === "anthropic") {
      if (data.type === "message_stop") out.finished = true;
      const block = isRecord(data.content_block) ? data.content_block : {};
      if (data.type === "content_block_start" && block.type === "tool_use") {
        out.toolCalls.push({ id: asString(block.id), name: asString(block.name), args: {} });
        args.push("");
      }
      const delta = isRecord(data.delta) ? data.delta : {};
      out.text += asString(delta.text);
      out.thinking += asString(delta.thinking);
      if (delta.type === "input_json_delta") args[args.length - 1] += asString(delta.partial_json);
    } else {
      for (const cand of asArray(data.candidates)) {
        if (!isRecord(cand)) continue;
        if (cand.finishReason) out.finished = true;
        const content = isRecord(cand.content) ? cand.content : {};
        for (const part of asArray(content.parts)) {
          if (!isRecord(part)) continue;
          if (part.thought === true) out.thinking += asString(part.text);
          else out.text += asString(part.text);
          if (isRecord(part.functionCall)) {
            const fc = part.functionCall;
            out.toolCalls.push({
              ...(fc.id ? { id: asString(fc.id) } : {}),
              name: asString(fc.name),
              args: isRecord(fc.args) ? fc.args : {},
            });
            args.push(JSON.stringify(fc.args ?? {}));
          }
        }
      }
    }
  }
  for (const [i, call] of out.toolCalls.entries()) {
    const parsed: unknown = JSON.parse(args[i] || "{}");
    call.args = isRecord(parsed) ? parsed : {};
  }
  return out;
}

async function withEmulator<T>(script: Script, fn: (base: string, emu: ModelEmulator) => Promise<T>): Promise<T> {
  const emu = new ModelEmulator(script, { models: ["emu-model", "emu-vision"] });
  const base = await emu.start();
  try {
    return await fn(base, emu);
  } finally {
    await emu.stop();
  }
}

for (const p of PROTOCOLS) {
  describe(`model emulator: ${p}`, () => {
    test(`model emulator: ${p} streams text`, async () => {
      await withEmulator([{ text: "Hello there, my friend." }], async (base) => {
        const res = await post(base, p, firstBody(p));
        assert.equal(res.status, 200);
        const d = decode(p, res.text);
        assert.equal(d.text, "Hello there, my friend.");
        assert.ok(d.finished, "the stream ends with a finish marker");
        assert.ok(sseEvents(res.text).length > 3, "the text arrives in several deltas");
      });
    });

    test(`model emulator: ${p} parses the system prompt, the image and the tools`, async () => {
      await withEmulator([{ text: "A picture." }], async (base, emu) => {
        await post(base, p, firstBody(p));
        const req = emu.requests[0];
        assert.ok(req);
        assert.equal(req.protocol, p);
        assert.equal(req.model, "emu-model");
        assert.equal(req.system, "Be brief.");
        assert.deepEqual(req.tools, ["get_weather"]);
        assert.equal(req.messages.length, 1);
        assert.equal(req.messages[0]?.text, "What is this?");
        assert.equal(req.messages[0]?.images, 1, "counts images in the request");
      });
    });

    test(`model emulator: ${p} streams a tool call and reads the tool result back`, async () => {
      const turns = loadFixture("weather-tool");
      await withEmulator(turns, async (base, emu) => {
        const first = decode(p, (await post(base, p, firstBody(p))).text);
        assert.equal(first.thinking, "I need the weather tool.");
        assert.deepEqual(
          first.toolCalls.map((c) => [c.name, c.args]),
          [["get_weather", { location: "Paris" }]],
        );
        const id = p === "gemini" ? "get_weather" : (first.toolCalls[0]?.id ?? "");
        assert.ok(id);
        const second = decode(p, (await post(base, p, toolResultBody(p, id, "sunny"))).text);
        assert.equal(second.text, "It is sunny in Paris.");
        const msgs = emu.requests[1]?.messages ?? [];
        assert.deepEqual(
          msgs.map((m) => m.role),
          ["user", "assistant", "tool"],
        );
        assert.equal(msgs[1]?.toolCalls[0]?.name, "get_weather");
        assert.equal(msgs[2]?.toolResultFor, id);
        assert.match(msgs[2]?.text ?? "", /sunny/);
      });
    });

    test(`model emulator: ${p} replies a scripted error in the API's shape`, async () => {
      await withEmulator([{ error: { status: 429, message: "Slow down." } }], async (base) => {
        const res = await post(base, p, firstBody(p));
        assert.equal(res.status, 429);
        const body: unknown = JSON.parse(res.text);
        assert.ok(isRecord(body) && isRecord(body.error));
        assert.equal(body.error.message, "Slow down.");
        if (p === "openai") assert.equal(body.error.type, "rate_limit_exceeded");
        if (p === "anthropic") assert.equal(body.error.type, "rate_limit_error");
        if (p === "gemini") assert.equal(body.error.status, "RESOURCE_EXHAUSTED");
      });
    });

    test(`model emulator: ${p} cuts a stream short`, async () => {
      await withEmulator([{ text: "one two three four five", cutAfter: 2 }], async (base) => {
        const res = await fetch(base + path(p), { method: "POST", body: JSON.stringify(firstBody(p)) });
        assert.equal(res.status, 200, "the stream started");
        await assert.rejects(res.text(), "the body ends with a broken connection");
      });
    });

    test(`model emulator: ${p} lists models`, async () => {
      await withEmulator([], async (base) => {
        const headers: Record<string, string> = p === "anthropic" ? { "anthropic-version": "2023-06-01" } : {};
        const res = await fetch(base + (p === "gemini" ? "/v1beta/models" : "/v1/models"), { headers });
        const body: unknown = await res.json();
        assert.ok(isRecord(body));
        const list = asArray(p === "gemini" ? body.models : body.data);
        assert.equal(list.length, 2);
        if (p === "anthropic") assert.ok(list.every((m) => isRecord(m) && m.type === "model"));
        if (p === "openai") assert.ok(list.every((m) => isRecord(m) && m.object === "model"));
      });
    });
  });
}

test("model emulator: replays a fixture file", () => {
  const turns = loadFixture("weather-tool");
  assert.equal(turns.length, 2);
  assert.equal(turns[0]?.toolCalls?.[0]?.name, "get_weather");
});

test("model emulator: the same script gives byte-identical streams", async () => {
  const turn: Turn = { thinking: "hmm", text: "Same every time.", toolCalls: [{ name: "x", args: { a: 1 } }] };
  for (const p of PROTOCOLS) {
    const a = await withEmulator([turn], async (base) => (await post(base, p, firstBody(p))).text);
    const b = await withEmulator([turn], async (base) => (await post(base, p, firstBody(p))).text);
    assert.equal(a, b, p);
  }
});

test("model emulator: a client that stops mid-stream is counted as aborted", async () => {
  await withEmulator([{ text: "a b c d e f g h", delayMs: 30 }], async (base, emu) => {
    const controller = new AbortController();
    const res = await fetch(base + path("openai"), {
      method: "POST",
      body: JSON.stringify(firstBody("openai")),
      signal: controller.signal,
    });
    const reader = res.body?.getReader();
    assert.ok(reader);
    await reader.read();
    controller.abort();
    await assert.rejects(reader.read());
    for (let i = 0; i < 50 && emu.aborted === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(emu.aborted, 1);
  });
});

test("model emulator: an unexpected extra call fails loudly", async () => {
  await withEmulator([{ text: "only one" }], async (base) => {
    await post(base, "openai", firstBody("openai"));
    const res = await post(base, "openai", firstBody("openai"));
    assert.equal(res.status, 500);
    assert.match(res.text, /no scripted turn left/);
    assert.equal((await fetch(`${base}/v2/nothing`, { method: "POST", body: "{}" })).status, 404);
  });
});

// ---------- drift ----------

/** A coarse name for each event, so the order of event kinds can be compared. */
function kind(p: Protocol, data: unknown): string {
  if (!isRecord(data)) return "?";
  if (p === "anthropic") {
    const sub = isRecord(data.delta) ? data.delta.type : isRecord(data.content_block) ? data.content_block.type : "";
    return `${asString(data.type)}${sub ? `:${asString(sub)}` : ""}`;
  }
  if (p === "openai") {
    const choice = asArray(data.choices)[0];
    if (!isRecord(choice)) return "usage";
    if (choice.finish_reason) return "finish";
    const delta = isRecord(choice.delta) ? choice.delta : {};
    return "role" in delta ? "role" : "tool_calls" in delta ? "tool_calls" : "content";
  }
  const cand = asArray(data.candidates)[0];
  const content = isRecord(cand) && isRecord(cand.content) ? cand.content : {};
  const part = asArray(content.parts)[0];
  const what = isRecord(part) ? (part.functionCall ? "functionCall" : part.thought ? "thought" : "text") : "none";
  return isRecord(cand) && cand.finishReason ? `${what}+finish` : what;
}

const collapse = (kinds: string[]) => kinds.filter((k, i) => k !== kinds[i - 1]);

/** Every field path in a JSON value, with array indices folded to []. */
function paths(value: unknown, prefix = "", into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) paths(v, `${prefix}[]`, into);
  else if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      const p = prefix ? `${prefix}.${k}` : k;
      into.add(p);
      paths(v, p, into);
    }
  }
  return into;
}

for (const p of PROTOCOLS) {
  test(`model emulator drift: ${p} matches the recorded exchange`, async () => {
    const rec = loadRecording(p);
    const recorded = sseEvents(rec.sse);
    const seen = decode(p, rec.sse);
    assert.ok(seen.finished, "the recording is a whole exchange");
    const turn: Turn = {
      ...(seen.text ? { text: seen.text } : {}),
      ...(seen.thinking ? { thinking: seen.thinking } : {}),
      ...(seen.toolCalls.length ? { toolCalls: seen.toolCalls } : {}),
    };
    await withEmulator([turn], async (base, emu) => {
      const res = await fetch(base + path(p, rec.model), { method: "POST", body: JSON.stringify(rec.request) });
      const body = await res.text();
      const emitted = sseEvents(body);

      // The emulator's parser reads the recorded request.
      const req = emu.requests[0];
      assert.ok(req);
      assert.ok((req.messages[0]?.text ?? "").length > 0, "the user's text");
      assert.equal(req.messages[0]?.images, 1, "the user's image");
      assert.deepEqual(req.tools, ["get_weather"]);

      // Same content back out.
      const again = decode(p, body);
      assert.equal(again.text, seen.text);
      assert.equal(again.thinking, seen.thinking);
      assert.deepEqual(
        again.toolCalls.map((c) => [c.name, c.args]),
        seen.toolCalls.map((c) => [c.name, c.args]),
      );

      // Same kinds of events, in the same order.
      assert.deepEqual(
        collapse(emitted.map((e) => `${e.event ?? ""}${kind(p, e.data)}`)),
        collapse(recorded.map((e) => `${e.event ?? ""}${kind(p, e.data)}`)),
      );

      // No field the real API doesn't send.
      const real = new Set<string>();
      for (const e of recorded) paths(e.data, "", real);
      const extra = [...new Set(emitted.flatMap((e) => [...paths(e.data)]))].filter((x) => !real.has(x));
      assert.deepEqual(extra, [], `fields the recording doesn't have (${rec.source})`);
    });
  });
}
