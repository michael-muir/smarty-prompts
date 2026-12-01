// Model emulator: loads replay fixtures (scripted turns) and recorded exchanges from the fixtures folder.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asArray, isRecord, type Protocol, type Turn } from "./script.ts";

const DIR = join(import.meta.dirname, "fixtures");

/** The turns in `fixtures/<name>.json` (`{ "turns": [...] }`). */
export function loadFixture(name: string): Turn[] {
  const parsed: unknown = JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8"));
  if (!isRecord(parsed)) throw new Error(`Fixture ${name} is not an object.`);
  return asArray(parsed.turns).filter(isRecord) as Turn[];
}

export interface RecordedExchange {
  protocol: Protocol;
  /** Where the recording came from. */
  source: string;
  model: string;
  request: Record<string, unknown>;
  /** The response body exactly as streamed. */
  sse: string;
}

export function loadRecording(protocol: Protocol): RecordedExchange {
  const parsed: unknown = JSON.parse(readFileSync(join(DIR, "recorded", `${protocol}.json`), "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed.request) || typeof parsed.sse !== "string") {
    throw new Error(`Recording for ${protocol} is malformed.`);
  }
  return {
    protocol,
    source: String(parsed.source ?? ""),
    model: String(parsed.model ?? ""),
    request: parsed.request,
    sse: parsed.sse,
  };
}

/** The JSON payloads of an SSE body, in order, with the event name when there is one. */
export function sseEvents(body: string): { event?: string; data: unknown }[] {
  const out: { event?: string; data: unknown }[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trim());
    }
    const text = data.join("\n");
    if (!text || text === "[DONE]") continue;
    out.push({ ...(event ? { event } : {}), data: JSON.parse(text) });
  }
  return out;
}
