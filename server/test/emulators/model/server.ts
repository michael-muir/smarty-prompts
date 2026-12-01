// Model emulator: a local HTTP server answering OpenAI, Anthropic and Gemini streaming requests from a script.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { anthropicError, anthropicModels, parseAnthropic, streamAnthropic } from "./anthropic.ts";
import { geminiError, geminiModels, parseGemini, streamGemini } from "./gemini.ts";
import { openAIError, openAIModels, parseOpenAI, streamOpenAI } from "./openai.ts";
import { type EmulatorRequest, Ids, isRecord, type Protocol, type Script, type Turn } from "./script.ts";

export interface EmulatorOptions {
  /** Model ids the list endpoints return. */
  models?: string[];
}

const STREAMERS: Record<Protocol, (turn: Turn, req: EmulatorRequest, ids: Ids) => string[]> = {
  openai: streamOpenAI,
  anthropic: streamAnthropic,
  gemini: streamGemini,
};

const ERRORS: Record<Protocol, (e: { status: number; message: string }) => unknown> = {
  openai: openAIError,
  anthropic: anthropicError,
  gemini: geminiError,
};

const GEMINI_PATH = /^\/v1beta\/models\/([^/:]+):streamGenerateContent$/;

export class ModelEmulator {
  readonly requests: EmulatorRequest[] = [];
  /** Streams the client closed before the emulator finished them. */
  aborted = 0;
  private script: Script;
  private readonly models: string[];
  private readonly ids = new Ids();
  private server?: Server;
  private turnIndex = 0;

  constructor(script: Script, options: EmulatorOptions = {}) {
    this.script = script;
    this.models = options.models ?? ["emu-model"];
  }

  setScript(script: Script): void {
    this.script = script;
    this.turnIndex = 0;
  }

  async start(): Promise<string> {
    const server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: `emulator: ${message}` } }));
      });
    });
    this.server = server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    this.server = undefined;
  }

  private nextTurn(req: EmulatorRequest): Turn | undefined {
    const index = this.turnIndex++;
    return typeof this.script === "function" ? this.script(req, index) : this.script[index];
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://emulator");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET") {
      if (url.pathname === "/v1/models") {
        return json(200, req.headers["anthropic-version"] ? anthropicModels(this.models) : openAIModels(this.models));
      }
      if (url.pathname === "/v1beta/models") return json(200, geminiModels(this.models));
      return json(404, { error: { message: `emulator: no route ${url.pathname}` } });
    }

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const body = isRecord(parsed) ? parsed : {};

    let request: EmulatorRequest;
    const gemini = GEMINI_PATH.exec(url.pathname);
    if (url.pathname === "/v1/chat/completions") request = parseOpenAI(body);
    else if (url.pathname === "/v1/messages") request = parseAnthropic(body);
    else if (gemini?.[1]) request = parseGemini(body, decodeURIComponent(gemini[1]));
    else return json(404, { error: { message: `emulator: no route ${url.pathname}` } });
    this.requests.push(request);

    const turn = this.nextTurn(request);
    if (!turn) return json(500, ERRORS[request.protocol]({ status: 500, message: "emulator: no scripted turn left" }));
    if (turn.error) return json(turn.error.status, ERRORS[request.protocol](turn.error));

    const events = STREAMERS[request.protocol](turn, request, this.ids);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    let closed = false;
    let cut = false;
    res.on("close", () => {
      if (!res.writableFinished && !cut) {
        closed = true;
        this.aborted += 1;
      }
    });
    const limit = turn.cutAfter ?? events.length;
    for (const [i, event] of events.entries()) {
      if (closed) return;
      if (i >= limit) {
        cut = true;
        res.destroy();
        return;
      }
      if (turn.delayMs) await new Promise((r) => setTimeout(r, turn.delayMs));
      if (closed) return;
      // Wait until each event is handed to the socket, so a scripted cut happens after the earlier events.
      await new Promise<void>((resolve) => res.write(event, () => resolve()));
    }
    res.end();
  }
}
