// Gateway settings (#369): switches for the whole gateway, in <dataDir>/gateway-settings.json.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GatewaySettings } from "./types.ts";

export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = { resumeAfterRestart: true };

export class GatewaySettingsStore {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, "gateway-settings.json");
  }

  get(): GatewaySettings {
    if (!existsSync(this.file)) return { ...DEFAULT_GATEWAY_SETTINGS };
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      const v = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
      return {
        resumeAfterRestart:
          typeof v.resumeAfterRestart === "boolean"
            ? v.resumeAfterRestart
            : DEFAULT_GATEWAY_SETTINGS.resumeAfterRestart,
      };
    } catch (err) {
      console.error("Couldn't read gateway-settings.json; using the defaults", err);
      return { ...DEFAULT_GATEWAY_SETTINGS };
    }
  }

  /** Applies a change from request input, or says what is wrong. */
  update(input: Record<string, unknown>): GatewaySettings | string {
    const next = this.get();
    if (input.resumeAfterRestart !== undefined) {
      if (typeof input.resumeAfterRestart !== "boolean") return "resumeAfterRestart must be true or false";
      next.resumeAfterRestart = input.resumeAfterRestart;
    }
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, this.file);
    return next;
  }
}
