// App settings (not per bot): their shape, defaults, and validation. Shared by main (which stores and applies
// them) and the renderer (which edits them). Pure, so it's tested without Electron.

export type ThemeSetting = "system" | "light" | "dark";

/** Where the bots run (issue 161): a gateway on this computer, or one on a server this device signed in to. */
export type GatewayChoice = { mode: "local" } | { mode: "server"; url: string; deviceId: string };

export interface AppSettings {
  theme: ThemeSetting;
  spellcheck: boolean;
  /** Ctrl+Enter (⌘+Enter on macOS) sends; Enter alone starts a new line. */
  sendWithCtrlEnter: boolean;
  /** Applied at startup only. */
  hardwareAcceleration: boolean;
  /** The first-run flow is done (finished or put off). */
  onboarded: boolean;
  /** Check for and download updates in the background (#134). Off: only when the user asks. */
  autoUpdate: boolean;
  /** Keep this computer's gateway (and its routines) running after the app closes (issue 161). */
  keepRunning: boolean;
  /** Changed only by main, through the where-bots-run calls: never by a settings patch. */
  gateway: GatewayChoice;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "system",
  spellcheck: true,
  sendWithCtrlEnter: false,
  hardwareAcceleration: true,
  onboarded: false,
  autoUpdate: true,
  keepRunning: false,
  gateway: { mode: "local" },
};

const THEMES: readonly ThemeSetting[] = ["system", "light", "dark"];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks one field; undefined when the value doesn't fit. */
function field<K extends keyof AppSettings>(key: K, value: unknown): AppSettings[K] | undefined {
  if (key === "theme") return (THEMES.includes(value as ThemeSetting) ? value : undefined) as AppSettings[K];
  if (key === "gateway") return parseGatewayChoice(value) as AppSettings[K];
  return (typeof value === "boolean" ? value : undefined) as AppSettings[K];
}

/** A stored file's contents, field by field: anything missing or invalid falls back to its default. */
export function parseSettings(raw: unknown): AppSettings {
  const out: AppSettings = { ...DEFAULT_SETTINGS };
  if (!isRecord(raw)) return out;
  // A file saved before onboarding existed belongs to someone who has already used the app.
  if (!Object.hasOwn(raw, "onboarded")) out.onboarded = true;
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
    const value = field(key, raw[key]);
    if (value !== undefined) (out as unknown as Record<string, unknown>)[key] = value;
  }
  return out;
}

function parseGatewayChoice(v: unknown): GatewayChoice | undefined {
  if (!isRecord(v)) return undefined;
  if (v.mode === "local") return { mode: "local" };
  if (v.mode !== "server" || typeof v.url !== "string" || typeof v.deviceId !== "string") return undefined;
  return /^https?:\/\//.test(v.url) && v.deviceId !== ""
    ? { mode: "server", url: v.url, deviceId: v.deviceId }
    : undefined;
}

/** A change sent from the renderer. Undefined unless every key is known and every value valid. */
export function checkSettingsPatch(v: unknown): Partial<AppSettings> | undefined {
  if (!isRecord(v)) return undefined;
  const out: Partial<AppSettings> = {};
  for (const [key, value] of Object.entries(v)) {
    // Where the bots run changes only through main's own calls, which sign in first.
    if (!Object.hasOwn(DEFAULT_SETTINGS, key) || key === "gateway") return undefined;
    const checked = field(key as keyof AppSettings, value);
    if (checked === undefined) return undefined;
    (out as Record<string, unknown>)[key] = checked;
  }
  return out;
}
