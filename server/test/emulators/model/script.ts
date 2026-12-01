// Model emulator: the protocol-neutral request and reply shapes, and small helpers the protocol modules share.

export type Protocol = "openai" | "anthropic" | "gemini";

export interface EmulatedToolCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface EmulatedMessage {
  role: "user" | "assistant" | "tool";
  text: string;
  images: number;
  toolCalls: EmulatedToolCall[];
  /** Set on a tool result: the call it answers (Gemini answers by name when there is no id). */
  toolResultFor?: string;
}

export interface EmulatorRequest {
  protocol: Protocol;
  model: string;
  system: string;
  messages: EmulatedMessage[];
  tools: string[];
  /** The request body as sent, for assertions on fields the neutral shape leaves out. */
  body: Record<string, unknown>;
}

export interface Turn {
  text?: string;
  thinking?: string;
  toolCalls?: EmulatedToolCall[];
  /** Replied instead of a stream, as the API's error body. */
  error?: { status: number; message: string };
  /** Pause between SSE events. */
  delayMs?: number;
  /** Close the stream after this many events, without finishing it. */
  cutAfter?: number;
  usage?: { input: number; output: number };
}

export type Script = Turn[] | ((req: EmulatorRequest, index: number) => Turn);

/** Deterministic ids, one counter per emulator. */
export class Ids {
  private n = 0;
  next(prefix: string): string {
    this.n += 1;
    return `${prefix}${this.n}`;
  }
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const asString = (v: unknown): string => (typeof v === "string" ? v : "");

/** Splits text into word-sized deltas that join back to the original. */
export function words(text: string): string[] {
  return text.match(/\s*\S+\s*/g) ?? (text ? [text] : []);
}

/** Splits a JSON string into two pieces, so clients must join partial arguments. */
export function halves(json: string): string[] {
  const mid = Math.floor(json.length / 2);
  return mid > 0 ? [json.slice(0, mid), json.slice(mid)] : [json];
}

export const emptyMessage = (role: EmulatedMessage["role"]): EmulatedMessage => ({
  role,
  text: "",
  images: 0,
  toolCalls: [],
});
