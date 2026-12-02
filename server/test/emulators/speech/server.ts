// Speech emulators (#36): whisper.cpp's server, Piper's HTTP server and OpenAI-compatible audio, offline and
// deterministic, replaying the recorded answers in fixtures/recorded/.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

type Json = Record<string, unknown>;
const recorded = (name: string): Json =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "recorded", `${name}.json`), "utf8")) as Json;
export const RECORDED = { whisper: recorded("whisper"), piper: recorded("piper"), openai: recorded("openai") };

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** A multipart body's fields, read the way fetch would. */
async function formOf(req: IncomingMessage, body: Buffer): Promise<FormData> {
  return new Request("http://emulator/", {
    method: "POST",
    headers: { "content-type": String(req.headers["content-type"] ?? "") },
    body: new Uint8Array(body),
  }).formData();
}

/** A short, valid WAV: 0.1 s of silence at 22,050 Hz, 16-bit mono. */
export function silentWav(samples = 2205): Buffer {
  const data = samples * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(22050, 24);
  b.writeUInt32LE(44100, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(data, 40);
  return b;
}

abstract class Emulator {
  private server?: Server;
  protected abstract handle(
    req: IncomingMessage,
    body: Buffer,
  ): Promise<{ status: number; type: string; body: Buffer | string; chunks?: number }>;

  async start(): Promise<string> {
    const server = createServer(async (req, res) => {
      const r = await this.handle(req, await bodyOf(req));
      res.writeHead(r.status, { "content-type": r.type });
      const all = typeof r.body === "string" ? Buffer.from(r.body) : r.body;
      // Audio goes out in pieces, so a client that streams it can be checked.
      const n = r.chunks ?? 1;
      const size = Math.ceil(all.length / n);
      for (let i = 0; i < n; i++) {
        res.write(all.subarray(i * size, (i + 1) * size));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      res.end();
    });
    this.server = server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const json = (status: number, v: unknown) => ({ status, type: "application/json", body: JSON.stringify(v) });

export class WhisperEmulator extends Emulator {
  readonly calls: Record<string, string>[] = [];
  /** What it "hears"; the recorded text when unset. */
  text?: string;

  protected async handle(req: IncomingMessage, body: Buffer) {
    if (req.method !== "POST" || req.url !== "/inference") return json(404, { error: "not found" });
    const form = await formOf(req, body);
    const file = form.get("file");
    if (!(file instanceof Blob) || file.size === 0) return json(400, { error: "no 'file' field in the request" });
    const fields: Record<string, string> = { file: `${file.type}:${file.size}` };
    for (const [k, v] of form.entries()) if (typeof v === "string") fields[k] = v;
    this.calls.push(fields);
    return json(200, this.text === undefined ? RECORDED.whisper.inference : { text: this.text });
  }
}

export class PiperEmulator extends Emulator {
  readonly calls: Json[] = [];

  protected async handle(req: IncomingMessage, body: Buffer) {
    if (req.method === "GET" && req.url === "/voices") return json(200, RECORDED.piper.voices);
    if (req.method === "POST" && req.url === "/synthesize") {
      const input = JSON.parse(body.toString("utf8")) as Json;
      if (typeof input.text !== "string" || !input.text) return json(400, { error: "text is required" });
      this.calls.push(input);
      return { status: 200, type: "audio/wav", body: silentWav(), chunks: 4 };
    }
    return json(404, { error: "not found" });
  }
}

export class OpenAIAudioEmulator extends Emulator {
  readonly calls: { path: string; fields: Record<string, string> }[] = [];
  private readonly key: string;

  constructor(key: string) {
    super();
    this.key = key;
  }

  protected async handle(req: IncomingMessage, body: Buffer) {
    if (req.headers.authorization !== `Bearer ${this.key}`) return json(401, RECORDED.openai.error);
    if (req.method === "POST" && req.url === "/v1/audio/transcriptions") {
      const form = await formOf(req, body);
      const fields: Record<string, string> = {};
      for (const [k, v] of form.entries()) fields[k] = typeof v === "string" ? v : `file:${v.size}`;
      this.calls.push({ path: req.url, fields });
      return json(200, RECORDED.openai.transcription);
    }
    if (req.method === "POST" && req.url === "/v1/audio/speech") {
      const input = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      this.calls.push({
        path: req.url,
        fields: Object.fromEntries(Object.entries(input).map(([k, v]) => [k, String(v)])),
      });
      return { status: 200, type: "audio/wav", body: silentWav(), chunks: 2 };
    }
    return json(404, { error: { message: "not found", type: "invalid_request_error", param: null, code: null } });
  }
}
