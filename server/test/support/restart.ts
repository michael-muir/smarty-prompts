// Restart harness (#374): a gateway with its HTTP API on a temp data dir that tests can crash or quit at a scripted
// point of a `fake` run and start again on the same data, as the app does after a crash or an update.
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotRegistry } from "../../src/bots.ts";
import { LocalFolderComputers } from "../../src/computer.ts";
import { Gateway } from "../../src/gateway.ts";
import { GatewaySettingsStore } from "../../src/gateway-settings.ts";
import { createHttpServer } from "../../src/http.ts";
import { Credentials, MemoryKeyStore } from "../../src/keys.ts";
import { FakeProvider } from "../../src/providers/fake.ts";
import type { ProviderRegistry } from "../../src/providers/index.ts";
import { TranscriptStore } from "../../src/transcript.ts";
import type { Bot, ProviderId, RunCallbacks, RunOutcome, RunRequest, TranscriptEntry } from "../../src/types.ts";

export const TOKEN = "restart-secret";

/**
 * Stays here until the run is stopped (quitting). A crash never stops it, so nothing after it writes to the old
 * gateway's files.
 */
const hang = (signal: AbortSignal) =>
  new Promise<RunOutcome>((resolve) => {
    if (signal.aborted) return resolve({ status: "interrupted" });
    signal.addEventListener("abort", () => resolve({ status: "interrupted" }), { once: true });
  });

/**
 * The fake provider plus prompts that stop at a point and stay there until the gateway is gone:
 * "/hang-text" mid-reply, "/hang-tool" mid-tool (a running step). "/tool" and "/choice" already wait on a card.
 */
export class RestartProvider extends FakeProvider {
  /** Every prompt a run was started with, in order, across this provider's life. */
  readonly prompts: string[] = [];
  /** Every run hangs mid-reply, whatever its prompt: a resume that is cut off again. */
  hangEverything = false;
  /** Runs going now, and the most there were at once. */
  running = 0;
  maxRunning = 0;

  override async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.running++;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    try {
      return await this.step(req, cb);
    } finally {
      this.running--;
    }
  }

  private async step(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    this.prompts.push(req.prompt);
    const prompt = this.hangEverything ? "/hang-text" : req.prompt.trim();
    if (prompt === "/hang-text") {
      cb.emit({ type: "session", sessionId: req.sessionId ?? `hang-${req.botId}` });
      cb.emit({ type: "text_delta", blockId: "hang:0", text: "Half a" });
      return hang(req.signal);
    }
    if (prompt === "/hang-tool") {
      cb.emit({ type: "session", sessionId: req.sessionId ?? `hang-${req.botId}` });
      cb.emit({ type: "tool_start", toolUseId: "hang-tool", tool: "Bash", summary: "Running make deploy" });
      return hang(req.signal);
    }
    return super.run(req, cb);
  }
}

export interface Running {
  gateway: Gateway;
  store: TranscriptStore;
  bots: BotRegistry;
  provider: RestartProvider;
  base: string;
  /** Calls the HTTP API with the token. */
  api: (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
  /** The bot's transcript as the store has it now. */
  entries: (botId?: string) => TranscriptEntry[];
}

/**
 * A data dir and the gateway on it. `start` reads everything from disk, as a new process would. `crash` drops the
 * running gateway without letting it record anything (a killed process); `quit` shuts it down as the app does.
 */
export class RestartHarness {
  readonly dir = mkdtempSync(join(tmpdir(), "smarty-restart-"));
  private current: { running: Running; server: Server } | undefined;
  /** Called on every start, before anything else uses the gateway (main.ts's wiring, as a test needs it). */
  private readonly wire: (r: Running) => void;

  /** The bots on a new data dir. */
  private readonly seed: Bot[];

  constructor(wire: (r: Running) => void = () => {}, botIds: readonly string[] = ["nova"]) {
    this.wire = wire;
    this.seed = botIds.map((id) => ({ id, name: id, provider: "fake", avatar: { shape: "star", color: "purple" } }));
  }

  async start(): Promise<Running> {
    if (this.current) throw new Error("A gateway is already running on this data dir.");
    const bots = new BotRegistry(this.dir, this.seed);
    const store = new TranscriptStore(this.dir);
    const provider = new RestartProvider(1);
    const providers: ProviderRegistry = new Map<ProviderId, RestartProvider>([["fake", provider]]);
    const gateway = new Gateway(bots, store, providers, new LocalFolderComputers(this.dir));
    const server = createHttpServer({
      gateway,
      gatewaySettings: new GatewaySettingsStore(this.dir),
      bots,
      store,
      providers,
      credentials: new Credentials(new MemoryKeyStore(), {}),
      token: TOKEN,
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const running: Running = {
      gateway,
      store,
      bots,
      provider,
      base,
      api: (path, init = {}) =>
        fetch(`${base}${path}`, {
          method: init.method ?? (init.body === undefined ? "GET" : "POST"),
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        }),
      entries: (botId = "nova") => store.list(botId),
    };
    this.current = { running, server };
    this.wire(running);
    return running;
  }

  /** The process is killed: no shutdown, nothing more written. The next start finds what was on disk. */
  async crash(): Promise<void> {
    const c = this.take();
    await closeServer(c.server);
  }

  /** The app quits: runs are stopped and recorded as cut off by the app. */
  async quit(): Promise<void> {
    const c = this.take();
    await c.running.gateway.shutdown();
    await closeServer(c.server);
  }

  /** Stops whatever runs and removes the data dir. For `finally`. */
  async cleanup(): Promise<void> {
    if (this.current) await this.crash();
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  private take(): { running: Running; server: Server } {
    const c = this.current;
    if (!c) throw new Error("No gateway is running.");
    this.current = undefined;
    return c;
  }
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
}

/** Waits until `check` holds for the bot's transcript, or fails after `ms`. */
export async function until(
  r: Running,
  check: (entries: TranscriptEntry[]) => boolean,
  what: string,
  ms = 5000,
  botId = "nova",
): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check(r.entries(botId))) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Sends a message over HTTP and waits until the run has reached a point `check` recognises. */
export async function sendAndWait(
  r: Running,
  text: string,
  check: (entries: TranscriptEntry[]) => boolean,
  what: string,
  botId = "nova",
): Promise<void> {
  const res = await r.api(`/bots/${botId}/messages`, { body: { text } });
  if (!res.ok) throw new Error(`Sending failed: ${res.status} ${await res.text()}`);
  await until(r, check, what, 5000, botId);
}

export const bodies = (entries: TranscriptEntry[]) => entries.map((e) => e.body);
export const lastOf = <K extends TranscriptEntry["body"]["kind"]>(entries: TranscriptEntry[], kind: K) =>
  entries.filter((e) => e.body.kind === kind).at(-1);
