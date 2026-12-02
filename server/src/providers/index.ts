// Provider registry: every backend a bot can run on, keyed by ProviderId.
// API-model bots (OpenAI-compatible presets and Gemini) run on Pi's agent loop; the agent CLIs keep their own.
import { join } from "node:path";
import { GEMINI_BASE_URL } from "../agent/gemini.ts";
import { SessionStore } from "../agent/sessions.ts";
import type { Credentials } from "../keys.ts";
import type { AgentProvider, ProviderId } from "../types.ts";
import { ClaudeProvider } from "./claude.ts";
import { CodexProvider } from "./codex.ts";
import { CursorProvider } from "./cursor.ts";
import { FakeProvider } from "./fake.ts";
import { geminiProvider } from "./gemini.ts";
import { OPENAI_PRESETS, openAICompatibleProvider } from "./openai-compatible.ts";
import { type PiPresetOptions, type PresetDirectory, piPreset, presetResolver } from "./pi-presets.ts";

export type ProviderRegistry = Map<ProviderId, AgentProvider>;

export function defaultProviders(
  dataDir: string,
  credentials: Credentials,
  env: NodeJS.ProcessEnv = process.env,
): ProviderRegistry {
  return providerSetup(dataDir, credentials, env).providers;
}

/** The providers, and the directory of API models that model roles and teaching (#261) resolve against. */
export function providerSetup(
  dataDir: string,
  credentials: Credentials,
  env: NodeJS.ProcessEnv = process.env,
): { providers: ProviderRegistry; directory: PresetDirectory } {
  const sessions = new SessionStore(dataDir);
  const presets: PiPresetOptions[] = [
    ...OPENAI_PRESETS.map(
      (preset): PiPresetOptions => ({
        id: preset.id,
        // OpenAI's own API is "openai"; the others speak its Chat Completions dialect.
        kind: preset.id === "openai" ? "openai" : "openai-compatible",
        baseUrl: env[`${preset.env}_BASE_URL`] || preset.baseUrl,
        local: preset.local,
        defaultModel: env[`${preset.env}_MODEL`] || undefined,
        apiKey: () => credentials.key(preset.id),
        keyEnv: `${preset.env}_API_KEY`,
        legacy: openAICompatibleProvider(preset, sessions, env, credentials),
        dataDir,
      }),
    ),
    {
      id: "gemini",
      kind: "google",
      baseUrl: env.GEMINI_BASE_URL || GEMINI_BASE_URL,
      local: false,
      defaultModel: env.GEMINI_MODEL || undefined,
      apiKey: () => credentials.key("gemini"),
      keyEnv: "GEMINI_API_KEY",
      legacy: geminiProvider(sessions, env, credentials),
      dataDir,
    },
  ];
  // One directory of every Pi preset, so a bot's model roles can name another provider's model (#165).
  const directory: PresetDirectory = new Map(presets.map((o) => [o.id, presetResolver(o)]));
  const apiProviders = presets.map((o) => piPreset(o, directory));
  const providers: AgentProvider[] = [
    new ClaudeProvider(undefined, () => credentials.key("claude")),
    ...apiProviders,
    new CodexProvider(),
    new CursorProvider({ homeDir: join(dataDir, "cursor-home") }),
    new FakeProvider(40),
  ];
  return { providers: new Map(providers.map((p) => [p.id, p])), directory };
}
