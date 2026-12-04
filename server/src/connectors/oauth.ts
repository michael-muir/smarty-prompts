// Signing in to a connector (#34): the MCP SDK's OAuth client provider, kept in the secret store, and the sign-ins
// under way, matched to the browser's return by their state.
import { randomBytes } from "node:crypto";
import type { OAuthClientProvider, OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { ConnectorStore } from "./store.ts";

/** How long a sign-in waits for the browser to come back. */
export const SIGN_IN_MS = 10 * 60_000;

/** The callback path on the webhook listener, whose port stays the same between launches. */
export const CALLBACK_PATH = "/oauth/callback";

/**
 * One connector's sign-in, over the secret store. The SDK calls it to discover, register, authorize and refresh;
 * `redirectToAuthorization` only records the URL, which the app opens in the user's browser.
 */
export class ConnectorAuth implements OAuthClientProvider {
  private readonly store: ConnectorStore;
  private readonly id: string;
  private readonly redirect: string;
  /** Set when the server asks the user to sign in: the URL to open. */
  authorizeUrl: URL | undefined;
  private readonly stateValue = randomBytes(24).toString("base64url");

  private readonly interactive: boolean;

  /**
   * `interactive`: a sign-in the user started. Otherwise (a connect in the background) the provider refreshes tokens
   * but saves no registration or PKCE verifier and opens nothing, so it can't spoil a sign-in under way.
   */
  constructor(store: ConnectorStore, id: string, redirect: string, interactive = false) {
    this.store = store;
    this.id = id;
    this.redirect = redirect;
    this.interactive = interactive;
    // A registration made for another redirect (the callback port moved) can't be used: register again.
    const client = store.oauth(id, "client") as { redirect_uris?: unknown } | undefined;
    const uris = client?.redirect_uris;
    if (interactive && client && (!Array.isArray(uris) || !uris.includes(redirect))) {
      store.dropOAuth(id, ["client", "verifier"]);
    }
  }

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "SmartyPrompts",
      redirect_uris: [this.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    return this.stateValue;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.store.oauth(this.id, "client") as OAuthClientInformationMixed | undefined;
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    if (!this.interactive) return;
    this.store.setOAuth(this.id, "client", info);
  }

  tokens(): OAuthTokens | undefined {
    return this.store.oauth(this.id, "tokens") as OAuthTokens | undefined;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.store.setOAuth(this.id, "tokens", tokens);
  }

  redirectToAuthorization(url: URL): void {
    if (this.interactive) this.authorizeUrl = url;
  }

  saveCodeVerifier(verifier: string): void {
    if (!this.interactive) return;
    this.store.setOAuth(this.id, "verifier", verifier);
  }

  codeVerifier(): string {
    const v = this.store.oauth(this.id, "verifier");
    if (typeof v !== "string") throw new Error("This sign-in was started elsewhere or has expired. Sign in again.");
    return v;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.store.setOAuth(this.id, "discovery", state);
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.store.oauth(this.id, "discovery") as OAuthDiscoveryState | undefined;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    // In the background, only tokens that no longer work go: a sign-in under way keeps its registration and verifier.
    if (!this.interactive) {
      if (scope === "all" || scope === "tokens") this.store.dropOAuth(this.id, ["tokens"]);
      return;
    }
    if (scope === "all") this.store.dropOAuth(this.id);
    else this.store.dropOAuth(this.id, [scope === "client" ? "client" : scope]);
  }

  /** Whether tokens are saved. */
  signedIn(): boolean {
    return this.tokens() !== undefined;
  }
}

/** Sign-ins waiting for the browser: by state, which connector and until when. */
export class PendingSignIns {
  private readonly pending = new Map<string, { connectorId: string; until: number; by?: string }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** `by`: the account that started it (#306); none for the local app. */
  add(state: string, connectorId: string, by?: string): void {
    this.sweep();
    // One at a time per connector: a newer sign-in replaces an older one.
    for (const [s, p] of this.pending) if (p.connectorId === connectorId) this.pending.delete(s);
    this.pending.set(state, { connectorId, until: this.now() + SIGN_IN_MS, ...(by ? { by } : {}) });
  }

  /**
   * The connector a returning state is for, once: it's used up. Undefined when unknown, expired, or `caller` (the
   * account the browser is signed in as) isn't the person who started it (#306).
   */
  take(state: string, caller?: string): string | undefined {
    this.sweep();
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (p && caller !== undefined && p.by !== undefined && caller !== p.by) return undefined;
    return p?.connectorId;
  }

  private sweep(): void {
    const now = this.now();
    for (const [s, p] of this.pending) if (p.until < now) this.pending.delete(s);
  }
}
